//! Local OCR. Images stay in memory and are never passed to the summary service.
use base64::prelude::*;

const MAX_BYTES: usize = 4 * 1024 * 1024;
const INVALID: &str = "请选择有效的 PNG 或 JPEG 截图。";
const LARGE: &str =
    "截图过大，请裁剪后重试（最多 4 MiB、长边 4096 像素、总像素不超过 4096 × 2304）。";

pub(crate) fn image_bytes(image: &str) -> Result<Vec<u8>, String> {
    let (mime, encoded) = image.split_once(',').ok_or(INVALID)?;
    let signature: &[u8] = match mime {
        "data:image/png;base64" => b"\x89PNG\r\n\x1a\n",
        "data:image/jpeg;base64" => b"\xff\xd8\xff",
        _ => return Err(INVALID.into()),
    };
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(LARGE.into());
    }
    let bytes = BASE64_STANDARD.decode(encoded).map_err(|_| INVALID)?;
    if bytes.len() > MAX_BYTES {
        return Err(LARGE.into());
    }
    if !bytes.starts_with(signature) {
        return Err(INVALID.into());
    }
    Ok(bytes)
}

#[cfg(windows)]
mod local {
    use super::*;
    use windows::{
        core::HSTRING,
        Globalization::Language,
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform,
            ColorManagementMode, ExifOrientationMode, SoftwareBitmap,
        },
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };

    const NO_ENGINE: &str = "本机没有可用的 Windows 文字识别引擎，请在 Windows 语言选项中安装中文或英语的光学字符识别（OCR）组件。";

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: Always paired with one successful RoInitialize on this worker.
            unsafe { RoUninitialize() }
        }
    }

    fn decoder(bytes: &[u8], png: bool) -> windows::core::Result<BitmapDecoder> {
        let writer = DataWriter::new()?;
        writer.WriteBytes(bytes)?;
        let stream = InMemoryRandomAccessStream::new()?;
        stream.WriteAsync(&writer.DetachBuffer()?)?.join()?;
        stream.Seek(0)?;
        let codec = if png {
            BitmapDecoder::PngDecoderId()?
        } else {
            BitmapDecoder::JpegDecoderId()?
        };
        BitmapDecoder::CreateWithIdAsync(codec, &stream)?.join()
    }

    fn for_language(tag: &str) -> windows::core::Result<OcrEngine> {
        OcrEngine::TryCreateFromLanguage(&Language::CreateLanguage(&HSTRING::from(tag))?)
    }

    fn compact_chinese(raw: &str) -> String {
        // The Windows Chinese recognizer inserts a space between Han characters.
        let han = |c: char| matches!(c, '\u{3400}'..='\u{9fff}' | '：' | '。' | '，' | '、');
        let mut output = String::new();
        let mut chars = raw.chars().peekable();
        while let Some(ch) = chars.next() {
            output.push(ch);
            if han(ch) && chars.peek() == Some(&' ') && chars.clone().nth(1).is_some_and(han) {
                chars.next();
            }
        }
        output
    }

    fn scan(engine: &OcrEngine, bitmap: &SoftwareBitmap) -> windows::core::Result<Vec<String>> {
        let lines = engine.RecognizeAsync(bitmap)?.join()?.Lines()?;
        lines
            .into_iter()
            .map(|line| Ok(compact_chinese(&line.Text()?.to_string_lossy())))
            .collect()
    }

    fn rescan(
        engine: &OcrEngine,
        decoder: &BitmapDecoder,
        ratio: f32,
    ) -> windows::core::Result<Vec<String>> {
        let transform = BitmapTransform::new()?;
        transform
            .SetInterpolationMode(windows::Graphics::Imaging::BitmapInterpolationMode::Fant)?;
        transform.SetScaledWidth((decoder.PixelWidth()? as f32 * ratio) as u32)?;
        transform.SetScaledHeight((decoder.PixelHeight()? as f32 * ratio) as u32)?;
        let bitmap = decoder
            .GetSoftwareBitmapTransformedAsync(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Ignore,
                &transform,
                ExifOrientationMode::IgnoreExifOrientation,
                ColorManagementMode::DoNotColorManage,
            )?
            .join()?;
        scan(engine, &bitmap)
    }

    fn link(text: &str) -> bool {
        (text.starts_with("https://") || text.starts_with("http://"))
            && !text.contains(char::is_whitespace)
            && tauri::Url::parse(text)
                .is_ok_and(|url| url.host_str().is_some_and(|host| host.contains('.')))
    }

    // Video compression can turn punctuation into spaces or a "℃" glyph.
    // Accept punctuation only where the first pass saw a gap and the second
    // pass independently recognized the entire URL, including its path.
    fn matches_reading(raw: &str, mut candidate: &str) -> bool {
        for part in raw.replace('℃', ".c").split_ascii_whitespace() {
            let Some(rest) = candidate
                .strip_prefix(part)
                .or_else(|| candidate.strip_prefix(['.', ':'])?.strip_prefix(part))
            else {
                return false;
            };
            candidate = rest;
        }
        candidate.is_empty()
    }

    fn retry_links(lines: &mut [String], alternatives: &[String]) {
        for raw in lines
            .iter_mut()
            .filter(|s| s.starts_with("http") && !link(s))
        {
            if let Some(found) = alternatives
                .iter()
                .find(|s| link(s) && matches_reading(raw, s))
            {
                raw.clone_from(found);
            }
        }
    }

    pub(super) fn recognize(bytes: &[u8], png: bool) -> Result<String, String> {
        // SAFETY: This synchronous scope stays on the same blocking worker.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| NO_ENGINE)?;
        let _apartment = Apartment;
        let decoder = decoder(bytes, png).map_err(|_| INVALID)?;
        let width = decoder.PixelWidth().map_err(|_| INVALID)?;
        let height = decoder.PixelHeight().map_err(|_| INVALID)?;
        let max = OcrEngine::MaxImageDimension()
            .map_err(|_| NO_ENGINE)?
            .min(4096);
        if width > max || height > max || width * height > 4096 * 2304 {
            return Err(LARGE.into());
        }
        let engine = for_language("zh-CN")
            .or_else(|_| for_language("zh-TW"))
            .or_else(|_| for_language("en-US"))
            .or_else(|_| OcrEngine::TryCreateFromUserProfileLanguages())
            .map_err(|_| NO_ENGINE)?;
        let bitmap = decoder
            .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore)
            .and_then(|op| op.join())
            .map_err(|_| INVALID)?;
        let mut text =
            scan(&engine, &bitmap).map_err(|_| "Windows 文字识别失败，请尝试裁剪截图。")?;
        let unresolved = |lines: &[String]| lines.iter().any(|s| s.starts_with("http") && !link(s));
        if unresolved(&text) {
            if let Ok(second) = for_language("en-US").and_then(|english| scan(&english, &bitmap)) {
                retry_links(&mut text, &second);
            }
        }
        for ratio in [0.4, 0.35, 0.75] {
            if !unresolved(&text) {
                break;
            }
            if let Ok(second) = rescan(&engine, &decoder, ratio) {
                retry_links(&mut text, &second);
            }
        }
        Ok(text.join("\n"))
    }

    #[test]
    fn only_reuses_a_matching_reread_without_guessing_characters() {
        assert_eq!(
            compact_chinese("提 取 码 ： kHR7   git clone"),
            "提取码： kHR7   git clone"
        );
        let mut lines = [
            "https://example ℃ om/a".to_string(),
            "https://example ℃ om/b".to_string(),
        ];
        retry_links(
            &mut lines,
            &[
                "https://exam.ple.com/a".to_string(),
                "https://example.com/b".to_string(),
            ],
        );
        assert_eq!(lines, ["https://example ℃ om/a", "https://example.com/b"]);
        assert!(matches_reading(
            "https //example com/a",
            "https://example.com/a"
        ));
        assert!(!matches_reading(
            "https //example com/a",
            "https://exam.ple.com/a"
        ));
    }
}

