//! Select only the tracks returned for this authorized play URL. Signed URLs
//! stay in memory and go to curl over stdin. No cookies or redirects on CDN requests.
use super::{cdn_url, FrameKind, Result, MIB};
use crate::transport::{self, DownloadError, Error};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::File,
    io::{Read, Seek},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::Url;
use tempfile::NamedTempFile;

const AUDIO_LIMIT: usize = 384 * MIB; // Over two hours at 320 kbit/s.
pub(super) const VIDEO_LIMIT: usize = 1024 * MIB;
const EXPORT_LIMIT: usize = 2048 * MIB;
const COMBINED: &str = "combined.mp4";
const MAX_REQUESTS: usize = 8;
const DENIED: &str = "当前账号没有读取该内容的权限，请选择已获授权的本地视频。";
const LIMITED: &str = "B 站暂时限制了媒体请求，请稍后再试。";
const DISK: &str = "无法暂存媒体，请检查本机磁盘空间。";
const MISSING: &str = "未取得可用的音视频轨道。";

pub(super) fn blocks_more(message: &str) -> bool {
    [
        "暂时限制",
        "没有读取该内容的权限",
        "未允许本次访问",
        "重新扫码登录",
        "要求验证",
    ]
    .into_iter()
    .any(|reason| message.contains(reason))
}

