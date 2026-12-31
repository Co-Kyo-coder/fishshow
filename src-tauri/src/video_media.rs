//! Read authorized media in an isolated temporary folder. Network access is via
//! the existing HTTPS transport only; ffmpeg and Whisper receive local files.
mod embedded;
pub(crate) mod export;
pub(crate) mod install;
mod preview;
mod recognition;
mod segments;
pub(crate) mod studio;
mod tracks;
use crate::{bili_reader, transport};
use base64::prelude::*;
use preview::previews;
use serde::Serialize;
use serde_json::Value;
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Url;
use tracks::save_track;
#[cfg(test)]
use tracks::stream;

type Result<T> = std::result::Result<T, String>;
const MIB: usize = 1024 * 1024;
const API: &str = "https://api.bilibili.com/x";
const NO_FFMPEG: &str =
    "本地视频处理需要 ffmpeg 和 ffprobe，请放到 FishShow 同目录或设置 FISHSHOW_FFMPEG_DIR。";
const NO_WHISPER: &str = "未转录，请安装 whisper-cli 和多语言模型 ggml-base.bin，或导入字幕。";
const NO_PREVIEW: &str = "该视频没有可用的 B 站预览帧。";
static BUSY: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
struct Frame {
    seconds: f64,
    src: String,
}

#[derive(Clone, Copy)]
enum FrameKind {
    Preview,
    Recognition,
}

#[derive(Serialize)]
struct Crop {
    seconds: u32,
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}

#[derive(Serialize)]
struct Sheet {
    src: String,
    crops: Vec<Crop>,
}

#[derive(Serialize, Default)]
pub(crate) struct Media {
    embedded: bool,
    frames: Vec<Frame>,
    sheets: Vec<Sheet>,
    transcript: String,
    warning: String,
}

