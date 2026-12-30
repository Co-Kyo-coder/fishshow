use super::{video_media_status, MediaStatus, Result};

#[cfg(windows)]
fn installer(dir: &std::path::Path, status: &MediaStatus) -> Result<std::process::Command> {
    use std::{env, os::windows::process::CommandExt, path::PathBuf};
    // Ship the pinned installer inside the executable. No script, paths, URLs
    // or PowerShell arguments are accepted from the webview.
    let system = PathBuf::from(env::var_os("SystemRoot").ok_or("未找到 Windows 系统目录。")?)
        .join("System32");
    let mut script = String::from("& {\n");
    script.push_str(include_str!("../../../scripts/install-media.ps1"));
    script.push_str("\n} -ReleaseDirectory $env:FISHSHOW_INSTALL_DIR");
    if status.ffmpeg {
        script.push_str(" -SkipFFmpeg");
    }
    if status.whisper_cli {
        script.push_str(" -SkipWhisper");
    }
    if !status.models.is_empty() {
        script.push_str(" -SkipModel");
    }
    let mut command =
        std::process::Command::new(system.join("WindowsPowerShell/v1.0/powershell.exe"));
    command
        .current_dir(system)
        .env("FISHSHOW_INSTALL_DIR", dir)
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    Ok(command)
}

#[cfg(windows)]
fn install() -> Result<MediaStatus> {
    use std::sync::Mutex;
    static INSTALLING: Mutex<()> = Mutex::new(());
    let _guard = INSTALLING
        .try_lock()
        .map_err(|_| "正在补全转录组件，请稍后重新检查。")?;
    let status = video_media_status();
    if status.ffmpeg && status.whisper {
        return Ok(status);
    }
    if !status.ffmpeg && status.ffmpeg_override {
        return Err(
            "请检查 FISHSHOW_FFMPEG_DIR 指向的文件夹，需同时包含 ffmpeg.exe 和 ffprobe.exe。"
                .into(),
        );
    }
    let exe = std::env::current_exe().map_err(|_| "无法确定 FishShow 的安装位置。")?;
    let dir = exe.parent().ok_or("找不到 FishShow 所在目录。")?;
    let output = installer(dir, &status)?
        .output()
        .map_err(|_| "无法启动 Windows PowerShell，请手动安装转录组件。")?;
    let after = video_media_status();
    if after.ffmpeg && after.whisper {
        return Ok(after);
    }
    let log = String::from_utf8_lossy(&output.stdout);
    let errors = String::from_utf8_lossy(&output.stderr);
    let component = log
        .lines()
        .rev()
        .find_map(|line| {
            if line.contains("ggml-base.bin") {
                Some("Whisper Base 模型")
            } else if line.contains("whisper.zip") {
                Some("Whisper")
            } else if line.contains("ffmpeg.zip") {
                Some("FFmpeg")
            } else {
                None
            }
        })
        .unwrap_or("转录组件");
    if errors.contains("Invalid cache file") {
        return Err(format!(
            "{component} 的下载缓存校验失败。请检查程序旁的 .media-downloads-9.1-b5907 文件夹。"
        ));
    }
    Err(format!("{component} 未安装成功。请检查网络、磁盘空间和程序目录的写入权限后重试。已校验的下载可复用。"))
}

#[tauri::command]
pub(crate) async fn install_media_tools() -> Result<MediaStatus> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(install)
        .await
        .map_err(|_| "转录组件安装任务异常结束。".to_string())?;
    #[cfg(not(windows))]
    Err("自动补全仅支持 Windows x64。".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn embedded_installer_previews_without_writing_or_downloading() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("测试目录 [1] & demo");
        let output = installer(&dir, &video_media_status())
            .unwrap()
            .arg("-WhatIf")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(!dir.exists());
    }

    #[test]
    fn complete_install_is_offline_and_preserves_existing_files() {
        let temp = tempfile::tempdir().unwrap();
        let tools = temp.path().join("media-tools");
        std::fs::create_dir(&tools).unwrap();
        std::fs::write(tools.join("custom.bin"), b"original").unwrap();
        let mut status = video_media_status();
        status.ffmpeg = true;
        status.whisper_cli = true;
        status.models = vec!["custom"];
        let output = installer(temp.path(), &status).unwrap().output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            std::fs::read(tools.join("custom.bin")).unwrap(),
            b"original"
        );
    }
}