pub(super) fn is_combined(path: &Path) -> bool {
    path.file_name().is_some_and(|name| name == COMBINED)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Profile {
    Audio,
    Frames,
    Export,
}

fn number(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

fn restricted(track: &Value) -> bool {
    ["is_preview", "isPreview", "is_drm", "isDrm"]
        .iter()
        .any(|key| {
            let flag = &track[*key];
            flag == true || flag == "true" || number(flag).is_some_and(|n| n != 0)
        })
}

fn resolution(track: &Value, quality: u64) -> u64 {
    if let Some(h) = number(&track["height"]).filter(|h| *h > 0) {
        return number(&track["width"])
            .filter(|w| *w > 0)
            .unwrap_or(h)
            .min(h);
    }
    match quality {
        6 => 240,
        16 => 360,
        32 => 480,
        64 | 74 => 720,
        80 | 112 | 116 => 1080,
        _ => 0,
    }
}

fn rank(track: &Value, profile: Profile) -> Option<(u64, u64, u64)> {
    if restricted(track) {
        return None;
    }
    let rate = number(&track["bandwidth"]).filter(|v| *v > 0);
    let quality = number(&track["id"]).unwrap_or_default();
    if profile == Profile::Audio {
        return Some((rate.unwrap_or(u64::MAX), quality, 0));
    }
    let height = resolution(track, quality);
    if profile == Profile::Export {
        if quality > 116 || !(1..=1080).contains(&height) {
            return None;
        }
        Some((1080 - height, 116 - quality, u64::MAX - rate.unwrap_or(0)))
    } else {
        let distance = if height == 0 {
            u64::MAX
        } else {
            height.abs_diff(480)
        };
        Some((distance, 0, rate.unwrap_or(u64::MAX)))
    }
}

fn choices(data: &Value, profile: Profile) -> Vec<(&Value, bool)> {
    let kind = if profile == Profile::Audio {
        "audio"
    } else {
        "video"
    };
    let mut tracks: Vec<_> = data["dash"][kind]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|track| Some((rank(track, profile)?, track)))
        .collect();
    tracks.sort_by_key(|(key, _)| *key);
    let mut result: Vec<_> = tracks.into_iter().map(|(_, t)| (t, false)).collect();
    // A single progressive file contains both streams. Never mistake the
    // first segment of a multi-file response for a complete video.
    if let Some([file]) = data["durl"].as_array().map(Vec::as_slice) {
        let quality = number(&data["quality"]).unwrap_or_default();
        if !restricted(file)
            && (profile != Profile::Export
                || (quality <= 116 && (1..=1080).contains(&resolution(file, quality))))
        {
            result.push((file, true));
        }
    }
    result
}

fn urls(track: &Value) -> Vec<Url> {
    let mut result = Vec::new();
    for key in ["baseUrl", "base_url", "url", "backupUrl", "backup_url"] {
        let values = match &track[key] {
            Value::Array(items) => items.as_slice(),
            value => std::slice::from_ref(value),
        };
        for url in values.iter().filter_map(|s| cdn_url(s.as_str()?, false)) {
            if !result.contains(&url) {
                result.push(url);
            }
            if result.len() == 3 {
                return result;
            }
        }
    }
    result
}

// Use one authorized representation for every fragment. A different CDN
// or codec may carry its own index and incompatible byte offsets.
pub(super) fn indexed_video(data: &Value, kind: FrameKind) -> Result<(&Value, Url)> {
    if restricted(data) || restricted(&data["dash"]) {
        return Err(DENIED.into());
    }
    let profile = match kind {
        FrameKind::Preview => Profile::Frames,
        FrameKind::Recognition => Profile::Export,
    };
    choices(data, profile)
        .into_iter()
        .filter(|(track, combined)| {
            !combined && (track["SegmentBase"].is_object() || track["segment_base"].is_object())
        })
        .find_map(|(track, _)| Some((track, urls(track).into_iter().next()?)))
        .ok_or_else(|| "当前视频轨没有可用的分段索引。".into())
}

pub(super) fn failure(error: &DownloadError) -> String {
    match error {
        DownloadError::Http(412 | 429 | 509) => LIMITED.into(),
        DownloadError::Http(401 | 403) => DENIED.into(),
        DownloadError::Http(code) => format!("媒体服务器返回 HTTP {code}。"),
        DownloadError::Storage => DISK.into(),
        DownloadError::Transport(Error::Exit(Some(28))) => "媒体传输超时。".into(),
        DownloadError::Transport(Error::Exit(Some(18))) => "媒体连接提前中断。".into(),
        DownloadError::Transport(Error::Exit(Some(code))) => {
            format!("媒体传输失败（curl {code}）。")
        }
        DownloadError::Transport(Error::TooLarge) => "媒体超出大小限制。".into(),
        DownloadError::Transport(_) => "媒体连接失败或响应不完整。".into(),
    }
}

fn profile_for(kind: &str) -> Option<Profile> {
    match kind {
        "audio" => Some(Profile::Audio),
        "video" => Some(Profile::Frames),
        _ => None,
    }
}

#[cfg(test)]
pub(super) fn stream(data: &Value, kind: &str) -> Option<Url> {
    choices(data, profile_for(kind)?)
        .into_iter()
        .find_map(|(track, _)| urls(track).into_iter().next())
}

// A CDN error page or playlist can also arrive with status 200.
fn valid_media(file: &mut File, expected: Option<u64>) -> Result<bool> {
    let len = file.metadata().map_err(|_| DISK)?.len();
    if len < 12 || expected.is_some_and(|size| size != len) {
        return Ok(false);
    }
    let mut head = [0; 12];
    file.rewind()
        .and_then(|_| file.read_exact(&mut head))
        .map_err(|_| DISK)?;
    Ok(matches!(&head[4..8], b"ftyp" | b"styp" | b"moov" | b"moof")
        || head.starts_with(b"FLV")
        || head.starts_with(b"\x1a\x45\xdf\xa3"))
}

fn save_with(
    data: &Value,
    profile: Profile,
    dir: &Path,
    mut fetch: impl FnMut(&Url, usize, &mut File) -> std::result::Result<(), DownloadError>,
) -> Result<PathBuf> {
    if restricted(data) || restricted(&data["dash"]) {
        return Err(DENIED.into());
    }
    // Each media task owns a fresh temporary directory and one playback response.
    let combined = dir.join(COMBINED);
    if profile == Profile::Audio && combined.is_file() {
        return Ok(combined);
    }
    let mut attempted = HashSet::new();
    let mut too_large = None;
    let mut last_error = String::new();
    'tracks: for (track, muxed) in choices(data, profile) {
        let (name, limit) = match (muxed, profile) {
            (true, Profile::Export) => (COMBINED, EXPORT_LIMIT),
            (true, _) => (COMBINED, VIDEO_LIMIT),
            (_, Profile::Audio) => ("audio.m4s", AUDIO_LIMIT),
            (_, Profile::Frames) => ("video.m4s", VIDEO_LIMIT),
            (_, Profile::Export) => ("export.m4s", EXPORT_LIMIT),
        };
        let size = number(&track["size"]).filter(|n| *n > 0);
        if size.is_some_and(|bytes| bytes > limit as u64) {
            too_large = Some(limit);
            continue;
        }
        for url in urls(track) {
            if attempted.len() == MAX_REQUESTS {
                break 'tracks;
            }
            if !attempted.insert(url.clone()) {
                continue;
            }
            // A fallback may use a different encoding or byte layout. Never
            // append its bytes to a partial download from another CDN.
            let mut file = NamedTempFile::new_in(dir).map_err(|_| DISK)?;
            match fetch(&url, limit, file.as_file_mut()) {
                Ok(()) => {
                    if !valid_media(file.as_file_mut(), size)? {
                        last_error = "媒体格式或文件长度与预期不符。".into();
                        continue;
                    }
                    let path = dir.join(name);
                    file.persist_noclobber(&path).map_err(|_| DISK)?;
                    return Ok(path);
                }
                Err(DownloadError::Http(412 | 429 | 509)) => return Err(LIMITED.into()),
                Err(e @ DownloadError::Http(404 | 408 | 410)) => last_error = failure(&e),
                Err(DownloadError::Http(400..=499)) => return Err(DENIED.into()),
                Err(DownloadError::Storage) => return Err(DISK.into()),
                Err(DownloadError::Transport(Error::TooLarge | Error::Exit(Some(63)))) => {
                    too_large = Some(limit);
                    continue 'tracks;
                }
                Err(DownloadError::Transport(Error::SystemDirectory | Error::Start)) => {
                    return Err("无法启动系统 curl，请检查安装。".into());
                }
                Err(e) => last_error = failure(&e),
            }
        }
    }
    if let Some(limit) = too_large {
        return Err(format!(
            "媒体轨道超过 {} MiB，请选择本地视频。",
            limit / MIB
        ));
    }
    if attempted.is_empty() {
        return Err(MISSING.into());
    }
    Err(format!(
        "未取得完整媒体。{last_error}请稍后重试或选择本地视频。"
    ))
}

