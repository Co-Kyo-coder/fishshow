//! Local speech for studio preview and export. Each line is returned as a WAV
//! so the renderer can use the actual length and waveform for timing.
use serde::Serialize;
use tauri::ipc::Response;

#[derive(Serialize)]
pub(crate) struct Voice {
    id: String,
    name: String,
    language: String,
}

#[cfg(windows)]
mod local {
    use super::Voice;
    use std::sync::OnceLock;
    use windows::{
        core::HSTRING,
        Media::SpeechSynthesis::{SpeechSynthesizer, VoiceInformation},
        Storage::Streams::{Buffer, DataReader, InputStreamOptions},
        Win32::System::Com::CoIncrementMTAUsage,
    };

    const UNAVAILABLE: &str = "无法读取 Windows 语音包，请在系统语言选项中安装文字转语音组件。";
    const FAILED: &str = "Windows 未能合成配音，请检查台词或切换音色。";
    const NO_CHINESE: &str =
        "未找到中文语音，请在 Windows 语言选项中安装中文文字转语音组件，或手动选择其他音色。";

    type Installed = Vec<(Voice, VoiceInformation)>;

    fn installed() -> windows::core::Result<Installed> {
        // windows-rs caches the speech factory for the process lifetime. Tearing
        // down the last MTA worker between calls can invalidate this factory.
        // SAFETY: Take one matching process-lifetime MTA reference, once only.
        static MTA: OnceLock<windows::core::Result<()>> = OnceLock::new();
        MTA.get_or_init(|| unsafe { CoIncrementMTAUsage() }.map(|_| ()))
            .clone()?;
        let mut voices = Vec::new();
        for info in SpeechSynthesizer::AllVoices()? {
            let voice = Voice {
                id: info.Id()?.to_string_lossy(),
                name: info.DisplayName()?.to_string_lossy(),
                language: info.Language()?.to_string_lossy(),
            };
            voices.push((voice, info));
        }
        voices.sort_by_key(|(v, _)| match v.language.to_ascii_lowercase().as_str() {
            "zh-cn" => 0,
            tag if tag.starts_with("zh-") => 1,
            _ => 2,
        });
        Ok(voices)
    }

    pub(super) fn voices() -> Result<Vec<Voice>, String> {
        Ok(installed()
            .map_err(|_| UNAVAILABLE)?
            .into_iter()
            .map(|(voice, _)| voice)
            .collect())
    }

    fn synthesize(
        text: &str,
        voice: &VoiceInformation,
        rate: f64,
    ) -> windows::core::Result<Vec<u8>> {
        let synth = SpeechSynthesizer::new()?;
        synth.SetVoice(voice)?;
        synth.Options()?.SetSpeakingRate(rate)?;
        // The script is plain text, including any markup produced by the AI.
        let stream = synth
            .SynthesizeTextToStreamAsync(&HSTRING::from(text))?
            .join()?;
        let size = stream.Size()?;
        if !(45..=8 * 1024 * 1024).contains(&size) {
            return Ok(Vec::new());
        }
        let size = size as u32;
        let buffer = stream
            .ReadAsync(&Buffer::Create(size)?, size, InputStreamOptions::None)?
            .join()?;
        let mut bytes = vec![0; size as usize];
        DataReader::FromBuffer(&buffer)?.ReadBytes(&mut bytes)?;
        Ok(bytes)
    }

    pub(super) fn speak(text: &str, voice: &str, rate: f64) -> Result<Vec<u8>, String> {
        let list = installed().map_err(|_| UNAVAILABLE)?;
        let (_, info) = if voice.is_empty() {
            list.iter()
                .find(|(v, _)| v.language.to_ascii_lowercase().starts_with("zh-"))
                .ok_or(NO_CHINESE)?
        } else {
            list.iter()
                .find(|(v, _)| v.id == voice)
                .ok_or("所选音色已不可用，请重新选择。")?
        };
        let bytes = synthesize(text, info, rate).map_err(|_| FAILED)?;
        if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
            return Err(FAILED.into());
        }
        Ok(bytes)
    }
}

#[tauri::command]
pub(crate) async fn studio_voices() -> Result<Vec<Voice>, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(local::voices)
        .await
        .map_err(|_| "读取本机音色异常结束。")?;
    #[cfg(not(windows))]
    Ok(Vec::new())
}

#[tauri::command]
pub(crate) async fn studio_speak(
    text: String,
    voice: String,
    rate: f64,
) -> Result<Response, String> {
    if text.trim().is_empty() || text.chars().count() > 160 || text.contains('\0') {
        return Err("每段配音台词须为 1 至 160 字。".into());
    }
    if !(0.8..=1.3).contains(&rate) {
        return Err("配音语速须为 0.8 至 1.3 倍。".into());
    }
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || local::speak(text.trim(), &voice, rate))
        .await
        .map_err(|_| "本地配音任务异常结束。")?
        .map(Response::new);
    #[cfg(not(windows))]
    {
        let _ = voice;
        Err("本机配音需要 Windows 10 或 11。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::block_on;

    #[test]
    fn rejects_invalid_lines_and_rates_before_synthesis() {
        for (text, rate) in [
            (" ".to_string(), 1.0),
            ("字".repeat(161), 1.0),
            ("你好".to_string(), 0.7),
            ("你好".to_string(), 1.4),
            ("你好".to_string(), f64::NAN),
        ] {
            assert!(block_on(studio_speak(text, String::new(), rate)).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Requires an installed Windows Chinese speech voice"]
    fn speaks_chinese_offline() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        let voices = block_on(studio_voices()).unwrap();
        for v in &voices {
            println!("{} ({})", v.name, v.language);
        }
        let first = &voices[0];
        assert!(first.language.to_ascii_lowercase().starts_with("zh-"));
        assert!(block_on(studio_speak("你好".into(), "unknown".into(), 1.0)).is_err());
        let render = |voice, rate| {
            let response =
                block_on(studio_speak("欢迎收看今天的视频精选。".into(), voice, rate)).unwrap();
            let InvokeResponseBody::Raw(bytes) = response.body().unwrap() else {
                panic!("expected binary WAV data")
            };
            assert!(bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE");
            assert!(bytes.len() > 10000 && bytes[128..].iter().any(|&b| b != 0));
            println!("{} bytes at {rate}x", bytes.len());
            bytes.len()
        };
        assert!(render(String::new(), 0.8) > render(first.id.clone(), 1.3));
    }
}