impl Media {
    fn warn(&mut self, message: &str) {
        if !self.warning.is_empty() {
            self.warning.push(' ');
        }
        self.warning.push_str(message);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaStatus {
    default_model: Option<&'static str>,
    models: Vec<&'static str>,
    encoder: bool,
    probe: bool,
    whisper_cli: bool,
    ffmpeg_override: bool,
    ffmpeg: bool,
    whisper: bool,
}

struct Ffmpeg {
    encoder: PathBuf,
    probe: PathBuf,
}

struct Whisper {
    language: &'static str,
    cli: PathBuf,
    model: PathBuf,
}

fn beside_app(name: &str) -> Option<PathBuf> {
    Some(env::current_exe().ok()?.parent()?.join(name))
}

// Do not search the working directory, which may be an unrelated project.
fn binary(name: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    let path = env::var_os("PATH").unwrap_or_default();
    beside_app(&file)
        .into_iter()
        .chain(beside_app("media-tools").map(|dir| dir.join(&file)))
        .chain(env::split_paths(&path).map(|dir| dir.join(&file)))
        .find(|p| p.is_absolute() && p.is_file())
}

fn ffmpeg_files() -> (Option<PathBuf>, Option<PathBuf>) {
    if let Some(dir) = env::var_os("FISHSHOW_FFMPEG_DIR").map(PathBuf::from) {
        if !dir.is_absolute() {
            return (None, None);
        }
        let encoder = dir.join(format!("ffmpeg{}", env::consts::EXE_SUFFIX));
        let probe = dir.join(format!("ffprobe{}", env::consts::EXE_SUFFIX));
        return (
            encoder.is_file().then_some(encoder),
            probe.is_file().then_some(probe),
        );
    }
    (binary("ffmpeg"), binary("ffprobe"))
}

fn ffmpeg() -> Option<Ffmpeg> {
    let (encoder, probe) = ffmpeg_files();
    Some(Ffmpeg {
        encoder: encoder?,
        probe: probe?,
    })
}

const BASE_MODEL: &str = "ggml-base.bin";
const TURBO_MODEL: &str = "ggml-large-v3-turbo-q5_0.bin";

fn model_path(id: &str) -> Option<PathBuf> {
    let file = match id {
        "custom" => {
            let p = PathBuf::from(env::var_os("FISHSHOW_WHISPER_MODEL")?);
            return (p.is_absolute() && p.is_file()).then_some(p);
        }
        "base" => BASE_MODEL,
        "turbo" => TURBO_MODEL,
        _ => return None,
    };
    beside_app(file).filter(|p| p.is_file()).or_else(|| {
        beside_app("media-tools")
            .map(|dir| dir.join(file))
            .filter(|p| p.is_file())
    })
}

fn whisper(model_id: Option<&str>, language: Option<&str>) -> Result<Whisper> {
    let language = match language.unwrap_or("auto") {
        "auto" => "auto",
        "zh" => "zh",
        "en" => "en",
        "ja" => "ja",
        _ => return Err("不支持所选的转录语言。".into()),
    };
    let model = match model_id {
        None | Some("auto") => ["custom", "turbo", "base"]
            .iter()
            .find_map(|id| model_path(id))
            .ok_or(NO_WHISPER)?,
        Some(id) => model_path(id).ok_or("所选转录模型不可用，请在转录窗口更换模型。")?,
    };
    Ok(Whisper {
        cli: binary("whisper-cli").ok_or(NO_WHISPER)?,
        model,
        language,
    })
}

#[tauri::command]
pub(crate) fn video_media_status() -> MediaStatus {
    let models: Vec<_> = ["custom", "turbo", "base"]
        .into_iter()
        .filter(|id| model_path(id).is_some())
        .collect();
    let (encoder, probe) = ffmpeg_files();
    let whisper_cli = binary("whisper-cli").is_some();
    MediaStatus {
        encoder: encoder.is_some(),
        probe: probe.is_some(),
        whisper_cli,
        ffmpeg_override: env::var_os("FISHSHOW_FFMPEG_DIR").is_some(),
        ffmpeg: encoder.is_some() && probe.is_some(),
        whisper: !models.is_empty() && whisper_cli,
        default_model: models.first().copied(),
        models,
    }
}

fn local_file(input: &str) -> Result<PathBuf> {
    let local = |path: &Path| {
        #[cfg(windows)]
        {
            use std::path::{Component, Prefix};
            if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
            {
                return false;
            }
        }
        path.is_absolute()
            && path
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|ext| {
                    matches!(
                        ext.to_ascii_lowercase().as_str(),
                        "mp4"
                            | "m4v"
                            | "mov"
                            | "mkv"
                            | "webm"
                            | "avi"
                            | "flv"
                            | "mp3"
                            | "m4a"
                            | "wav"
                            | "aac"
                            | "flac"
                            | "ogg"
                            | "opus"
                    )
                })
    };
    let path = Path::new(input);
    if !local(path) {
        return Err("请选择支持的本机视频或音频文件。".into());
    }
    let path = dunce::canonicalize(path).map_err(|_| "找不到本地视频文件。")?;
    if !local(&path) || !path.is_file() {
        return Err("请选择有效的本机视频文件。".into());
    }
    Ok(path)
}

fn run(cmd: &mut Command, dir: &Path, timeout: u64, action: &str) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .current_dir(dir)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| format!("{action}工具无法启动，请检查安装。"))?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(format!("{action}失败，请检查媒体格式和工具配置。")),
            Ok(None) if started.elapsed() < Duration::from_secs(timeout) => {
                std::thread::sleep(Duration::from_millis(100));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{action}超时或被中断。"));
            }
        }
    }
}

fn decoder(tool: &Path) -> Command {
    let mut cmd = Command::new(tool);
    // In particular, reject playlists that reference other files or URLs.
    cmd.stdout(Stdio::null()).args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,mp3,wav,aac,flac,ogg",
    ]);
    cmd
}

fn bounded_read(file: &Path, limit: usize) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    fs::File::open(file)
        .and_then(|f| f.take(limit as u64 + 1).read_to_end(&mut data))
        .map_err(|_| "无法读取媒体处理结果。")?;
    if data.is_empty() || data.len() > limit {
        return Err("媒体处理结果为空或超出大小限制。".into());
    }
    Ok(data)
}

fn jpeg(bytes: &[u8]) -> Result<String> {
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err("截图格式无效。".into());
    }
    Ok(format!(
        "data:image/jpeg;base64,{}",
        BASE64_STANDARD.encode(bytes)
    ))
}