fn save(data: &Value, profile: Profile, dir: &Path) -> Result<PathBuf> {
    let started = Instant::now();
    let budget: u64 = if profile == Profile::Export {
        3600
    } else {
        900
    };
    let mut previous = None::<Instant>;
    save_with(data, profile, dir, |url, limit, file| {
        if let Some(last) = previous {
            std::thread::sleep(Duration::from_millis(700).saturating_sub(last.elapsed()));
        }
        let remaining = budget.saturating_sub(started.elapsed().as_secs());
        if remaining == 0 {
            return Err(Error::Exit(Some(28)).into());
        }
        previous = Some(Instant::now());
        transport::download_to(
            &format!("url = {}\n", transport::quote(url.as_str())),
            &[
                "--proto",
                "=https",
                "--suppress-connect-headers",
                "--connect-timeout",
                "8",
                "--max-time",
                &remaining.to_string(),
                "--speed-limit",
                "8192",
                "--speed-time",
                "30",
                "--referer",
                "https://www.bilibili.com/",
                "--user-agent",
                "FishShow (local video reader)",
            ],
            limit,
            file,
        )
    })
}

pub(super) fn save_track(data: &Value, kind: &str, dir: &Path) -> Result<PathBuf> {
    save(data, profile_for(kind).ok_or(MISSING)?, dir)
}

