//! Save an authorized video to a user-selected local MP4 file.
use super::{decoder, ffmpeg, playback, run, tracks, Result, BUSY, NO_FFMPEG};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tauri_plugin_dialog::{DialogExt, FilePath};

const LOCAL_MP4: &str = "请选择本机文件夹，并使用 .mp4 文件名。";
const EXISTS: &str = "同名文件已存在，请更换文件名。";

fn local(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        {
            return false;
        }
    }
    path.is_absolute() && !path.to_string_lossy().starts_with("//")
}

// Validate the directory as well as the dialog result. The final name might
// not exist yet, or might be a dangling symlink that must not be replaced.
pub(super) fn destination(path: &Path) -> Result<PathBuf> {
    if !local(path)
        || !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
    {
        return Err(LOCAL_MP4.into());
    }
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(LOCAL_MP4)?;
    if name.contains(':') || name.chars().any(char::is_control) {
        return Err(LOCAL_MP4.into());
    }
    let dir =
        dunce::canonicalize(path.parent().ok_or(LOCAL_MP4)?).map_err(|_| "无法打开保存文件夹。")?;
    if !local(&dir) || !dir.is_dir() {
        return Err(LOCAL_MP4.into());
    }
    let target = dir.join(name);
    match fs::symlink_metadata(&target) {
        Ok(_) => Err(EXISTS.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(target),
        Err(_) => Err("无法检查目标文件，请选择其他保存位置。".into()),
    }
}

pub(super) fn publish(output: tempfile::TempPath, target: &Path) -> Result<()> {
    if !fs::symlink_metadata(&output).is_ok_and(|m| m.is_file() && m.len() > 0) {
        return Err("未生成可保存的 MP4 文件。".into());
    }
    // Another application may have created the destination during download.
    output.persist_noclobber(target).map_err(|e| {
        if e.error.kind() == ErrorKind::AlreadyExists {
            EXISTS.to_owned()
        } else {
            "保存 MP4 失败，请检查文件夹权限和可用空间。".to_owned()
        }
    })
}

fn mux(encoder: &Path, video: &Path, audio: Option<&Path>, target: &Path) -> Result<()> {
    // Stage the finished file on the destination volume. FFmpeg never opens
    // the final path, and errors or timeouts discard any partial output.
    let staging = tempfile::Builder::new()
        .prefix(".fishshow-")
        .tempdir_in(target.parent().ok_or(LOCAL_MP4)?)
        .map_err(|_| "无法在保存文件夹中创建临时文件。")?;
    let mut cmd = decoder(encoder);
    cmd.args(["-nostdin", "-n", "-xerror", "-i"]).arg(video);
    if let Some(audio) = audio {
        // FFmpeg's input restrictions apply to a single input at a time.
        cmd.args([
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,flv",
            "-i",
        ])
        .arg(audio);
    }
    cmd.args([
        "-map",
        "0:v:0",
        "-map",
        if audio.is_some() { "1:a:0" } else { "0:a:0?" },
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        "-abort_on",
        "empty_output+empty_output_stream",
        "-f",
        "mp4",
        "output.mp4",
    ]);
    run(&mut cmd, staging.path(), 300, "封装 MP4")?;
    let output = tempfile::TempPath::try_from_path(staging.path().join("output.mp4"))
        .map_err(|_| "无法读取封装后的 MP4 文件。")?;
    publish(output, target)
}

#[tauri::command]
pub(crate) async fn download_video(
    app: tauri::AppHandle,
    url: String,
    rights_confirmed: bool,
) -> Result<Option<String>> {
    if !rights_confirmed {
        return Err("请先确认有权下载此视频。".into());
    }
    let (bv, part) = crate::bili_reader::locator(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "已有媒体任务在运行，请稍后再试。")?;
        let Some(choice) = app
            .dialog()
            .file()
            .set_title("保存视频")
            .add_filter("MP4 视频", &["mp4"])
            .set_file_name(format!("{bv}-P{part}.mp4"))
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let FilePath::Path(path) = choice else {
            return Err(LOCAL_MP4.into());
        };
        let target = destination(&path)?;
        let name = target
            .file_name()
            .ok_or(LOCAL_MP4)?
            .to_string_lossy()
            .into_owned();
        let ff = ffmpeg().ok_or(NO_FFMPEG)?;
        let temp = tempfile::tempdir().map_err(|_| "无法创建媒体临时目录。")?;
        let cookie = crate::bili_account::session(&app)?;
        let data = playback(&url, cookie.as_deref(), 80)?;
        let video = tracks::save_export_video(&data, temp.path())?;
        let audio = if tracks::is_combined(&video) {
            None
        } else {
            Some(tracks::save_track(&data, "audio", temp.path())?)
        };
        mux(&ff.encoder, &video, audio.as_deref(), &target)?;
        Ok(Some(name))
    })
    .await
    .map_err(|_| "视频下载任务异常结束。")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn accepts_only_a_new_local_mp4_file() {
        let dir = tempfile::tempdir().unwrap();
        for invalid in [
            "video.mp4",
            "//server/share/video.mp4",
            r"\\server\share\video.mp4",
            r"\\.\C:\video.mp4",
            "https://example.com/video.mp4",
        ] {
            assert!(destination(Path::new(invalid)).is_err(), "{invalid}");
        }
        for name in ["file", "file.mp4.exe", "base:stream.mp4", "missing/f.mp4"] {
            assert!(destination(&dir.path().join(name)).is_err(), "{name}");
        }
        let target = destination(&dir.path().join("第二 分段.MP4")).unwrap();
        assert_eq!(target.file_name().unwrap(), "第二 分段.MP4");
        assert!(!target.exists());
        fs::write(&target, b"existing").unwrap();
        assert_eq!(destination(&target).unwrap_err(), EXISTS);
    }

    #[test]
    fn rejects_empty_output_and_keeps_files_created_during_download() {
        let dir = tempfile::tempdir().unwrap();
        let target = destination(&dir.path().join("video.mp4")).unwrap();
        let temporary = || {
            tempfile::NamedTempFile::new_in(dir.path())
                .unwrap()
                .into_temp_path()
        };
        assert!(publish(temporary(), &target).is_err());
        assert!(!target.exists());
        let partial = temporary();
        fs::write(&partial, b"downloaded").unwrap();
        fs::write(&target, b"keep").unwrap();
        assert!(publish(partial, &target).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"keep");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    #[ignore = "Requires FFmpeg with lavfi and ffprobe on PATH"]
    fn muxes_separate_local_tracks_and_remuxes_a_combined_clip() {
        let ff = ffmpeg().expect(NO_FFMPEG);
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90:rate=10:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=400:duration=1",
                "-map",
                "0:v:0",
                "-c:v",
                "mpeg4",
                "-f",
                "mp4",
                "video.m4s",
                "-map",
                "1:a:0",
                "-c:a",
                "aac",
                "-f",
                "mp4",
                "audio.m4s",
            ]),
            dir,
            20,
            "生成本机测试片段",
        )
        .unwrap();
        let merged = destination(&dir.join("分离 音视频.mp4")).unwrap();
        let combined = destination(&dir.join("完整片段.mp4")).unwrap();
        mux(
            &ff.encoder,
            &dir.join("video.m4s"),
            Some(&dir.join("audio.m4s")),
            &merged,
        )
        .unwrap();
        mux(&ff.encoder, &merged, None, &combined).unwrap();
        let probe = dir.join("probe.txt");
        run(
            decoder(&ff.probe)
                .args(["-show_entries", "stream=codec_type", "-of", "csv=p=0", "-i"])
                .arg(&combined)
                .stdout(fs::File::create(&probe).unwrap()),
            dir,
            15,
            "核对 MP4 音视频轨道",
        )
        .unwrap();
        let streams = fs::read_to_string(&probe).unwrap();
        assert_eq!(streams.lines().collect::<Vec<_>>(), ["video", "audio"]);
        let bytes = fs::read(&combined).unwrap();
        let offset = |tag: &[u8]| bytes.windows(4).position(|s| s == tag).unwrap();
        assert!(offset(b"moov") < offset(b"mdat"));

        let before = fs::read_dir(dir).unwrap().count();
        let failed = dir.join("失败.mp4");
        assert!(mux(&ff.encoder, &probe, None, &failed).is_err());
        assert!(!failed.exists());
        assert_eq!(fs::read_dir(dir).unwrap().count(), before);
    }
}