#[tauri::command]
pub(crate) async fn screen_ocr(image: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = image_bytes(&image)?;
        #[cfg(windows)]
        return local::recognize(&bytes, bytes[0] == 0x89);
        #[cfg(not(windows))]
        {
            let _ = bytes;
            Err("画面文字识别需要 Windows 10 或 11。".into())
        }
    })
    .await
    .map_err(|_| "本地文字识别任务异常结束。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_external_mislabeled_and_overlarge_images() {
        for invalid in [
            "https://example.test/frame.png",
            "data:image/png;base64,/9j/",
            "data:image/jpeg;base64,not-base64",
            "data:image/svg+xml;base64,/9j/",
        ] {
            assert_eq!(image_bytes(invalid), Err(INVALID.into()));
        }
        let oversized = format!(
            "data:image/jpeg;base64,{}",
            "A".repeat(MAX_BYTES.div_ceil(3) * 4)
        );
        assert_eq!(image_bytes(&oversized), Err(LARGE.into()));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Requires Windows OCR language data and System.Drawing"]
    fn reads_a_synthetic_link_offline() {
        let dir = tempfile::tempdir().unwrap();
        let fixture = r#"
            $ErrorActionPreference = "Stop"
            Add-Type -AssemblyName System.Drawing
            $image = [System.Drawing.Bitmap]::new(1280, 720)
            $graphics = [System.Drawing.Graphics]::FromImage($image)
            $graphics.Clear([System.Drawing.Color]::White)
            $font = [System.Drawing.Font]::new("Arial", 32)
            $ink = [System.Drawing.Brushes]::Black
            $graphics.DrawString("Project website", $font, $ink, 32, 20)
            $graphics.DrawString("https://example.com/project", $font, $ink, 32, 96)
            $graphics.DrawString("https://github.com/openai/codex", $font, $ink, 32, 160)
            $graphics.DrawString("提取码：kHR7", $font, $ink, 32, 340)
            $image.Save((Join-Path $PWD "test.png"), [System.Drawing.Imaging.ImageFormat]::Png)
            $image.Save((Join-Path $PWD "test.jpg"), [System.Drawing.Imaging.ImageFormat]::Jpeg)
            $wide = [System.Drawing.Bitmap]::new(4097, 4)
            $wide.Save((Join-Path $PWD "wide.png"), [System.Drawing.Imaging.ImageFormat]::Png)
        "#;
        let shell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let status = std::process::Command::new(shell)
            .current_dir(dir.path())
            .args(["-NoProfile", "-Command", fixture])
            .status()
            .unwrap();
        assert!(status.success());
        let too_wide = std::fs::read(dir.path().join("wide.png")).unwrap();
        let encoded = format!("data:image/png;base64,{}", BASE64_STANDARD.encode(too_wide));
        assert_eq!(
            tauri::async_runtime::block_on(screen_ocr(encoded)),
            Err(LARGE.into())
        );
        for (name, mime) in [("test.png", "png"), ("test.jpg", "jpeg")] {
            let bytes = std::fs::read(dir.path().join(name)).unwrap();
            let image = format!("data:image/{mime};base64,{}", BASE64_STANDARD.encode(bytes));
            let text = tauri::async_runtime::block_on(screen_ocr(image)).unwrap();
            println!("{name}: {text}");
            assert!(text.lines().count() >= 2 && text.contains("https://example.com/project"));
        }
    }
}
