//! Locate screenshots and recognition frames without downloading a whole DASH track.
use super::{tracks, Ffmpeg, Frame, FrameKind, Result, MIB};
use crate::transport;
use serde_json::Value;
use std::{fs, path::Path, time::Duration};

const BAD_INDEX: &str = "视频分段索引与媒体不一致。";
const MAX_BYTES: usize = 96 * MIB;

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

struct Timeline {
    ticks: u64,
    scale: u64,
    segments: Vec<(u64, u64, u64)>,
}

// Only accept flat SIDX entries. Offsets start at the end of the index,
// and timing is relative to the beginning of the selected part.
fn timeline(header: &[u8], index: usize, total: u64) -> Option<Timeline> {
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
    Some(Timeline {
        ticks,
        scale,
        segments,
    })
}

impl Timeline {
    fn sample(&self, time: u64) -> Option<Sample> {
        if time >= self.ticks {
            return None;
        }
        let pos = self.segments.partition_point(|&(_, _, t)| t <= time);
        let (start, next, at) = self.segments[pos - 1];
        (next - start <= 12 * MIB as u64).then_some(Sample {
            start,
            end: next - 1,
            seconds: time as f64 / self.scale as f64,
            offset: (time - at) as f64 / self.scale as f64,
        })
    }

    fn previews(&self) -> Option<Vec<Sample>> {
        [1, 3, 5]
            .into_iter()
            .map(|step| self.sample(self.ticks * step / 6))
            .collect()
    }
}

fn fetch(config: &str, first: u64, last: u64, buf: &mut Vec<u8>) -> Result<u64> {
    transport::download_range(
        config,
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
}

pub(super) struct Fragments {
    config: String,
    header: Vec<u8>,
    index: usize,
    timeline: Timeline,
    total: u64,
    remaining: usize,
    last: Option<u64>,
}

impl Fragments {
    pub(super) fn open(data: &Value, kind: FrameKind) -> Result<Self> {
        let (track, url) = tracks::indexed_video(data, kind)?;
        let (index, end) = bounds(track).ok_or(BAD_INDEX)?;
        let config = format!("url = {}\n", transport::quote(url.as_str()));
        let mut header = Vec::new();
        let total = fetch(&config, 0, end as u64 - 1, &mut header)?;
        if header.len() != end {
            return Err(BAD_INDEX.into());
        }
        let timeline = timeline(&header, index, total).ok_or(BAD_INDEX)?;
        Ok(Self {
            config,
            header,
            index,
            timeline,
            total,
            remaining: MAX_BYTES - end,
            last: None,
        })
    }

    pub(super) fn duration(&self) -> f64 {
        self.timeline.ticks as f64 / self.timeline.scale as f64
    }

    pub(super) fn seek(&mut self, seconds: f64, input: &Path) -> Result<f64> {
        let time = (seconds * self.timeline.scale as f64).floor() as u64;
        let sample = self
            .timeline
            .sample(time)
            .ok_or("所选视频片段过大或超出了时长。")?;
        self.load(&sample, input)?;
        Ok(sample.offset)
    }

    // Times are sorted, so adjacent frames in the same fragment reuse one file.
    fn load(&mut self, sample: &Sample, input: &Path) -> Result<()> {
        if self.last == Some(sample.start) {
            return Ok(());
        }
        self.remaining = self
            .remaining
            .checked_sub((sample.end - sample.start + 1) as usize)
            .ok_or("本次分段读取已达到 96 MiB 限制，请缩小时间范围。")?;
        std::thread::sleep(Duration::from_millis(700));
        self.header.truncate(self.index);
        if fetch(&self.config, sample.start, sample.end, &mut self.header)? != self.total {
            return Err(BAD_INDEX.into());
        }
        fs::write(input, &self.header).map_err(|_| "无法暂存视频片段。")?;
        self.last = Some(sample.start);
        Ok(())
    }
}

pub(super) fn frames(data: &Value, ff: &Ffmpeg, dir: &Path) -> Result<Vec<Frame>> {
    let mut fragments = Fragments::open(data, FrameKind::Preview)?;
    let plan = fragments.timeline.previews().ok_or(BAD_INDEX)?;
    let input = dir.join("fragment.mp4");
    let mut frames = Vec::new();
    for (i, sample) in plan.into_iter().enumerate() {
        fragments.load(&sample, &input)?;
        let src = ff.frame(
            &input,
            dir,
            &format!("sample-{i}.jpg"),
            sample.offset,
            true,
            FrameKind::Preview,
        )?;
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
    fn nearby_times_reuse_the_fragment_even_when_the_transfer_budget_is_exhausted() {
        let mut track = Fragments {
            config: String::new(),
            header: Vec::new(),
            index: 0,
            timeline: Timeline {
                ticks: 40,
                scale: 10,
                segments: vec![(10, 90, 0), (90, 120, 20)],
            },
            total: 120,
            remaining: 0,
            last: Some(10),
        };
        let path = Path::new("unused.mp4");
        assert_eq!(track.duration(), 4.0);
        assert_eq!(track.seek(0.5, path).unwrap(), 0.5);
        assert_eq!(track.seek(1.9, path).unwrap(), 1.9);
        assert!(track.seek(2.0, path).unwrap_err().contains("96 MiB"));
        assert!(track.seek(4.0, path).is_err());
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
            let index = timeline(&bytes, 12, start + 230).unwrap();
            let got = index.previews().unwrap();
            assert_eq!(got[0].start, start);
            assert_eq!(got[1].start, start + 100);
            assert_eq!(got[1].offset, 1.0);
            assert_eq!(got[2].end, start + 229);
            assert_eq!(got[2].seconds, 5.0);
            assert_eq!(index.sample(0).unwrap().offset, 0.0);
            assert_eq!(index.sample(19).unwrap().start, start);
            assert_eq!(index.sample(20).unwrap().start, start + 100);
            assert_eq!(index.sample(45).unwrap().offset, 0.0);
            assert_eq!(index.sample(59).unwrap().offset, 1.4);
            assert!(index.sample(60).is_none());
            assert!(timeline(&bytes, 12, start + 229).is_none());
            bytes[12 + table] = 0x80;
            assert!(timeline(&bytes, 12, start + 230).is_none());
        }
    }
}