impl Ffmpeg {
    fn frame(
        &self,
        path: &Path,
        dir: &Path,
        name: &str,
        at: f64,
        fragment: bool,
        kind: FrameKind,
    ) -> Result<String> {
        let mut command = decoder(&self.encoder);
        command.arg("-nostdin");
        // A single fMP4 fragment has no seek table. Decode from its first
        // keyframe, skipping only the small offset within this fragment.
        if !fragment {
            command.args(["-ss", &at.to_string()]);
        }
        command.arg("-i").arg(path);
        if fragment {
            command.args(["-ss", &at.to_string()]);
        }
        let (scale, quality, timeout, limit) = match kind {
            FrameKind::Preview => ("scale=960:540:force_original_aspect_ratio=decrease", "3", 30, MIB),
            // Preserve small text and portrait video without upscaling low-resolution sources.
            FrameKind::Recognition => (
                "scale='min(iw,if(gte(iw,ih),1920,1080))':'min(ih,if(gte(iw,ih),1080,1920))':force_original_aspect_ratio=decrease",
                "2", 10, 2 * MIB,
            ),
        };
        command.args([
            "-map",
            "0:v:0",
            "-frames:v",
            "1",
            "-vf",
            scale,
            "-q:v",
            quality,
            name,
        ]);
        run(&mut command, dir, timeout, "提取截图")?;
        jpeg(&bounded_read(&dir.join(name), limit)?)
    }

    fn duration(&self, input: &Path, dir: &Path) -> Result<f64> {
        let duration = dir.join("duration.txt");
        let fd = fs::File::create(&duration).map_err(|_| "无法保存视频时长。")?;
        run(
            decoder(&self.probe)
                .args([
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=nw=1:nk=1",
                    "-i",
                ])
                .arg(input)
                .stdout(fd),
            dir,
            15,
            "读取视频时长",
        )?;
        String::from_utf8_lossy(&bounded_read(&duration, 128)?)
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && *n > 0.0)
            .ok_or_else(|| "无法识别视频时长。".into())
    }

    fn frames(&self, input: &Path, dir: &Path, output: &mut Media) -> Result<()> {
        let seconds = self.duration(input, dir)?;
        for step in [1, 3, 5] {
            let at = (seconds * step as f64 / 6.0 * 1000.0).floor() / 1000.0;
            let name = format!("frame-{step}.jpg");
            let frame = self.frame(input, dir, &name, at, false, FrameKind::Preview);
            if let Ok(src) = frame {
                output.frames.push(Frame { seconds: at, src });
            }
        }
        match output.frames.len() {
            0 => Err("未能提取截图，视频可能过短或格式不受支持。".into()),
            3 => Ok(()),
            _ => Err("部分时间点无法截取画面。".into()),
        }
    }

    fn extract_audio(&self, input: &Path, dir: &Path) -> Result<()> {
        // Decode one extra second so an overlong recording cannot be silently truncated.
        run(
            decoder(&self.encoder)
                .args(["-nostdin", "-i"])
                .arg(input)
                .args([
                    "-map",
                    "0:a:0",
                    "-t",
                    "7201",
                    "-ar",
                    "16000",
                    "-ac",
                    "1",
                    "-c:a",
                    "pcm_s16le",
                    "speech.wav",
                ]),
            dir,
            180,
            "提取音频",
        )?;
        if fs::metadata(dir.join("speech.wav"))
            .map_err(|_| "无法读取音频。")?
            .len()
            > 7200 * 32000 + 1024
        {
            return Err("音频超过两小时，请分段转录。".into());
        }
        Ok(())
    }

    fn transcribe(&self, input: &Path, dir: &Path, speech: &Whisper) -> Result<String> {
        self.extract_audio(input, dir)?;
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get().clamp(1, 8));
        let mut cli = Command::new(&speech.cli);
        cli.stdout(Stdio::null())
            .arg("-m")
            .arg(&speech.model)
            .args([
                "-f",
                "speech.wav",
                "-l",
                speech.language,
                "-osrt",
                "-of",
                "speech",
                "-t",
                &threads.to_string(),
            ]);
        if speech.language == "zh" {
            cli.args(["--prompt", "以下是简体中文的语音转录，包含标点符号。"]);
        }
        run(&mut cli, dir, 7200, "本地语音转录")?;
        let text = String::from_utf8(bounded_read(&dir.join("speech.srt"), 2 * MIB)?)
            .map_err(|_| "转录结果编码无效。")?;
        if !text.contains("-->") {
            return Err("未识别出语音，请核对音轨或导入字幕。".into());
        }
        Ok(text)
    }
}

