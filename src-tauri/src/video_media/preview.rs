use super::{cdn_url, jpeg, Crop, Result, Sheet, NO_PREVIEW};
use serde_json::Value;
use tauri::Url;

fn asset(value: &Value, cid: u64, extension: &str) -> Result<Url> {
    const INVALID: &str = "预览图或时间表地址缺失或不受支持。";
    let url = value
        .as_str()
        .and_then(|s| cdn_url(s, true))
        .ok_or(INVALID)?;
    // Legacy sheets use <cid>-1.jpg, HD sheets use <cid>_<token>-0001.jpg.
    // The corresponding binary index has the same CID prefix.
    let stem = url
        .path()
        .strip_prefix("/bfs/videoshot/")
        .or_else(|| url.path().strip_prefix("/videoshotpvhdboss/"))
        .and_then(|name| name.strip_suffix(extension))
        .filter(|name| {
            name.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
        .ok_or(INVALID)?;
    let id = stem
        .split(['-', '_'])
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or(INVALID)?;
    if id != cid || id == 0 {
        return Err("预览图或时间表与当前视频分 P 不一致。".into());
    }
    Ok(url)
}

fn timestamps(
    data: &Value,
    cid: u64,
    fetch: &mut impl FnMut(&Url) -> Result<Vec<u8>>,
) -> Result<Vec<u32>> {
    const INVALID: &str = "B 站预览帧时间表无效。";
    let times = match &data["index"] {
        Value::Array(items) if !items.is_empty() => items
            .iter()
            .map(|v| v.as_u64().and_then(|n| u32::try_from(n).ok()))
            .collect::<Option<Vec<_>>>()
            .ok_or(INVALID)?,
        Value::Null | Value::Array(_) => {
            if data["pvdata"].is_null() {
                return Err(NO_PREVIEW.into());
            }
            let bytes = fetch(&asset(&data["pvdata"], cid, ".bin")?)?;
            if bytes.is_empty() || bytes.len() % 2 != 0 {
                return Err(INVALID.into());
            }
            bytes
                .chunks_exact(2)
                .map(|pair| u32::from(u16::from_be_bytes([pair[0], pair[1]])))
                .collect()
        }
        _ => return Err(INVALID.into()),
    };
    if times.windows(2).any(|pair| pair[0] > pair[1]) {
        return Err(INVALID.into());
    }
    Ok(times)
}

pub(super) fn previews(
    data: &Value,
    cid: u64,
    mut fetch: impl FnMut(&Url) -> Result<Vec<u8>>,
) -> Result<Vec<Sheet>> {
    let dimension = |key: &str| {
        data[key]
            .as_u64()
            .filter(|n| (1..=1024).contains(n))
            .map(|n| n as usize)
            .ok_or(NO_PREVIEW)
    };
    let (columns, rows) = (dimension("img_x_len")?, dimension("img_y_len")?);
    let (width, height) = (dimension("img_x_size")?, dimension("img_y_size")?);
    let images = data["image"].as_array().ok_or(NO_PREVIEW)?;
    if images.is_empty() || columns * width > 8192 || rows * height > 8192 {
        return Err(NO_PREVIEW.into());
    }
    let images = images
        .iter()
        .map(|value| asset(value, cid, ".jpg"))
        .collect::<Result<Vec<_>>>()?;
    let times = timestamps(data, cid, &mut fetch)?;
    // A leading zero sentinel can precede the first real frame at zero.
    let times = if times.starts_with(&[0, 0]) {
        &times[1..]
    } else {
        &times[..]
    };
    let capacity = columns * rows;
    if times.len() > images.len().saturating_mul(capacity) {
        return Err("预览帧时间表与拼图数量不匹配。".into());
    }
    let mut result = Vec::<Sheet>::new();
    let mut previous = None;
    for step in [1, 3, 5] {
        let index = times.len() * step / 6;
        if previous == Some(index) {
            continue;
        }
        let page = index / capacity;
        let tile = index % capacity;
        if previous.is_none_or(|old| old / capacity != page) {
            result.push(Sheet {
                src: jpeg(&fetch(&images[page])?)?,
                crops: vec![],
            });
        }
        result.last_mut().ok_or(NO_PREVIEW)?.crops.push(Crop {
            seconds: times[index],
            x: tile % columns * width,
            y: tile / columns * height,
            width,
            height,
        });
        previous = Some(index);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CID: u64 = 12345678901;

    fn hd() -> Value {
        json!({
            "img_x_len": 2, "img_y_len": 2, "img_x_size": 480, "img_y_size": 270,
            "image": ["//bimp.hdslb.com/videoshotpvhdboss/12345678901_sample-0001.jpg"],
            "pvdata": "//boss.hdslb.com/videoshotpvhdboss/12345678901_sample.bin"
        })
    }

    #[test]
    fn hd_previews_use_binary_seconds_only_when_the_json_index_is_absent_or_empty() {
        let mut data = hd();
        for mode in 0..3 {
            if mode == 1 {
                data["index"] = json!([]);
            }
            if mode == 2 {
                data["index"] = json!([0, 0, 8, 258]);
            }
            let mut calls = 0;
            let sheets = previews(&data, CID, |url| {
                calls += 1;
                assert_eq!(url.scheme(), "https");
                if url.path().ends_with(".bin") {
                    assert_ne!(mode, 2);
                    return Ok(vec![0, 0, 0, 8, 1, 2]);
                }
                Ok(vec![0xff, 0xd8, 0xff])
            })
            .unwrap();
            assert_eq!(calls, if mode == 2 { 1 } else { 2 });
            assert_eq!(
                sheets[0]
                    .crops
                    .iter()
                    .map(|c| (c.seconds, c.x, c.y))
                    .collect::<Vec<_>>(),
                [(0, 0, 0), (8, 480, 0), (258, 0, 270)]
            );
        }
    }

    #[test]
    fn rejects_foreign_assets_and_malformed_indexes_before_fetching_sheets() {
        let mut data = hd();
        data["image"][0] = json!("//i0.hdslb.com/bfs/videoshot/123456789011.jpg");
        assert!(previews(&data, CID, |_| panic!()).is_err());
        for bad in [
            "//boss.hdslb.com/videoshotpvhdboss/12345678902_sample.bin",
            "//boss.hdslb.com/videoshotpvhdboss/other.bin",
            "//boss.hdslb.com.bad.example/videoshotpvhdboss/12345678901_sample.bin",
        ] {
            let mut data = hd();
            data["pvdata"] = json!(bad);
            assert!(previews(&data, CID, |_| panic!()).is_err());
        }
        for bytes in [vec![], vec![0, 0, 1], vec![0, 8, 0, 1]] {
            assert!(previews(&hd(), CID, |url| {
                assert!(url.path().ends_with(".bin"));
                Ok(bytes.clone())
            })
            .is_err());
        }
    }
}
