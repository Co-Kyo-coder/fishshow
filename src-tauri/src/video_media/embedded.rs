//! Read embedded text subtitles before attempting speech recognition.
use super::{bounded_read, decoder, run, Ffmpeg, Result, MIB};
use serde_json::Value;
use std::{fs, path::Path, sync::LazyLock, time::Instant};

const LIMIT: usize = 2 * MIB;

fn text_tracks(streams: &[Value]) -> Vec<u32> {
    let mut tracks: Vec<_> = streams
        .iter()
        .filter_map(|stream| {
            // An explicit list excludes image-based PGS, DVD and DVB subtitles.
            if !matches!(
                stream["codec_name"].as_str()?,
                "subrip"
                    | "srt"
                    | "ass"
                    | "ssa"
                    | "webvtt"
                    | "mov_text"
                    | "text"
                    | "ttml"
                    | "microdvd"
                    | "sami"
                    | "subviewer"
                    | "subviewer1"
                    | "realtext"
                    | "mpl2"
                    | "jacosub"
                    | "pjs"
                    | "vplayer"
            ) {
                return None;
            }
            let index = u32::try_from(stream["index"].as_u64()?).ok()?;
            let language = stream["tags"]["language"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .split(['-', '_'])
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            let chinese = matches!(
                language.as_str(),
                "zh" | "chi" | "zho" | "cmn" | "yue" | "chs" | "cht" | "chinese" | "中文"
            );
            Some((!chinese, index))
        })
        .collect();
    tracks.sort_unstable();
    tracks.into_iter().map(|(_, index)| index).collect()
}

fn has_text(srt: &str) -> bool {
    static STYLE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"<[^>]*>|\{\\[^}]*\}").unwrap());
    let mut in_cue = false;
    for line in srt.lines().map(str::trim) {
        if line.is_empty() {
            in_cue = false;
        } else if line.contains(" --> ") {
            in_cue = true;
        } else if in_cue && !STYLE.replace_all(line, "").trim().is_empty() {
            return true;
        }
    }
    false
}

fn read_track(
    ff: &Ffmpeg,
    input: &Path,
    dir: &Path,
    index: u32,
    timeout: u64,
) -> Result<Option<String>> {
    let name = format!("track-{index}.srt");
    // Ask for an extra byte so reaching FFmpeg's safety limit cannot be
    // mistaken for a complete subtitle that fits the library limit.
    run(
        decoder(&ff.encoder)
            .args(["-nostdin", "-n", "-xerror", "-i"])
            .arg(input)
            .args([
                "-map",
                &format!("0:{index}"),
                "-c:s",
                "srt",
                "-fs",
                &(LIMIT + 1).to_string(),
                "-f",
                "srt",
                &name,
            ]),
        dir,
        timeout,
        "提取内嵌字幕",
    )?;
    let file = dir.join(name);
    let bytes = fs::metadata(&file).map_err(|_| "无法读取内嵌字幕。")?.len();
    if bytes == 0 {
        return Ok(None);
    }
    if bytes > LIMIT as u64 {
        return Err("内嵌字幕超过 2 MiB，请分段导入。".into());
    }
    let srt = String::from_utf8(bounded_read(&file, LIMIT)?).map_err(|_| "内嵌字幕编码无效。")?;
    Ok(has_text(&srt).then_some(srt))
}

