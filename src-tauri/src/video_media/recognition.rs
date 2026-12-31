//! On-demand high-resolution stills. This command only extracts the requested images.
use super::{
    bili_reader, ffmpeg, local_file, playback, segments::Fragments, Frame, FrameKind, Result, MIB,
    NO_FFMPEG,
};
use serde::Serialize;
use std::{
    path::Path,
    time::{Duration, Instant},
};

const MAX_FRAMES: usize = 18;
const MAX_DATA: usize = 24 * MIB;

#[derive(Default, Serialize)]
pub(crate) struct RecognitionFrames {
    frames: Vec<Frame>,
    warnings: Vec<String>,
}

fn times(mut seconds: Vec<f64>) -> Result<Vec<f64>> {
    if !(1..=MAX_FRAMES).contains(&seconds.len())
        || seconds.iter().any(|s| !s.is_finite() || *s < 0.0)
    {
        return Err(format!(
            "每次请选择 1 至 {MAX_FRAMES} 个有效时间点，秒数不能为负。"
        ));
    }
    seconds.sort_unstable_by(f64::total_cmp);
    seconds.dedup();
    Ok(seconds)
}

pub(super) fn capture(
    source: &str,
    seconds: Vec<f64>,
    session: impl FnOnce() -> Result<Option<String>>,
) -> Result<RecognitionFrames> {
    let points = times(seconds)?;
    let ff = ffmpeg().ok_or(NO_FFMPEG)?;
    let temp = tempfile::tempdir().map_err(|_| "无法创建媒体临时目录。")?;
    let dir = temp.path();
    let (input, duration, mut fragments) = if Path::new(source).is_absolute() {
        let input = local_file(source)?;
        let extension = input
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(
            extension.as_str(),
            "mp4" | "mov" | "mkv" | "webm" | "m4v" | "flv" | "avi"
        ) {
            return Err("请选择支持的本机视频文件。".into());
        }
        let duration = ff.duration(&input, dir)?;
        (input, duration, None)
    } else {
        bili_reader::locator(source)?;
        let data = playback(source, session()?.as_deref(), 80)?;
        let track = Fragments::open(&data, FrameKind::Recognition)?;
        (dir.join("fragment.mp4"), track.duration(), Some(track))
    };

    let mut output = RecognitionFrames::default();
    let mut remaining = MAX_DATA;
    let started = Instant::now();
    for (i, seconds) in points.into_iter().enumerate() {
        if seconds >= duration {
            output.warnings.push(format!(
                "部分时间点超出视频时长（{duration:.2} 秒），已跳过。"
            ));
            break;
        }
        if started.elapsed() >= Duration::from_secs(45) {
            output
                .warnings
                .push("本次提取用时过长，已停止后续取图。请减少时间点后重试。".into());
            break;
        }
        // A range error stops further network requests. Earlier frames remain usable.
        let offset = if let Some(track) = &mut fragments {
            match track.seek(seconds, &input) {
                Ok(offset) => offset,
                Err(error) => {
                    output.warnings.push(error);
                    break;
                }
            }
        } else {
            seconds
        };
        match ff.frame(
            &input,
            dir,
            &format!("recognition-{i}.jpg"),
            offset,
            fragments.is_some(),
            FrameKind::Recognition,
        ) {
            Ok(src) => {
                let Some(bytes) = remaining.checked_sub(src.len()) else {
                    output
                        .warnings
                        .push("本次截图已达到大小限制，请分段识别。".into());
                    break;
                };
                remaining = bytes;
                output.frames.push(Frame { seconds, src });
            }
            Err(error) => output
                .warnings
                .push(format!("第 {seconds} 秒未取得画面。{error}")),
        }
    }
    if output.frames.is_empty() {
        return Err(output.warnings.join(" "));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::video_media::run;
    use std::process::{Command, Stdio};

    #[test]
    fn requested_times_are_bounded_sorted_and_unique() {
        assert_eq!(times(vec![1.25, 0.0, 1.25, 0.2]).unwrap(), [0.0, 0.2, 1.25]);
        assert!(times(vec![]).is_err());
        assert!(times(vec![1.0; 19]).is_err());
        for time in [-0.1, f64::NAN, f64::INFINITY] {
            assert!(times(vec![time]).is_err());
        }
    }

    #[test]
    #[ignore = "Requires FFmpeg with lavfi and ffprobe"]
    fn local_portrait_clip_returns_only_valid_times_and_never_queries_account() {
        let ff = ffmpeg().expect(NO_FFMPEG);
        let tmp = tempfile::tempdir().unwrap();
        let name = "竖屏 识别.mp4";
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=720x1280:rate=12:duration=2",
                "-c:v",
                "mpeg4",
                name,
            ]),
            tmp.path(),
            20,
            "生成本地测试视频",
        )
        .unwrap();
        let path = tmp.path().join(name);
        let local = path.to_str().unwrap();
        let output = capture(local, vec![1.5, 0.0, 1.5, 2.0], || panic!()).unwrap();
        assert_eq!(output.frames.len(), 2);
        assert_eq!(output.frames[0].seconds, 0.0);
        assert_eq!(output.frames[1].seconds, 1.5);
        assert!(output.frames[0]
            .src
            .starts_with("data:image/jpeg;base64,/9j/"));
        assert_ne!(output.frames[0].src, output.frames[1].src);
        assert_eq!(output.warnings.len(), 1);
        assert!(capture(local, vec![2.0], || panic!()).is_err());
        for invalid in [
            "not-a-path.mp4",
            "https://example.org/file.mp4",
            "file:///fake.mp4",
        ] {
            assert!(capture(invalid, vec![0.0], || panic!()).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Requires FFmpeg drawtext, ffprobe and a Windows OCR language pack"]
    fn reads_an_address_visible_only_during_the_middle_of_a_clip() {
        let ff = ffmpeg().expect(NO_FFMPEG);
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(
            tmp.path().join("address.txt"),
            "https://example.com/project",
        )
        .unwrap();
        let fonts = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("Fonts");
        std::fs::copy(fonts.join("arial.ttf"), tmp.path().join("fixture.ttf")).unwrap();
        let input = "color=white:s=1280x720:d=4:r=10,drawtext=fontfile=fixture.ttf:textfile=address.txt:fontsize=40:x=40:y=220:fontcolor=black:enable='between(t,1,2)'";
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-nostdin", "-v", "error", "-f", "lavfi", "-i", input, "-c:v", "mpeg4", "-q:v",
                "2", "test.mp4",
            ]),
            tmp.path(),
            20,
            "生成测试视频",
        )
        .unwrap();
        let video = tmp.path().join("test.mp4");
        let result = capture(video.to_str().unwrap(), vec![0.0, 1.5, 3.0], || panic!()).unwrap();
        assert_eq!(result.frames.len(), 3);
        for frame in result.frames {
            let text =
                tauri::async_runtime::block_on(crate::screen_ocr::screen_ocr(frame.src)).unwrap();
            assert_eq!(
                text.contains("https://example.com/project"),
                frame.seconds == 1.5,
                "{text}"
            );
        }
    }
}