fn cdn_url(raw: &str, preview: bool) -> Option<Url> {
    if raw.len() > 8192 || raw.chars().any(char::is_control) {
        return None;
    }
    let mut url = if raw.starts_with("//") {
        Url::parse(&format!("https:{raw}")).ok()?
    } else {
        Url::parse(raw).ok()?
    };
    let host = url.host_str()?;
    let allowed = if preview {
        host.ends_with(".hdslb.com")
            && (url.path().starts_with("/bfs/videoshot/")
                || (matches!(host, "bimp.hdslb.com" | "boss.hdslb.com")
                    && url.path().starts_with("/videoshotpvhdboss/")))
    } else {
        host.ends_with(".bilivideo.com") || host.ends_with(".bilivideo.cn")
    };
    if !allowed
        || !matches!(url.scheme(), "http" | "https")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url)
}

// Signed CDN URLs go through stdin, without the Bilibili session cookie.
fn download(url: &Url, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = transport::request(
        &format!("url = {}\n", transport::quote(url.as_str())),
        &[
            "--proto",
            "=https",
            "--connect-timeout",
            "5",
            "--max-time",
            "18",
            "--referer",
            "https://www.bilibili.com/",
            "--user-agent",
            "FishShow (local video reader)",
        ],
        transport::Output::BodyAndStatus,
        limit,
    )
    .map_err(|e| match e {
        transport::Error::TooLarge | transport::Error::Exit(Some(63)) => {
            format!("媒体超过 {} MB，请选择本地视频。", limit / MIB)
        }
        _ => "读取媒体超时或连接失败。".to_owned(),
    })?;
    if !bytes.ends_with(b"\n200") {
        let status = bytes
            .get(bytes.len().saturating_sub(3)..)
            .and_then(|v| std::str::from_utf8(v).ok())
            .and_then(|v| v.parse::<u16>().ok())
            .ok_or("预览图响应异常。")?;
        return Err(tracks::failure(&transport::DownloadError::Http(status)));
    }
    bytes.truncate(bytes.len() - 4);
    Ok(bytes)
}

fn preview_sheets(part: &bili_reader::VideoPart, cookie: Option<&str>) -> Result<Vec<Sheet>> {
    let query = part.query();
    let shots = bili_reader::get_json(
        &format!("{API}/player/videoshot?{query}&index=1"),
        cookie,
        2 * MIB,
    )?;
    let data = bili_reader::check_api(&shots)?;
    part.check(data)?;
    previews(data, part.cid(), |url| {
        download(
            url,
            if url.path().ends_with(".bin") {
                64 * 1024
            } else {
                4 * MIB
            },
        )
    })
}

fn resolve_part(url: &str, cookie: Option<&str>) -> Result<(bili_reader::VideoPart, bool)> {
    let (bv, page) = bili_reader::locator(url)?;
    let meta = bili_reader::get_json(
        &format!("{API}/web-interface/view?bvid={bv}"),
        cookie,
        2 * MIB,
    )?;
    let video = bili_reader::check_api(&meta)?;
    let part = bili_reader::VideoPart::resolve(video, &bv, page)?;
    let allowed = video["rights"]["download"] == 1 || video["rights"]["download"] == true;
    Ok((part, allowed))
}

fn playback_data(
    part: &bili_reader::VideoPart,
    cookie: Option<&str>,
    quality: u32,
) -> Result<Value> {
    let query = part.query();
    let playback = bili_reader::get_json(
        &format!("{API}/player/playurl?{query}&qn={quality}&fnval=16&fnver=0"),
        cookie,
        2 * MIB,
    )?;
    let data = bili_reader::check_api(&playback)?;
    part.check(data)?;
    if data["is_preview"] == 1 || data["is_preview"] == true || data["is_preview"] == "1" {
        return Err("当前账号仅能试看，无法提取完整媒体。".into());
    }
    Ok(data.clone())
}

const NO_DOWNLOAD: &str = "视频未开放下载，无法提取完整画面或音频。可使用已获授权的本地文件。";

fn playback(url: &str, cookie: Option<&str>, quality: u32) -> Result<Value> {
    let (part, allowed) = resolve_part(url, cookie)?;
    if !allowed {
        return Err(NO_DOWNLOAD.into());
    }
    playback_data(&part, cookie, quality)
}