pub(super) fn extract(ff: &Ffmpeg, input: &Path, dir: &Path) -> Result<Option<String>> {
    let input = super::local_file(input.to_str().ok_or("本机视频路径无效。")?)?;
    let work = tempfile::tempdir_in(dir).map_err(|_| "无法创建字幕临时目录。")?;
    let info = work.path().join("streams.json");
    let out = fs::File::create(&info).map_err(|_| "无法保存字幕轨信息。")?;
    run(
        decoder(&ff.probe)
            .args([
                "-select_streams",
                "s",
                "-show_entries",
                "stream=index,codec_name:stream_tags=language",
                "-of",
                "json",
                "-i",
            ])
            .arg(&input)
            .stdout(out),
        work.path(),
        15,
        "读取内嵌字幕轨",
    )?;
    let probe: Value = serde_json::from_slice(&bounded_read(&info, 128 * 1024)?)
        .map_err(|_| "字幕轨信息无效。")?;
    let streams = probe["streams"].as_array().ok_or("缺少字幕轨信息。")?;
    let mut problem = None;
    // A blank or unreadable preferred track should not hide another usable one.
    // Share one timeout across tracks, including files with many empty tracks.
    let started = Instant::now();
    for index in text_tracks(streams) {
        let timeout = 60_u64.saturating_sub(started.elapsed().as_secs());
        if timeout == 0 {
            return Err("提取内嵌字幕超时。".into());
        }
        match read_track(ff, &input, work.path(), index, timeout) {
            Ok(Some(text)) => return Ok(Some(text)),
            Ok(None) => (),
            Err(error) => problem = Some(error),
        }
    }
    problem.map_or(Ok(None), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::process::{Command, Stdio};

    #[test]
    fn ranks_chinese_text_tracks_first_and_skips_images() {
        let streams = json!([
            {"index":1, "codec_name":"subrip", "tags":{"language":"eng"}},
            {"index":2, "codec_name":"hdmv_pgs_subtitle", "tags":{"language":"chi"}},
            {"index":3, "codec_name":"mov_text", "tags":{"language":"ZH-Hant"}},
            {"index":4, "codec_name":"webvtt"},
            {"index":5, "codec_name":"ass", "tags":{"language":"chi"}},
            {"index":6, "codec_name":"dvd_subtitle", "tags":{"language":"zho"}},
            {"index":7, "codec_name":"subrip", "tags":{"language":"zho"}},
            {"index":8, "codec_name":"webvtt", "tags":{"language":"zh_CN"}},
            {"index":-1, "codec_name":"ass"},
        ]);
        assert_eq!(text_tracks(streams.as_array().unwrap()), [3, 5, 7, 8, 1, 4]);
        assert!(text_tracks(&[]).is_empty());
    }

    #[test]
    fn timestamps_and_formatting_only_do_not_count_as_text() {
        let cue = "1\r\n00:00:00,000 --> 00:00:01,000\r\n";
        assert!(!has_text(cue));
        assert!(!has_text(&format!("{cue}{{\\an8}}<i> </i>\r\n\r\n2\r\n")));
        assert!(has_text(&format!("{cue}<i>字幕正文</i>\r\n")));
    }

    #[test]
    #[ignore = "Requires FFmpeg with lavfi and ffprobe on PATH"]
    fn selects_embedded_chinese_subtitles_without_an_audio_track() {
        let ff = super::super::ffmpeg().expect(super::super::NO_FFMPEG);
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        for (name, text) in [("en.srt", "English"), ("zh.srt", "优先读取中文字幕")] {
            fs::write(
                dir.join(name),
                format!("1\n00:00:00,100 --> 00:00:00,900\n{text}\n\n"),
            )
            .unwrap();
        }
        run(
            Command::new(&ff.encoder).stdout(Stdio::null()).args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=size=160x90:rate=10:duration=1",
                "-i",
                "en.srt",
                "-i",
                "zh.srt",
                "-map",
                "0:v:0",
                "-map",
                "1:s:0",
                "-map",
                "2:s:0",
                "-an",
                "-c:v",
                "mpeg4",
                "-c:s",
                "mov_text",
                "-metadata:s:s:0",
                "language=eng",
                "-metadata:s:s:1",
                "language=zho",
                "silent.mp4",
            ]),
            dir,
            20,
            "生成无音轨字幕测试片段",
        )
        .unwrap();
        // An unknown model and no audio would both fail if ASR were attempted.
        let output = super::super::process(
            "",
            dir.join("silent.mp4").to_str(),
            true,
            None,
            Some("missing-model"),
            None,
        )
        .unwrap();
        assert!(output.embedded);
        let srt = output.transcript;
        assert!(srt.contains("优先读取中文字幕"));
        assert!(srt.contains(" --> "));
        assert!(!srt.contains("English"));
    }
}
