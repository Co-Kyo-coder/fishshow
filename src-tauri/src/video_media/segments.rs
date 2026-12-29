//! Extract three frames without downloading a whole DASH video track.
use super::{tracks, Ffmpeg, Frame, Result, MIB};
use crate::transport;
use serde_json::Value;
use std::{fs, path::Path, time::Duration};

const BAD_INDEX: &str = "视频分段索引与媒体不一致。";

fn bounds(track: &Value) -> Option<(usize, usize)> {
    let base = track
        .get("SegmentBase")
        .or_else(|| track.get("segment_base"))?;
    let range = |upper: &str, lower: &str| -> Option<(usize, usize)> {
        let (start, end) = base
            .get(upper)
            .or_else(|| base.get(lower))?
            .as_str()?
            .split_once('-')?;
        Some((
            start.parse().ok()?,
            end.parse::<usize>().ok()?.checked_add(1)?,
        ))
    };
    let (start, init) = range("Initialization", "initialization")?;
    let (index, end) = range("indexRange", "index_range")?;
    (start == 0 && init >= 12 && init == index && index < end && end <= MIB).then_some((index, end))
}

struct Sample {
    start: u64,
    end: u64,
    seconds: f64,
    offset: f64,
}

// Only accept flat SIDX entries. Offsets start at the end of the index,
// and timing is relative to the beginning of the selected part.
fn samples(header: &[u8], index: usize, total: u64) -> Option<Vec<Sample>> {
    let sidx = header.get(index..)?;
    let u32_at = |i: usize| -> Option<u32> {
        Some(u32::from_be_bytes(sidx.get(i..i + 4)?.try_into().ok()?))
    };
    if header.get(4..8)? != b"ftyp"
        || sidx.get(4..8)? != b"sidx"
        || u32_at(0)? as usize != sidx.len()
    {
        return None;
    }
    let scale = u32_at(16)? as u64;
    let (first_offset, table) = match sidx[8] {
        0 => (u32_at(24)? as u64, 32),
        1 => (u64::from_be_bytes(sidx.get(28..36)?.try_into().ok()?), 40),
        _ => return None,
    };
    let count = (u32_at(table - 4)? & 0xffff) as usize;
    if count == 0 || scale == 0 || table + 12 * count != sidx.len() {
        return None;
    }
    let mut start = (header.len() as u64).checked_add(first_offset)?;
    let mut ticks = 0u64;
    let mut segments = Vec::with_capacity(count);
    for i in (table..sidx.len()).step_by(12) {
        let size = u32_at(i)?;
        let duration = u32_at(i + 4)?;
        if size < 8 || size >> 31 != 0 || duration == 0 {
            return None;
        }
        let next = start.checked_add(size.into())?;
        if next > total {
            return None;
        }
        segments.push((start, next, ticks));
        start = next;
        ticks += u64::from(duration);
    }
    [1, 3, 5]
        .into_iter()
        .map(|step| {
            let time = ticks * step / 6;
            let (start, next, at) = segments[segments.partition_point(|&(_, _, t)| t <= time) - 1];
            (next - start <= 12 * MIB as u64).then_some(Sample {
                start,
                end: next - 1,
                seconds: time as f64 / scale as f64,
                offset: (time - at) as f64 / scale as f64,
            })
        })
        .collect()
}

pub(super) fn frames(data: &Value, ff: &Ffmpeg, dir: &Path) -> Result<Vec<Frame>> {
    let (track, url) = tracks::indexed_video(data)?;
    let (index, end) = bounds(track).ok_or(BAD_INDEX)?;
    let config = format!("url = {}\n", transport::quote(url.as_str()));
    let fetch = |first, last, buf: &mut Vec<u8>| {
        transport::download_range(
            &config,
            &[
                "--proto",
                "=https",
                "--suppress-connect-headers",
                "--connect-timeout",
                "5",
                "--max-time",
                "18",
                "--referer",
                "https://www.bilibili.com/",
                "--user-agent",
                "FishShow (local video reader)",
            ],
            first,
            last,
            tracks::VIDEO_LIMIT,
            buf,
        )
        .map_err(|e| tracks::failure(&e))
    };
    let mut header = Vec::new();
    let total = fetch(0, end as u64 - 1, &mut header)?;
    if header.len() != end {
        return Err(BAD_INDEX.into());
    }
    let plan = samples(&header, index, total).ok_or(BAD_INDEX)?;
    let input = dir.join("fragment.mp4");
    let mut last = None;
    let mut frames = Vec::new();
    for (i, sample) in plan.into_iter().enumerate() {
        if last != Some(sample.start) {
            std::thread::sleep(Duration::from_millis(700));
            header.truncate(index);
            if fetch(sample.start, sample.end, &mut header)? != total {
                return Err(BAD_INDEX.into());
            }
            fs::write(&input, &header).map_err(|_| "无法暂存视频片段。")?;
            last = Some(sample.start);
        }
        let src = ff.frame(&input, dir, &format!("sample-{i}.jpg"), sample.offset, true)?;
        frames.push(Frame {
            seconds: sample.seconds,
            src,
        });
    }
    Ok(frames)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_large_or_disjoint_header_ranges() {
        for (range, expected) in [
            ("12-99", Some((12, 100))),
            ("13-99", None),
            ("12-9999999", None),
        ] {
            let track = json!({"segment_base":{"initialization":"0-11","index_range":range}});
            assert_eq!(bounds(&track), expected);
        }
    }

    #[test]
    fn variable_fragments_follow_both_sidx_versions_and_first_offset() {
        for version in [0, 1] {
            let table = if version == 0 { 32 } else { 40 };
            let mut bytes = vec![0u8; 12 + table];
            bytes[4..8].copy_from_slice(b"ftyp");
            bytes[12..16].copy_from_slice(&((table + 36) as u32).to_be_bytes());
            bytes[16..20].copy_from_slice(b"sidx");
            bytes[20] = version;
            bytes[31] = 10;
            bytes[12 + table - 5] = 8;
            bytes[12 + table - 1] = 3;
            for (size, duration) in [(100u32, 20u32), (50, 25), (80, 15)] {
                bytes.extend(size.to_be_bytes());
                bytes.extend(duration.to_be_bytes());
                bytes.extend([0; 4]);
            }
            let start = bytes.len() as u64 + 8;
            let got = samples(&bytes, 12, start + 230).unwrap();
            assert_eq!(got[0].start, start);
            assert_eq!(got[1].start, start + 100);
            assert_eq!(got[1].offset, 1.0);
            assert_eq!(got[2].end, start + 229);
            assert_eq!(got[2].seconds, 5.0);
            assert!(samples(&bytes, 12, start + 229).is_none());
            bytes[12 + table] = 0x80;
            assert!(samples(&bytes, 12, start + 230).is_none());
        }
    }
}