fn local_text(
    ff: &Ffmpeg,
    input: &Path,
    dir: &Path,
    model: Option<&str>,
    language: Option<&str>,
) -> Result<(String, bool)> {
    if let Some(text) = embedded::extract(ff, input, dir)? {
        return Ok((text, true));
    }
    let text = ff.transcribe(input, dir, &whisper(model, language)?)?;
    Ok((text, false))
}

fn process(
    url: &str,
    local: Option<&str>,
    transcribe: bool,
    cookie: Option<&str>,
    model: Option<&str>,
    language: Option<&str>,
) -> Result<Media> {
    let ff = ffmpeg();
    let mut output = Media::default();
    let temp = tempfile::tempdir().map_err(|_| "无法创建媒体临时目录。")?;
    let dir = temp.path();
    if let Some(input) = local {
        let path = local_file(input)?;
        let ff = ff.ok_or(NO_FFMPEG)?;
        if let Err(e) = ff.frames(&path, dir, &mut output) {
            output.warn(&e);
        }
        if transcribe {
            match local_text(&ff, &path, dir, model, language) {
                Ok((text, embedded)) => {
                    output.transcript = text;
                    output.embedded = embedded;
                }
                Err(e) => output.warn(&e),
            }
        }
        return Ok(output);
    }
    let (part, allowed) = resolve_part(url, cookie)?;
    let playback = if allowed && ff.is_some() {
        match playback_data(&part, cookie, 32) {
            Ok(data) => Some(data),
            Err(e) => {
                output.warn(&e);
                if tracks::blocks_more(&e) {
                    return Ok(output);
                }
                None
            }
        }
    } else {
        if !allowed {
            output.warn(NO_DOWNLOAD);
        } else if transcribe {
            output.warn(NO_FFMPEG);
        }
        None
    };

    // Do not make three stills depend on a complete video download. Only
    // fall back to the full track if neither lightweight source is usable.
    let source = ff.as_ref().zip(playback.as_ref());
    if let Some((ff, data)) = source {
        match segments::frames(data, ff, dir) {
            Ok(frames) => output.frames = frames,
            Err(e) if tracks::blocks_more(&e) => {
                output.warn(&e);
                return Ok(output);
            }
            Err(_) => {}
        }
    }
    if output.frames.is_empty() {
        match preview_sheets(&part, cookie) {
            Ok(sheets) => {
                output.sheets = sheets;
                output.warn("画面取自 B 站时间轴预览图。");
            }
            Err(e) if tracks::blocks_more(&e) => {
                output.warn(&e);
                return Ok(output);
            }
            Err(preview_error) => {
                if let Some((ff, data)) = source {
                    if let Err(e) = save_track(data, "video", dir)
                        .and_then(|path| ff.frames(&path, dir, &mut output))
                    {
                        output.warn(&e);
                        if tracks::blocks_more(&e) {
                            return Ok(output);
                        }
                    }
                }
                if output.frames.is_empty() {
                    output.warn(&preview_error);
                }
            }
        }
    }
    if let Some((ff, data)) = source.filter(|_| transcribe) {
        match whisper(model, language)
            .and_then(|speech| ff.transcribe(&save_track(data, "audio", dir)?, dir, &speech))
        {
            Ok(text) => output.transcript = text,
            Err(e) => output.warn(&e),
        }
    }
    Ok(output)
}

#[tauri::command]
pub(crate) async fn capture_recognition_frames(
    app: tauri::AppHandle,
    source: String,
    seconds: Vec<f64>,
    rights_confirmed: bool,
) -> Result<recognition::RecognitionFrames> {
    if !rights_confirmed {
        return Err("请先确认有权提取此视频的画面。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "已有媒体任务在运行，请稍后再试。")?;
        recognition::capture(&source, seconds, || crate::bili_account::session(&app))
    })
    .await
    .map_err(|_| "识别画面提取任务异常结束。")?
}