pub(super) fn save_export_video(data: &Value, dir: &Path) -> Result<PathBuf> {
    save(data, Profile::Export, dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, io::Write};

    const MP4: &[u8] = b"\0\0\0\x18ftypisom\0\0\0\x01isommp42";

    #[test]
    fn fragment_selection_obeys_access_flags_and_uses_validated_urls() {
        let mut data = json!({"dash":{"video":[
            {"id":32,"baseUrl":"https://other.example/file","SegmentBase":{}},
            {"id":32,"baseUrl":"//v.bilivideo.com/preview","is_preview":true,"SegmentBase":{}},
            {"id":16,"baseUrl":"//v.bilivideo.com/valid","segment_base":{}}
        ]}});
        assert_eq!(
            indexed_video(&data, FrameKind::Preview).unwrap().1.path(),
            "/valid"
        );
        data["dash"]["isDrm"] = json!(true);
        assert_eq!(
            indexed_video(&data, FrameKind::Preview).unwrap_err(),
            DENIED
        );
        data["dash"]["isDrm"] = json!(false);
        data["is_preview"] = json!(1);
        assert_eq!(
            indexed_video(&data, FrameKind::Recognition).unwrap_err(),
            DENIED
        );
    }

    #[test]
    fn recognition_prefers_indexed_hd_without_changing_normal_screenshots() {
        let data = json!({"dash":{"video":[
            {"id":32,"baseUrl":"//v.bilivideo.com/480","segment_base":{}},
            {"id":120,"baseUrl":"//v.bilivideo.com/4k","segment_base":{}},
            {"id":116,"baseUrl":"//v.bilivideo.com/drm","is_drm":1,"segment_base":{}},
            {"id":112,"baseUrl":"//v.bilivideo.com/no-index"},
            {"id":80,"baseUrl":"//v.bilivideo.com/1080","SegmentBase":{}}
        ]}});
        assert_eq!(
            indexed_video(&data, FrameKind::Preview).unwrap().1.path(),
            "/480"
        );
        assert_eq!(
            indexed_video(&data, FrameKind::Recognition)
                .unwrap()
                .1
                .path(),
            "/1080"
        );
    }

    #[test]
    fn retries_safe_mirrors_and_falls_back_to_lower_track_without_appending() {
        let dir = tempfile::tempdir().unwrap();
        let data = json!({"dash":{"video":[
            {"id":16,"base_url":"//c.bilivideo.cn/small"},
            {"id":32,"baseUrl":"http://a.bilivideo.com/main?token=fixture",
             "backupUrl":["https://evil.example/file","//a.bilivideo.com/main?token=fixture"],
             "backup_url":["//b.bilivideo.cn/backup"]}
        ]}});
        let mut calls = Vec::new();
        let path = save_with(&data, Profile::Frames, dir.path(), |url, limit, file| {
            assert_eq!(url.scheme(), "https");
            assert_eq!(limit, VIDEO_LIMIT);
            calls.push(url.path().to_owned());
            match url.path() {
                "/main" => {
                    file.write_all(b"partial").unwrap();
                    Err(Error::Exit(Some(18)).into())
                }
                "/backup" => Err(DownloadError::Http(404)),
                _ => {
                    file.write_all(MP4).unwrap();
                    Ok(())
                }
            }
        })
        .unwrap();
        assert_eq!(calls, ["/main", "/backup", "/small"]);
        assert_eq!(fs::read(path).unwrap(), MP4);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn export_uses_highest_authorized_track_within_size_and_resolution_caps() {
        let dir = tempfile::tempdir().unwrap();
        let data = json!({"dash":{"video":[
            {"id":120,"height":2160,"baseUrl":"//a.bilivideo.com/4k"},
            {"id":116,"size":2147483649_u64,"baseUrl":"//a.bilivideo.com/large"},
            {"id":64,"baseUrl":"//a.bilivideo.com/720"},
            {"id":80,"height":1920,"width":1080,"baseUrl":"//a.bilivideo.com/1080"}
        ]}});
        let path = save_with(&data, Profile::Export, dir.path(), |url, limit, file| {
            assert_eq!(url.path(), "/1080");
            assert_eq!(limit, 2 * 1024 * MIB);
            file.write_all(MP4).unwrap();
            Ok(())
        })
        .unwrap();
        assert!(!is_combined(&path));
    }

    #[test]
    fn permissions_and_rate_limits_end_attempts_without_disclosing_urls() {
        let dir = tempfile::tempdir().unwrap();
        let data = json!({"dash":{"audio":[
            {"bandwidth":"64000","baseUrl":"//a.bilivideo.com/a?token=fixture",
             "backupUrl":["//b.bilivideo.com/b"]},
            {"bandwidth":128000,"baseUrl":"//c.bilivideo.cn/c"}
        ]}});
        for code in [401, 403, 412, 429] {
            let mut attempts = 0;
            let message = save_with(&data, Profile::Audio, dir.path(), |_, limit, _| {
                assert!(limit >= 7200 * 320000_usize / 8);
                attempts += 1;
                Err(DownloadError::Http(code))
            })
            .unwrap_err();
            assert_eq!(attempts, 1);
            assert!(blocks_more(&message));
            assert!(!message.contains("token"));
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn progressive_file_is_shared_and_incomplete_or_preview_media_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let file = json!({"url":"//a.bilivideo.com/all","size":MP4.len()});
        let multi = json!({"durl":[file,file]});
        let preview = json!({"is_preview":true,"durl":[file]});
        let data = json!({"quality":32,"durl":[file]});
        for invalid in [multi, preview] {
            assert!(save_with(&invalid, Profile::Frames, dir.path(), |_, _, _| panic!()).is_err());
        }
        assert!(save_with(&data, Profile::Frames, dir.path(), |_, _, out| {
            out.write_all(&MP4[..16]).unwrap();
            Ok(())
        })
        .is_err());
        let path = save_with(&data, Profile::Frames, dir.path(), |_, _, out| {
            out.write_all(MP4).unwrap();
            Ok(())
        })
        .unwrap();
        assert!(is_combined(&path));
        let audio = save_with(&data, Profile::Audio, dir.path(), |_, _, _| panic!()).unwrap();
        assert_eq!(path, audio);
    }
}
