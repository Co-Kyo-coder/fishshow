//! A single local, cancellable MP4 export. Only the native dialog picks the
//! destination. Frames stream into FFmpeg so memory use does not grow with time.
use super::{export, ffmpeg_files, Result, MIB, NO_FFMPEG};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, State,
};
use tauri_plugin_dialog::{DialogExt, FilePath};

const MAX_FRAMES: usize = 12 * 60 * 20;
const AUDIO_BYTES_PER_FRAME: usize = 24_000 / 12 * 2;
const EXPIRED: &str = "导出已取消或超时，请重新导出。";
const FAILED: &str = "视频编码失败，请检查磁盘空间和 FFmpeg 的 H.264、AAC 编码支持。";
const BUSY: &str = "正在导出另一段视频，请稍后再试。";

#[derive(Clone, Default)]
pub(crate) struct Studio(Arc<Mutex<Option<Session>>>);

// Tauri may exit without dropping managed state. Close FFmpeg and discard any
// unpublished audio and video before the main window's event loop returns.
pub(crate) fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
        if let Ok(mut current) = window.state::<Studio>().lock() {
            current.take();
        }
    }
}

struct Session {
    id: String,
    target: PathBuf,
    dir: tempfile::TempDir,
    encoder: PathBuf,
    child: Option<Child>,
    frames: usize,
    written: usize,
    audio: bool,
    last_active: Instant,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        // The encoder has released its handles. TempDir can delete the staging files.
    }
}

fn file_name(title: &str) -> String {
    let safe: String = title
        .chars()
        .filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c))
        .take(64)
        .collect();
    let name = safe.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if name.is_empty() {
        "FishShow.mp4".into()
    } else {
        format!("FishShow-{name}.mp4")
    }
}

// Only send a 720p canvas JPEG to the pipe. Read the SOF marker before the
// compressed scan, skipping variable-length metadata and quantization tables.
fn valid_frame(bytes: &[u8]) -> bool {
    if bytes.len() > 2 * MIB || !bytes.starts_with(&[0xff, 0xd8]) || !bytes.ends_with(&[0xff, 0xd9])
    {
        return false;
    }
    let mut header = &bytes[2..];
    while let [0xff, marker, hi, lo, ..] = header {
        let size = u16::from_be_bytes([*hi, *lo]) as usize;
        if size < 2 || size + 2 > header.len() {
            return false;
        }
        match *marker {
            0xc0..=0xc2 => {
                return size >= 8
                    && header[4] == 8
                    && header[5..7] == 720u16.to_be_bytes()
                    && header[7..9] == 1280u16.to_be_bytes();
            }
            0xda | 0xd9 => return false,
            _ => header = &header[2 + size..],
        }
    }
    false
}

impl Session {
    fn start(&mut self) -> Result<()> {
        let mut cmd = Command::new(&self.encoder);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.args(["-nostdin", "-n", "-xerror", "-v", "error"])
            .args([
                "-protocol_whitelist",
                "pipe",
                "-f",
                "mjpeg",
                "-framerate",
                "12",
            ])
            .args(["-max_pixels", "921600", "-i", "pipe:0"]);
        if self.audio {
            cmd.args(["-protocol_whitelist", "file", "-f", "s16le"])
                .args(["-ar", "24000", "-ac", "1", "-i", "voice.pcm"])
                .args(["-map", "0:v:0", "-map", "1:a:0"])
                .args(["-c:a", "aac", "-b:a", "96k"]);
        }
        // Canvas JPEGs are full-range. Convert levels as well as signaling
        // limited-range BT.709 for conventional HD players.
        cmd.args(["-map_metadata", "-1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17"])
            .args(["-vf", "scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p"])
            .args(["-color_range", "tv", "-colorspace", "bt709"])
            .args(["-color_primaries", "bt709", "-color_trc", "bt709"])
            .args(["-threads", "4", "-g", "24", "-movflags", "+faststart"])
            .args(["-abort_on", "empty_output+empty_output_stream", "-f", "mp4", "output.mp4"]);
        self.child = Some(
            cmd.current_dir(self.dir.path())
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|_| "无法启动 FFmpeg，请检查本地媒体工具。")?,
        );
        Ok(())
    }
}