// A manual transcript is independent of frame extraction. A local input
// never queries the account, metadata or playback service.
#[tauri::command]
pub(crate) async fn transcribe_video(
    app: tauri::AppHandle,
    url: String,
    local_path: Option<String>,
    rights_confirmed: bool,
    model: Option<String>,
    language: Option<String>,
    sessdata: Option<String>,
    expected_user_id: Option<String>,
) -> Result<Media> {
    if !rights_confirmed {
        return Err("请先确认有权转录此视频。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "已有媒体任务在运行，请稍后再试。")?;
        let ff = ffmpeg().ok_or(NO_FFMPEG)?;
        let temp = tempfile::tempdir().map_err(|_| "无法创建媒体临时目录。")?;
        let (transcript, embedded) = if let Some(local) = local_path {
            local_text(
                &ff,
                &local_file(&local)?,
                temp.path(),
                model.as_deref(),
                language.as_deref(),
            )?
        } else {
            let speech = whisper(model.as_deref(), language.as_deref())?;
            let cookie = bili_reader::reader_session(
                &app,
                sessdata.as_deref(),
                expected_user_id.as_deref(),
            )?;
            let data = playback(&url, cookie.as_deref(), 32)?;
            let input = save_track(&data, "audio", temp.path())?;
            (ff.transcribe(&input, temp.path(), &speech)?, false)
        };
        Ok(Media {
            transcript,
            embedded,
            ..Media::default()
        })
    })
    .await
    .map_err(|_| "本地转录任务异常结束。")?
}

#[tauri::command]
pub(crate) async fn video_media(
    app: tauri::AppHandle,
    url: String,
    local_path: Option<String>,
    transcribe: bool,
    rights_confirmed: bool,
    model: Option<String>,
    language: Option<String>,
) -> Result<Media> {
    if !rights_confirmed {
        return Err("请先确认有权提取画面和转录此视频。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| "已有媒体任务在运行，请稍后再试。")?;
        let cookie = if local_path.is_some() {
            None
        } else {
            crate::bili_account::session(&app)?
        };
        process(
            &url,
            local_path.as_deref(),
            transcribe,
            cookie.as_deref(),
            model.as_deref(),
            language.as_deref(),
        )
    })
    .await
    .map_err(|_| "媒体处理任务异常结束。")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    #[ignore = "Requires an authorized FISHSHOW_TEST_VIDEO, network and FFmpeg"]
    fn public_part_fragments_and_preview() -> Result<()> {
        let url = env::var("FISHSHOW_TEST_VIDEO").map_err(|_| "请指定测试视频。")?;
        let (part, allowed) = resolve_part(&url, None)?;
        if !allowed {
            return Err(NO_DOWNLOAD.into());
        }
        let sheets = preview_sheets(&part, None)?;
        let points: Vec<_> = sheets
            .iter()
            .flat_map(|s| &s.crops)
            .map(|c| (c.seconds, c.width, c.height))
            .collect();
        eprintln!("Preview (seconds, width, height): {points:?}");
        assert_eq!(points.len(), 3);
        let dir = tempfile::tempdir().unwrap();
        let data = playback_data(&part, None, 32)?;
        let frames = segments::frames(&data, &ffmpeg().ok_or(NO_FFMPEG)?, dir.path())?;
        eprintln!(
            "DASH frame seconds: {:?}",
            frames.iter().map(|f| f.seconds).collect::<Vec<_>>()
        );
        assert_eq!(frames.len(), 3);
        assert!(frames
            .windows(2)
            .all(|f| f[0].seconds < f[1].seconds && f[0].src != f[1].src));
        Ok(())
    }

    #[test]
    fn rejects_arbitrary_models_and_invalid_language() {
        assert!(model_path("../unknown.bin").is_none());
        assert!(whisper(None, Some("--help")).is_err());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Requires a Windows Chinese voice, FFmpeg, whisper-cli and a multilingual model"]
    fn offline_mandarin_produces_timed_subtitles() {
        let dir = tempfile::tempdir().unwrap();
        let powershell = PathBuf::from(env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let synth = r#"
            $ErrorActionPreference='Stop'
            Add-Type -AssemblyName System.Speech
            $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
            try {
                $speaker = $voice.GetInstalledVoices() |
                    Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'zh' } |
                    Select-Object -First 1
                if (-not $speaker) { throw 'A Chinese voice is required' }
                $voice.SelectVoice($speaker.VoiceInfo.Name)
                $voice.SetOutputToWaveFile((Join-Path $PWD 'voice.wav'))
                $voice.Speak('大家好，今天我们来学习如何制作视频。首先打开电脑，选择一个音频文件，然后点击开始转录。')
            } finally { $voice.Dispose() }
        "#;
        run(
            Command::new(powershell).stdout(Stdio::null()).args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                synth,
            ]),
            dir.path(),
            30,
            "普通话合成",
        )
        .unwrap();
        let file = local_file(dir.path().join("voice.wav").to_str().unwrap()).unwrap();
        let text = ffmpeg()
            .unwrap()
            .transcribe(&file, dir.path(), &whisper(None, Some("zh")).unwrap())
            .unwrap();
        assert!(text.contains("-->"));
        let hits = [
            "大家好",
            "今天",
            "学习",
            "视频",
            "电脑",
            "音频",
            "文件",
            "开始",
        ]
        .iter()
        .filter(|word| text.contains(**word))
        .count();
        println!("Mandarin fixture: {hits}/8 phrases; {text}");
        assert!(hits >= 5);
    }

    #[test]
    fn validates_external_sources_and_disallows_playlists() {
        for unsafe_url in [
            "https://v.bilivideo.com.example.org/video.m4s",
            "https://token@v.bilivideo.cn/file",
            "https://v.bilivideo.com:4444/video",
            "file:///D:/Videos/video.mp4",
            "https://127.0.0.1/test",
            "https://v.bilivideo.com/a\r\nb",
        ] {
            assert!(cdn_url(unsafe_url, false).is_none());
        }
        assert!(cdn_url("https://i0.hdslb.com/other/file.jpg", true).is_none());
        assert_eq!(
            cdn_url("http://v.bilivideo.cn/foo", false)
                .unwrap()
                .scheme(),
            "https"
        );
        for path in [
            "C:/film.m3u8",
            "a.mp4",
            "//server/share/movie.mp4",
            "https://x/y.mp4",
        ] {
            assert!(local_file(path).is_err());
        }
    }

    #[test]
    fn chooses_requested_part_and_low_bandwidth_stream() {
        let video =
            json!({"bvid":"BV1xx411c7mD","pages":[{"page":1,"cid":111},{"page":2,"cid":222}]});
        let part = bili_reader::VideoPart::resolve(&video, "BV1xx411c7mD", 2).unwrap();
        assert_eq!(part.query(), "bvid=BV1xx411c7mD&cid=222");
        assert!(part.check(&json!({"cid":111})).is_err());
        assert!(bili_reader::VideoPart::resolve(&video, "BV1xx411c7mD", 3).is_err());
        assert!(bili_reader::VideoPart::resolve(&video, "BV1xx411c7mZ", 1).is_err());
        let data = json!({"dash": {
            "video":[
                {"id":80,"baseUrl":"https://v.bilivideo.com/big"},
                {"id":32,"base_url":"https://v.bilivideo.com/medium","bandwidth":50000},
                {"id":32,"baseUrl":"http://other.example/unknown","bandwidth":100}],
            "audio":[
                {"bandwidth":90000,"baseUrl":"//v.bilivideo.com/hi"},
                {"bandwidth":60000,"baseUrl":"//v.bilivideo.com/lo"}]
        }});
        assert_eq!(stream(&data, "video").unwrap().path(), "/medium");
        assert_eq!(stream(&data, "audio").unwrap().path(), "/lo");
    }

    #[test]
    fn previews_follow_real_timestamps_across_sheets_and_download_each_once() {
        let mut data = json!({
            "index":[0,0,2,9,11,23,27],"img_x_len":2,"img_y_len":2,
            "img_x_size":160,"img_y_size":90,
            "image":["//i0.hdslb.com/bfs/videoshot/111.jpg","//i0.hdslb.com/bfs/videoshot/111-1.jpg"]
        });
        let mut paths = vec![];
        let sheets = previews(&data, 111, |url| {
            paths.push(url.path().to_string());
            Ok(vec![0xff, 0xd8, 0xff])
        })
        .unwrap();
        assert_eq!(
            paths,
            ["/bfs/videoshot/111.jpg", "/bfs/videoshot/111-1.jpg"]
        );
        let points: Vec<_> = sheets
            .iter()
            .flat_map(|sheet| &sheet.crops)
            .map(|c| (c.seconds, c.x, c.y))
            .collect();
        assert_eq!(points, [(2, 160, 0), (11, 160, 90), (27, 160, 0)]);
        data["img_y_len"] = json!(0);
        assert!(previews(&data, 111, |_| panic!()).is_err());
    }

    #[test]
    #[ignore = "Requires FFmpeg with lavfi and ffprobe on PATH"]
    fn local_clip_produces_three_distinct_frames_and_whisper_pcm() {
        let ff = ffmpeg().expect(NO_FFMPEG);
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let name = "测试 片段.mp4";
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=25:duration=6",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=6",
                "-c:v",
                "mpeg4",
                "-c:a",
                "aac",
                name,
            ]),
            dir,
            20,
            "生成本地测试视频",
        )
        .unwrap();
        let path = dir.join(name);
        let output = process("", path.to_str(), false, None, None, None).unwrap();
        assert!(output.warning.is_empty(), "{}", output.warning);
        assert_eq!(output.frames.len(), 3);
        for (frame, second) in output.frames.iter().zip([1., 3., 5.]) {
            assert_eq!(frame.seconds, second);
            assert!(frame.src.starts_with("data:image/jpeg;base64,/9j/"));
        }
        assert_ne!(output.frames[0].src, output.frames[1].src);
        assert_ne!(output.frames[1].src, output.frames[2].src);
        ff.extract_audio(&path, dir).unwrap();
        let wav = fs::read(dir.join("speech.wav")).unwrap();
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[22..24], &1u16.to_le_bytes());
        assert_eq!(&wav[24..28], &16000u32.to_le_bytes());
        assert_eq!(&wav[34..36], &16u16.to_le_bytes());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Requires an installed English Windows voice, FFmpeg, whisper-cli and a multilingual model"]
    fn offline_clip_transcribes_synthetic_speech_and_extracts_three_frames() {
        let ff = ffmpeg().expect(NO_FFMPEG);
        whisper(None, None).expect(NO_WHISPER);
        let tmp = tempfile::Builder::new()
            .prefix("fishshow-offline-")
            .tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target"))
            .unwrap();
        let dir = tmp.path();
        // Only synthesize a fixed fixture to a temporary file. No microphone,
        // playback, user-provided media, or remote service is involved.
        let powershell = PathBuf::from(env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let synthesize = r#"
            $ErrorActionPreference = 'Stop'
            Add-Type -AssemblyName System.Speech
            $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
            try {
                $speaker = $voice.GetInstalledVoices() |
                    Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'en' } |
                    Select-Object -First 1
                if (-not $speaker) { throw 'An English voice is required' }
                $voice.SelectVoice($speaker.VoiceInfo.Name)
                $voice.SetOutputToWaveFile((Join-Path $PWD 'fixture.wav'))
                $voice.Speak('The sky is blue. The sun is shining. The grass is green. This is a test of our video project.')
            } finally {
                $voice.Dispose()
            }
        "#;
        run(
            Command::new(powershell).stdout(Stdio::null()).args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                synthesize,
            ]),
            dir,
            30,
            "Windows 英语语音合成",
        )
        .unwrap();
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=25",
                "-i",
                "fixture.wav",
                "-shortest",
                "-c:v",
                "mpeg4",
                "-c:a",
                "aac",
                "fixture.mp4",
            ]),
            dir,
            30,
            "生成带解说的测试视频",
        )
        .unwrap();
        let path = dir.join("fixture.mp4");
        let output = process("", path.to_str(), true, None, None, None).unwrap();
        assert!(output.warning.is_empty(), "{}", output.warning);
        assert_eq!(output.frames.len(), 3);
        for (i, frame) in output.frames.iter().enumerate() {
            assert!(frame.src.starts_with("data:image/jpeg;base64,/9j/"));
            assert!(frame.seconds > 0.0);
            for earlier in &output.frames[..i] {
                assert!(earlier.seconds < frame.seconds);
                assert_ne!(earlier.src, frame.src);
            }
        }
        let text = output.transcript.to_ascii_lowercase();
        assert!(text.contains("-->"), "Expected timed SRT text");
        let hits = ["sky", "blue", "sun", "grass", "green", "video", "project"]
            .iter()
            .filter(|word| text.contains(**word))
            .count();
        assert!(hits >= 4, "Unexpected transcription: {text}");
    }
}