impl Studio {
    fn lock(&self) -> Result<MutexGuard<'_, Option<Session>>> {
        self.0.lock().map_err(|_| FAILED.into())
    }

    fn begin(
        &self,
        encoder: PathBuf,
        target: PathBuf,
        frames: usize,
        audio: bool,
    ) -> Result<String> {
        let mut current = self.lock()?;
        if current.is_some() {
            return Err(BUSY.into());
        }
        let dir = tempfile::Builder::new()
            .prefix(".fishshow-")
            .rand_bytes(16)
            .tempdir_in(target.parent().ok_or("请选择保存文件夹。")?)
            .map_err(|_| "无法创建导出临时目录，请检查保存文件夹权限。")?;
        let id = dir
            .path()
            .file_name()
            .ok_or(FAILED)?
            .to_string_lossy()
            .into_owned();
        // Reap a stalled encoder or an abandoned job after a webview reload.
        let state = Arc::downgrade(&self.0);
        let watch_id = id.clone();
        thread::Builder::new()
            .spawn(move || loop {
                thread::sleep(Duration::from_secs(10));
                let Some(state) = state.upgrade() else { return };
                let Ok(mut current) = state.lock() else {
                    return;
                };
                let Some(job) = current.as_ref().filter(|s| s.id == watch_id) else {
                    return;
                };
                if job.last_active.elapsed() > Duration::from_secs(120) {
                    current.take();
                    return;
                }
            })
            .map_err(|_| FAILED)?;
        *current = Some(Session {
            id: id.clone(),
            target,
            dir,
            encoder,
            child: None,
            frames,
            written: 0,
            audio,
            last_active: Instant::now(),
        });
        Ok(id)
    }

    fn active(&self, id: &str) -> Result<MutexGuard<'_, Option<Session>>> {
        let current = self.lock()?;
        if current.as_ref().is_some_and(|s| s.id == id) {
            Ok(current)
        } else {
            Err(EXPIRED.into())
        }
    }

    fn audio(&self, id: &str, bytes: &[u8]) -> Result<()> {
        let mut current = self.active(id)?;
        let job = current.as_mut().ok_or(EXPIRED)?;
        let path = job.dir.path().join("voice.pcm");
        if !job.audio || path.exists() || bytes.len() != job.frames * AUDIO_BYTES_PER_FRAME {
            return Err("配音时长与画面不一致，或已收到配音。".into());
        }
        if fs::File::create_new(path)
            .and_then(|mut file| file.write_all(bytes))
            .is_err()
        {
            current.take();
            return Err("写入配音失败，请检查保存位置的可用空间。".into());
        }
        job.last_active = Instant::now();
        Ok(())
    }

    fn frame(&self, id: &str, bytes: &[u8]) -> Result<()> {
        if !valid_frame(bytes) {
            return Err("导出画面应为 1280×720 的 JPEG 图像。".into());
        }
        let mut pipe = {
            let mut current = self.active(id)?;
            let job = current.as_mut().ok_or(EXPIRED)?;
            if job.written >= job.frames {
                return Err("导出画面数量超出预期。".into());
            }
            if job.child.is_none() {
                if job.audio && !job.dir.path().join("voice.pcm").is_file() {
                    return Err("请先提交配音。".into());
                }
                job.start()?;
            }
            job.child
                .as_mut()
                .and_then(|c| c.stdin.take())
                .ok_or("请按顺序导出画面。")?
        };
        // Keep cancellation available even when FFmpeg applies backpressure.
        let write = pipe.write_all(bytes);
        let mut current = self.active(id)?;
        if write.is_err() {
            current.take();
            return Err(FAILED.into());
        }
        let job = current.as_mut().ok_or(EXPIRED)?;
        job.child.as_mut().ok_or(FAILED)?.stdin = Some(pipe);
        job.written += 1;
        job.last_active = Instant::now();
        Ok(())
    }

    fn finish(&self, id: &str) -> Result<String> {
        {
            let mut current = self.active(id)?;
            let job = current.as_mut().ok_or(EXPIRED)?;
            if job.written != job.frames {
                return Err("尚未收到所有画面。".into());
            }
            drop(
                job.child
                    .as_mut()
                    .and_then(|c| c.stdin.take())
                    .ok_or("正在保存成片。")?,
            );
        }
        loop {
            let mut current = self.active(id)?;
            let child = current
                .as_mut()
                .and_then(|s| s.child.as_mut())
                .ok_or(FAILED)?;
            match child.try_wait() {
                Ok(None) => {
                    drop(current);
                    thread::sleep(Duration::from_millis(40));
                }
                Ok(Some(status)) if status.success() => {
                    let job = current.take().ok_or(EXPIRED)?;
                    let path = job.dir.path().join("output.mp4");
                    let output = tempfile::TempPath::try_from_path(path).map_err(|_| FAILED)?;
                    export::publish(output, &job.target)?;
                    return Ok(job.target.to_string_lossy().into_owned());
                }
                _ => {
                    current.take();
                    return Err(FAILED.into());
                }
            }
        }
    }

    fn cancel(&self, id: &str) -> Result<()> {
        let mut current = self.lock()?;
        if current.as_ref().is_some_and(|s| s.id == id) {
            current.take();
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn studio_begin(
    app: tauri::AppHandle,
    studio: State<'_, Studio>,
    title: String,
    frames: usize,
    audio: bool,
) -> Result<Option<String>> {
    if !(1..=MAX_FRAMES).contains(&frames) {
        return Err("成片不能为空，且不能超过 20 分钟。".into());
    }
    let studio = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let encoder = ffmpeg_files().0.ok_or(NO_FFMPEG)?;
        if studio.lock()?.is_some() {
            return Err(BUSY.into());
        }
        let Some(choice) = app
            .dialog()
            .file()
            .set_title("导出新闻视频")
            .add_filter("MP4 视频", &["mp4"])
            .set_file_name(file_name(&title))
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let FilePath::Path(path) = choice else {
            return Err("请选择本机保存文件夹。".into());
        };
        studio
            .begin(encoder, export::destination(&path)?, frames, audio)
            .map(Some)
    })
    .await
    .map_err(|_| FAILED)?
}

fn payload<'a>(request: &'a Request<'_>) -> Result<(&'a str, &'a [u8])> {
    let id = request
        .headers()
        .get("x-studio-id")
        .and_then(|s| s.to_str().ok())
        .ok_or(EXPIRED)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要二进制音视频数据。".into());
    };
    Ok((id, bytes))
}

#[tauri::command(async)]
pub(crate) fn studio_audio(studio: State<'_, Studio>, request: Request<'_>) -> Result<()> {
    let (id, bytes) = payload(&request)?;
    studio.audio(id, bytes)
}

#[tauri::command(async)]
pub(crate) fn studio_frame(studio: State<'_, Studio>, request: Request<'_>) -> Result<()> {
    let (id, bytes) = payload(&request)?;
    studio.frame(id, bytes)
}

#[tauri::command]
pub(crate) async fn studio_finish(studio: State<'_, Studio>, id: String) -> Result<String> {
    let studio = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || studio.finish(&id))
        .await
        .map_err(|_| FAILED)?
}

#[tauri::command(async)]
pub(crate) fn studio_cancel(studio: State<'_, Studio>, id: String) -> Result<()> {
    studio.cancel(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::video_media::{ffmpeg, run};
    use tauri::{ipc::CallbackFn, test, webview::InvokeRequest};

    #[test]
    fn sanitizes_dialog_names_and_rejects_invalid_frames() {
        assert_eq!(file_name(r#"../\*?:<>| 演播室 "#), "FishShow-演播室.mp4");
        assert_eq!(file_name("..."), "FishShow.mp4");
        for data in [
            b"".as_slice(),
            b"\xff\xd8\xff\xd9",
            b"\xff\xd8\xff\xc0\xff\xff\xff\xd9",
        ] {
            assert!(!valid_frame(data));
        }
        let mut sof = *b"\xff\xd8\xff\xc0\x00\x08\x08\x02\xd0\x05\x00\x03\xff\xd9";
        assert!(valid_frame(&sof));
        sof[8] -= 1;
        assert!(!valid_frame(&sof));
    }

    #[test]
    fn incomplete_or_stale_exports_cannot_publish() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("测试.mp4");
        let studio = Studio::default();
        let begin = || studio.begin("unused".into(), target.clone(), 1, true);
        let id = begin().unwrap();
        assert!(begin().is_err());
        assert!(studio.audio(&id, &[0; 2]).is_err());
        assert!(studio.audio("wrong", &[0; AUDIO_BYTES_PER_FRAME]).is_err());
        studio.audio(&id, &[0; AUDIO_BYTES_PER_FRAME]).unwrap();
        assert!(studio.audio(&id, &[0; AUDIO_BYTES_PER_FRAME]).is_err());
        assert!(studio.finish(&id).is_err());
        studio.cancel("wrong").unwrap();
        assert!(begin().is_err());
        studio.cancel(&id).unwrap();
        studio.cancel(&id).unwrap();
        assert!(studio.finish(&id).is_err());
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
    }

    #[test]
    #[ignore = "Requires FFmpeg with lavfi, libx264, AAC and ffprobe"]
    fn streams_binary_ipc_to_mp4_and_cleans_up() {
        let ff = ffmpeg().expect(NO_FFMPEG);
        let tmp = tempfile::tempdir().unwrap();
        let studio = Studio::default();
        let app = test::mock_builder()
            .manage(studio.clone())
            .invoke_handler(tauri::generate_handler![
                studio_audio,
                studio_frame,
                studio_finish
            ])
            .build(test::mock_context(test::noop_assets()))
            .unwrap();
        let view = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let send = |id: &str, cmd: &str, body| {
            let mut request = InvokeRequest {
                cmd: cmd.to_string(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body,
                headers: Default::default(),
                invoke_key: test::INVOKE_KEY.into(),
            };
            request.headers.insert("x-studio-id", id.parse().unwrap());
            test::get_ipc_response(&view, request).unwrap()
        };
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=1280x720:r=12:d=1",
                "-frames:v",
                "1",
                "frame.jpg",
                "-f",
                "lavfi",
                "-i",
                "sine=sample_rate=24000:duration=1",
                "-f",
                "s16le",
                "sound.raw",
            ]),
            tmp.path(),
            15,
            "生成测试片段",
        )
        .unwrap();
        let jpg = fs::read(tmp.path().join("frame.jpg")).unwrap();
        let target = tmp.path().join("取消.mp4");
        let id = studio
            .begin(ff.encoder.clone(), target.clone(), 12, false)
            .unwrap();
        studio.frame(&id, &jpg).unwrap();
        studio.cancel(&id).unwrap();
        assert!(!target.exists());
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
        for audio in [true, false] {
            let target = tmp.path().join(format!("新闻-{audio}.mp4"));
            let id = studio
                .begin(ff.encoder.clone(), target.clone(), 12, audio)
                .unwrap();
            if audio {
                assert!(studio.frame(&id, &jpg).is_err());
                send(
                    &id,
                    "studio_audio",
                    InvokeBody::Raw(fs::read(tmp.path().join("sound.raw")).unwrap()),
                );
            }
            for _ in 0..12 {
                send(&id, "studio_frame", InvokeBody::Raw(jpg.clone()));
            }
            assert!(studio.frame(&id, &jpg).is_err());
            let result = send(
                &id,
                "studio_finish",
                InvokeBody::Json(serde_json::json!({"id":id})),
            );
            assert_eq!(result.deserialize::<PathBuf>().unwrap(), target);
            let output = Command::new(&ff.probe)
                .args(["-v", "error", "-show_streams", "-of", "json"])
                .arg(&target)
                .output()
                .unwrap();
            let metadata: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
            let streams = metadata["streams"].as_array().unwrap();
            assert_eq!(streams.len(), 1 + usize::from(audio));
            assert_eq!(streams[0]["codec_name"], "h264");
            assert_eq!(streams[0]["pix_fmt"], "yuv420p");
            assert_eq!(streams[0]["width"], 1280);
            assert_eq!(streams[0]["height"], 720);
            assert_eq!(streams[0]["r_frame_rate"], "12/1");
            assert_eq!(streams[0]["nb_frames"], "12");
            assert_eq!(streams[0]["duration"], "1.000000");
            if audio {
                assert_eq!(streams[1]["codec_name"], "aac");
                assert_eq!(streams[1]["sample_rate"], "24000");
                assert_eq!(streams[1]["channels"], 1);
            }
        }
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 4);
    }
}
