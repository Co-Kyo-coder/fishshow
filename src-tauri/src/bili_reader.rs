use crate::transport::{self, Error, Output};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{hash_map::RandomState, HashSet},
    fmt::Write as _,
    hash::BuildHasher,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Url;

pub(crate) const API: &str = "https://api.bilibili.com";
pub(crate) const TAG_URL: &str = "https://api.bilibili.com/x/web-interface/view/detail/tag?bvid=";
pub(crate) const META_LIMIT: usize = 2 * 1024 * 1024;
const CAPTION_LIMIT: usize = 4 * 1024 * 1024;
const TRANSCRIPT_LIMIT: usize = 2 * 1024 * 1024;
const MAX_TRACK_REQUESTS: usize = 16;
static LAST_REQUEST: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BiliSubtitle {
    title: String,
    tags: Vec<String>,
    source_url: String,
    transcript: String,
    missing: bool,
}

pub(crate) fn valid_bv(id: &str) -> bool {
    id.len() == 12 && id.starts_with("BV") && id.bytes().all(|c| c.is_ascii_alphanumeric())
}

pub(crate) fn locator(input: &str) -> Result<(String, u32), String> {
    let input = input.trim();
    if valid_bv(input) {
        return Ok((input.to_owned(), 1));
    }
    let invalid = || "请输入 BV 号或 B 站视频详情页完整链接，可保留分 P 参数。".to_string();
    if input.len() > 4096 || input.chars().any(char::is_control) {
        return Err(invalid());
    }
    let url = Url::parse(input).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "https" | "http")
        || !matches!(
            url.host_str(),
            Some("bilibili.com" | "www.bilibili.com" | "m.bilibili.com")
        )
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err(invalid());
    }
    let bv = url
        .path()
        .trim_end_matches('/')
        .strip_prefix("/video/")
        .filter(|id| valid_bv(id))
        .ok_or_else(invalid)?;
    Ok((bv.to_owned(), part_number(&url)?))
}

pub(crate) fn part_number(url: &Url) -> Result<u32, String> {
    let mut parts = url.query_pairs().filter(|(key, _)| key == "p");
    let page = match parts.next() {
        None => 1,
        Some((_, value)) => value
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or("分 P 编号必须是正整数。")?,
    };
    if parts.next().is_some() {
        return Err("链接包含多个分 P 编号。".into());
    }
    Ok(page)
}

fn session_token(value: Option<&str>) -> Result<Option<&str>, String> {
    let Some(token) = value.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if token.len() > 4096
        || token.starts_with("SESSDATA=")
        || !token
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b',' | b';' | b'\\'))
    {
        return Err("请只填写 SESSDATA 的值。".into());
    }
    Ok(Some(token))
}

fn subtitle_url(raw: &str) -> Option<Url> {
    if raw.len() > 8192 || raw.chars().any(char::is_control) {
        return None;
    }
    let raw = if raw.starts_with("//") {
        format!("https:{raw}")
    } else {
        raw.to_owned()
    };
    let mut url = Url::parse(&raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let host = url.host_str()?;
    if !(host.ends_with(".hdslb.com")
        || host.ends_with(".bilivideo.com")
        || host == "subtitle.bilibili.com")
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    url.set_fragment(None);
    Some(url)
}

pub(crate) fn check_api(reply: &Value) -> Result<&Value, String> {
    match reply["code"].as_i64() {
        Some(0) => reply
            .get("data")
            .filter(|data| data.is_object())
            .ok_or_else(|| "B 站返回的视频资料格式异常。".into()),
        Some(-101) => Err("请在 B 站收件箱重新扫码登录，或更新 SESSDATA。".into()),
        Some(-400) => Err("B 站未接受请求参数，请核对输入后再试。".into()),
        Some(-404 | 62002) => Err("视频不存在、已删除，或当前账号无法查看。".into()),
        Some(-403 | -10403) => Err("当前账号没有读取该内容的权限。".into()),
        Some(-352 | -412 | -509) => Err("B 站暂时限制了这次请求，请稍后再试。".into()),
        Some(code) => Err(format!("B 站返回错误 {code}，请稍后再试。")),
        None => Err("无法识别 B 站接口响应。".into()),
    }
}

const MISMATCH: &str = "B 站返回的视频或分 P 与所选链接不一致，已停止读取。";

fn number(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

// Use one resolution of the requested part for both captions and fallback audio.
// The top-level CID is the first part, not necessarily the one requested.
pub(crate) struct VideoPart {
    bv: String,
    aid: Option<u64>,
    cid: u64,
    page: u32,
    part_name: Option<String>,
    duration: Option<u64>,
}

impl VideoPart {
    pub(crate) fn resolve(video: &Value, bv: &str, page: u32) -> Result<Self, String> {
        if video["bvid"].as_str() != Some(bv) {
            return Err(MISMATCH.into());
        }
        let pages = video["pages"].as_array().ok_or("视频缺少分 P 资料。")?;
        let mut matching = pages
            .iter()
            .filter(|p| number(&p["page"]) == Some(u64::from(page)));
        let part = matching
            .next()
            .ok_or_else(|| format!("视频没有第 {page} 分 P。"))?;
        let cid = number(&part["cid"])
            .filter(|n| *n > 0)
            .ok_or("该分 P 缺少视频编号。")?;
        if matching.next().is_some()
            || (pages.len() == 1 && video.get("cid").is_some_and(|v| number(v) != Some(cid)))
        {
            return Err(MISMATCH.into());
        }
        let selected = Self {
            bv: bv.to_owned(),
            aid: number(&video["aid"]).filter(|n| *n > 0),
            cid,
            page,
            part_name: (pages.len() > 1)
                .then(|| part["part"].as_str().unwrap_or_default().trim().to_owned()),
            duration: number(&part["duration"])
                .or_else(|| {
                    if pages.len() == 1 {
                        number(&video["duration"])
                    } else {
                        None
                    }
                })
                .filter(|n| *n > 0),
        };
        selected.check(part)?;
        Ok(selected)
    }

    pub(crate) fn query(&self) -> String {
        format!("bvid={}&cid={}", self.bv, self.cid)
    }

    pub(crate) fn cid(&self) -> u64 {
        self.cid
    }

    // Some response types omit these fields. Reject any explicit contradiction,
    // including numeric IDs encoded as decimal strings.
    pub(crate) fn check(&self, data: &Value) -> Result<(), String> {
        let conflict =
            |key: &str, expected: u64| data.get(key).is_some_and(|v| number(v) != Some(expected));
        if data
            .get("bvid")
            .is_some_and(|v| v.as_str() != Some(&self.bv))
            || conflict("cid", self.cid)
            || conflict("page_no", u64::from(self.page))
            || self.aid.is_some_and(|id| conflict("aid", id))
        {
            return Err(MISMATCH.into());
        }
        Ok(())
    }

    fn check_caption_url(&self, url: &Url) -> Result<(), String> {
        // Known AI originals use <aid><cid><32 hex digits>. Compare the full
        // prefix, never a substring. Translations and CC tracks can be opaque.
        let (Some(aid), Some(name)) = (self.aid, url.path().strip_prefix("/bfs/ai_subtitle/prod/"))
        else {
            return Ok(());
        };
        if name.len() > 32 && name.is_ascii() {
            let (ids, digest) = name.split_at(name.len() - 32);
            if ids.bytes().all(|b| b.is_ascii_digit())
                && digest.bytes().all(|b| b.is_ascii_hexdigit())
                && ids != format!("{aid}{}", self.cid)
            {
                return Err("AI 字幕地址指向其他视频或分 P，已停止读取。".into());
            }
        }
        Ok(())
    }
}

fn subtitle_tracks(list: &Value, selected: &VideoPart) -> Result<Vec<(u8, Url)>, String> {
    let tracks = list.as_array().ok_or("B 站返回的字幕列表格式异常。")?;
    let mut available = Vec::new();
    for track in tracks {
        let raw = track["subtitle_url"].as_str().ok_or("字幕轨道缺少地址。")?;
        // The player can list a language without exposing a URL to this account.
        if raw.trim().is_empty() {
            continue;
        }
        let url = subtitle_url(raw).ok_or("该字幕使用了尚不支持的地址，请导入本地字幕。")?;
        selected.check(track)?;
        selected.check_caption_url(&url)?;
        let language = track["lan"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let chinese = language.trim_start_matches("ai-").starts_with("zh");
        let generated = language.starts_with("ai-") || track["ai_type"].as_u64().unwrap_or(0) != 0;
        let priority = match (chinese, generated) {
            (true, false) => 0,
            (true, true) => 1,
            (false, false) => 2,
            (false, true) => 3,
        };
        available.push((priority, url));
    }
    Ok(available)
}

fn read_tracks(
    mut tracks: Vec<(u8, Url)>,
    selected: &VideoPart,
    attempted: &mut HashSet<Url>,
    get: &mut impl FnMut(&str, Option<&str>, usize) -> Result<Value, String>,
) -> Result<String, String> {
    tracks.sort_by_key(|(priority, _)| *priority);
    for (_, url) in tracks {
        if !attempted.insert(url.clone()) {
            continue;
        }
        if attempted.len() > MAX_TRACK_REQUESTS {
            return Err("字幕轨道过多，未能检查全部字幕。".into());
        }
        // Only a valid, empty caption document allows moving to the next track.
        let document = get(url.as_str(), None, CAPTION_LIMIT)?;
        selected.check(&document)?;
        let transcript = make_transcript(&document, selected.duration)?;
        if !transcript.is_empty() {
            return Ok(transcript);
        }
    }
    Ok(String::new())
}

fn srt_time(seconds: f64) -> String {
    let ms = (seconds * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

fn make_transcript(document: &Value, duration: Option<u64>) -> Result<String, String> {
    if document
        .get("code")
        .is_some_and(|code| code.as_i64() != Some(0))
    {
        check_api(document)?;
    }
    let body = document["body"]
        .as_array()
        .ok_or("字幕格式异常，可以改用本地字幕。")?;
    let mut cues = Vec::new();
    for entry in body {
        let content = entry["content"].as_str().ok_or("字幕行缺少正文。")?;
        if content.trim().is_empty() {
            continue;
        }
        let start = entry["from"].as_f64().ok_or("字幕行缺少开始时间。")?;
        let end = entry["to"].as_f64().ok_or("字幕行缺少结束时间。")?;
        if !(0.0..=3_600_000.0).contains(&end) || !(0.0..=end).contains(&start) {
            return Err("字幕时间码无效，请导入本地字幕。".into());
        }
        // Allow for rounded durations and a short final cue beyond the clip.
        if duration.is_some_and(|seconds| end > seconds as f64 + 10.0) {
            return Err("字幕时间明显超出所选分 P 的时长，已停止读取。".into());
        }
        cues.push((start, end, content));
    }
    cues.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut result = String::new();
    for (index, (start, end, text)) in cues.into_iter().enumerate() {
        // Keep indentation and line breaks in prompts and code exactly as supplied.
        writeln!(
            result,
            "{}\n{} --> {}\n{}\n",
            index + 1,
            srt_time(start),
            srt_time(end),
            text
        )
        .unwrap();
        if result.len() > TRANSCRIPT_LIMIT {
            return Err("字幕超过 2 MB，请分段导入本地字幕。".into());
        }
    }
    Ok(result)
}

// Only Bilibili API requests may receive the session. Caption URLs never receive it.
fn collect_subtitles(
    input: &str,
    authorized: bool,
    sessdata: Option<&str>,
    mut get: impl FnMut(&str, Option<&str>, usize) -> Result<Value, String>,
    player_url: impl FnOnce(&str, Option<u64>, u64, Option<&str>) -> Result<String, String>,
) -> Result<BiliSubtitle, String> {
    if !authorized {
        return Err("请先确认有权读取此视频字幕。".into());
    }
    let (bv, page) = locator(input)?;
    let cookie = session_token(sessdata)?;
    let metadata = get(
        &format!("{API}/x/web-interface/view?bvid={bv}"),
        cookie,
        META_LIMIT,
    )?;
    let video = check_api(&metadata)?;
    let selected = VideoPart::resolve(video, &bv, page)?;
    let title = video["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("视频缺少标题。")?;
    let title = if let Some(part_name) = &selected.part_name {
        format!("{title} · P{page} {part_name}")
            .trim_end()
            .to_owned()
    } else {
        title.to_owned()
    };
    // Only single-part metadata identifies the right CID. Try published Chinese
    // manual captions immediately, then rank the rest together with player tracks.
    let published = match video.pointer("/subtitle/list") {
        Some(list) if selected.part_name.is_none() && !list.is_null() => {
            subtitle_tracks(list, &selected)?
        }
        _ => Vec::new(),
    };
    let (manual, mut remaining): (Vec<_>, Vec<_>) = published
        .into_iter()
        .partition(|(priority, _)| *priority == 0);
    let mut attempted = HashSet::new();
    let mut transcript = read_tracks(manual, &selected, &mut attempted, &mut get)?;
    if transcript.is_empty() {
        let reply = get(
            &player_url(&bv, selected.aid, selected.cid, cookie)?,
            cookie,
            META_LIMIT,
        )?;
        let player = check_api(&reply)?;
        selected.check(player)?;
        if cookie.is_some()
            && player
                .get("login_mid")
                .is_some_and(|id| !matches!(id.as_u64(), Some(1..)))
        {
            return Err("B 站登录已失效，请重新扫码登录或更新 SESSDATA。".into());
        }
        remaining.extend(subtitle_tracks(
            &player["subtitle"]["subtitles"],
            &selected,
        )?);
        transcript = read_tracks(remaining, &selected, &mut attempted, &mut get)?;
        if transcript.is_empty() && player["need_login_subtitle"] == true {
            return Err("B 站要求登录才能读取字幕，请重新扫码登录。".into());
        }
    }
    let mut source_url = format!("https://www.bilibili.com/video/{bv}");
    if page > 1 {
        write!(source_url, "?p={page}").unwrap();
    }
    Ok(BiliSubtitle {
        title,
        tags: crate::bili_discovery::video_tags(&bv, |url| get(url, cookie, META_LIMIT))
            .unwrap_or_default(),
        source_url,
        missing: transcript.is_empty(),
        transcript,
    })
}

// Keep one response per endpoint so context and subtitles share metadata
// and tags for the exact video and session without retaining the token.
struct Metadata {
    bvid: String,
    session: Option<u64>,
    saved: Instant,
    response: Value,
}

pub(crate) fn session_id(cookie: Option<&str>) -> Result<Option<u64>, String> {
    static SESSION_HASH: LazyLock<RandomState> = LazyLock::new(RandomState::new);
    Ok(session_token(cookie)?.map(|token| SESSION_HASH.hash_one(token)))
}

fn cached_video(
    cache: &mut Option<Metadata>,
    bvid: &str,
    cookie: Option<&str>,
    fetch: impl FnOnce() -> Result<Value, String>,
) -> Result<Value, String> {
    cached_metadata(cache, bvid, cookie, fetch, |response| {
        check_api(response).is_ok_and(|data| data["bvid"] == bvid && data["pages"].is_array())
    })
}

fn cached_metadata(
    cache: &mut Option<Metadata>,
    bvid: &str,
    cookie: Option<&str>,
    fetch: impl FnOnce() -> Result<Value, String>,
    cacheable: impl FnOnce(&Value) -> bool,
) -> Result<Value, String> {
    let session = session_id(cookie)?;
    if let Some(entry) = cache {
        if entry.bvid == bvid
            && entry.session == session
            && entry.saved.elapsed() < Duration::from_secs(60)
        {
            return Ok(entry.response.clone());
        }
    }
    *cache = None;
    let response = fetch()?;
    if cacheable(&response) {
        *cache = Some(Metadata {
            bvid: bvid.into(),
            session,
            saved: Instant::now(),
            response: response.clone(),
        });
    }
    Ok(response)
}

pub(crate) fn get_json(url: &str, cookie: Option<&str>, limit: usize) -> Result<Value, String> {
    static LAST_VIDEO: Mutex<Option<Metadata>> = Mutex::new(None);
    static LAST_TAGS: Mutex<Option<Metadata>> = Mutex::new(None);
    let fetch = || get_json_with_device(url, cookie, None, limit);
    if let Some(bvid) = url
        .strip_prefix("https://api.bilibili.com/x/web-interface/view?bvid=")
        .filter(|v| limit == META_LIMIT && valid_bv(v))
    {
        let mut cache = LAST_VIDEO.lock().map_err(|_| "视频资料缓存不可用。")?;
        return cached_video(&mut cache, bvid, cookie, fetch);
    }
    if let Some(bvid) = url
        .strip_prefix(TAG_URL)
        .filter(|v| limit == META_LIMIT && valid_bv(v))
    {
        let mut cache = LAST_TAGS.lock().map_err(|_| "视频标签缓存不可用。")?;
        return cached_metadata(&mut cache, bvid, cookie, fetch, |response| {
            response["code"] == 0 && response["data"].is_array()
        });
    }
    fetch()
}

pub(crate) fn get_json_with_device(
    url: &str,
    cookie: Option<&str>,
    device: Option<(&str, &str)>,
    limit: usize,
) -> Result<Value, String> {
    let mut config = format!("url = {}\n", transport::quote(url));
    if cookie.is_some() || device.is_some() {
        if !url.starts_with("https://api.bilibili.com/") {
            return Err("仅允许向 B 站接口发送登录信息。".into());
        }
        let mut cookies = Vec::new();
        if let Some(token) = session_token(cookie)? {
            cookies.push(format!("SESSDATA={token}"));
        }
        if let Some((b3, b4)) = device {
            if [b3, b4].iter().any(|v| {
                v.is_empty()
                    || v.len() > 512
                    || !v
                        .bytes()
                        .all(|c| c.is_ascii_graphic() && !b"\";,\\".contains(&c))
            }) {
                return Err("B 站返回的设备标识无效。".into());
            }
            cookies.push(format!("buvid3={b3}; buvid4={b4}"));
        }
        let header = format!("Cookie: {}", cookies.join("; "));
        writeln!(config, "header = {}", transport::quote(&header)).unwrap();
    }
    {
        let mut last = LAST_REQUEST
            .lock()
            .map_err(|_| "视频读取服务暂时不可用。")?;
        if let Some(previous) = *last {
            std::thread::sleep(Duration::from_millis(1500).saturating_sub(previous.elapsed()));
        }
        *last = Some(Instant::now());
    }
    let payload = transport::request(
        &config,
        &[
            "--proto",
            "=https",
            "--connect-timeout",
            "4",
            "--max-time",
            "12",
            "--user-agent",
            "FishShow (local video reader)",
            "--referer",
            "https://www.bilibili.com/",
            "--header",
            "Accept: application/json",
        ],
        Output::BodyAndStatus,
        limit,
    )
    .map_err(|error| match error {
        Error::SystemDirectory => "找不到 Windows 安装目录。",
        Error::Start => "无法启动系统 curl，请检查安装。",
        Error::Write | Error::Read | Error::TooLarge => "B 站响应超出限制或连接中断。",
        Error::Wait => "未能读取 B 站请求状态。",
        Error::Exit(_) => "连接 B 站超时、网络不可用或响应过大，请检查网络。",
    })?;
    let split = payload
        .iter()
        .rposition(|b| *b == b'\n')
        .ok_or("B 站响应不完整。")?;
    match &payload[split + 1..] {
        b"200" => {
            serde_json::from_slice(&payload[..split]).map_err(|_| "B 站未返回可读的数据。".into())
        }
        b"401" | b"403" => Err("B 站未允许本次访问，请核对登录状态。".into()),
        b"404" => Err("B 站资源地址已失效。".into()),
        b"412" | b"429" => Err("B 站暂时限制了本次请求，请稍后再试。".into()),
        _ => Err("B 站未能完成本次读取，请稍后再试。".into()),
    }
}

fn resolve_session(
    sessdata: Option<&str>,
    expected_user_id: Option<&str>,
    account: impl FnOnce() -> Result<Option<(String, String)>, String>,
) -> Result<Option<String>, String> {
    // An explicit guest must remain anonymous even if another window signs in.
    if expected_user_id == Some("") {
        return Ok(None);
    }
    if expected_user_id.is_none() {
        if let Some(token) = session_token(sessdata)? {
            return Ok(Some(token.to_owned()));
        }
    }
    let Some((uid, token)) = account()? else {
        return if expected_user_id.is_some() {
            Err("账号已退出，已停止读取。".into())
        } else {
            Ok(None)
        };
    };
    if expected_user_id.is_some_and(|expected| uid != expected) {
        return Err("账号已切换，已停止读取。".into());
    }
    session_token(Some(&token))?.ok_or("B 站登录信息无效，请重新扫码。")?;
    Ok(Some(token))
}

pub(crate) fn reader_session(
    app: &tauri::AppHandle,
    sessdata: Option<&str>,
    expected_user_id: Option<&str>,
) -> Result<Option<String>, String> {
    resolve_session(sessdata, expected_user_id, || {
        crate::bili_account::account_session(app)
    })
}

#[tauri::command]
pub(crate) async fn read_bili_subtitles(
    app: tauri::AppHandle,
    url: String,
    rights_confirmed: bool,
    sessdata: Option<String>,
    expected_user_id: Option<String>,
) -> Result<BiliSubtitle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !rights_confirmed {
            return Err("请先确认有权读取此视频字幕。".into());
        }
        let session = reader_session(&app, sessdata.as_deref(), expected_user_id.as_deref())?;
        collect_subtitles(
            &url,
            rights_confirmed,
            session.as_deref(),
            get_json,
            crate::bili_discovery::player_url,
        )
    })
    .await
    .map_err(|_| "视频读取任务未完成。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn collect(
        input: &str,
        authorized: bool,
        sessdata: Option<&str>,
        get: impl FnMut(&str, Option<&str>, usize) -> Result<Value, String>,
    ) -> Result<BiliSubtitle, String> {
        collect_subtitles(input, authorized, sessdata, get, |bv, _, cid, cookie| {
            assert_eq!(cookie, sessdata);
            Ok(format!("{API}/x/player/wbi/v2?bvid={bv}&cid={cid}"))
        })
    }

    #[test]
    fn metadata_cache_is_scoped_to_video_and_session_and_never_keeps_errors() {
        let mut cache = None;
        let bv = "BV1xx411c7mD";
        let video = json!({"code":0,"data":{"bvid":bv,"pages":[{"page":1}]}});
        for session in [Some("one"), Some("two"), None] {
            let mut fetched = false;
            cached_video(&mut cache, bv, session, || {
                fetched = true;
                Ok(video.clone())
            })
            .unwrap();
            assert!(fetched);
            assert_eq!(
                cached_video(&mut cache, bv, session, || panic!()).unwrap(),
                video
            );
        }
        cache.as_mut().unwrap().saved -= Duration::from_secs(61);
        let restricted = json!({"code":-352});
        assert_eq!(
            cached_video(&mut cache, bv, None, || Ok(restricted.clone())).unwrap(),
            restricted
        );
        assert!(cache.is_none());
        cached_video(&mut cache, bv, None, || Ok(video)).unwrap();
        assert!(cached_video(&mut cache, "BV1xx411c7mE", None, || Err("offline".into())).is_err());
        assert!(cache.is_none());
    }

    #[test]
    fn preserves_prompt_whitespace_and_rejects_unsafe_cookie_targets() {
        let text = "  你是编辑。\n    保留  两个空格\n\t第三行\n";
        let body = json!({"body":[{"from":1,"to":2,"content":text}]});
        assert!(make_transcript(&body, None).unwrap().contains(text));
        assert!(get_json("https://api.bilibili.com.bad.example/", Some("token"), 1).is_err());
        assert!(get_json_with_device(
            "https://api.bilibili.com/",
            None,
            Some(("ok", "b;invalid")),
            1
        )
        .is_err());
    }

    #[test]
    fn reuses_published_track_for_single_part() {
        let bv = "BV1xx411c7mD";
        let mut calls = 0;
        let result = collect(bv, true, None, |url, cookie, _| {
            calls += 1;
            assert_eq!(cookie, None);
            if calls == 1 {
                Ok(
                    json!({"code":0,"data":{"bvid":bv,"title":"示例","pages":[{"page":1,"cid":123}],
                    "subtitle":{"list":[{"lan":"zh-CN","subtitle_url":"//i1.hdslb.com/sub"}]}}}),
                )
            } else if url.starts_with(TAG_URL) {
                Err("标签暂不可用".to_owned())
            } else {
                assert_eq!(url, "https://i1.hdslb.com/sub");
                Ok(json!({"body":[{"from":1,"to":2,"content":"字幕"}]}))
            }
        })
        .unwrap();
        assert_eq!(calls, 3);
        assert_eq!(result.title, "示例");
        assert!(result.tags.is_empty());
        assert!(!result.missing);
    }

    #[test]
    fn reads_selected_part_and_sends_session_only_to_api() {
        let bv = "BV1xx411c7mD";
        let mut calls = Vec::new();
        let source = format!("https://m.bilibili.com/video/{bv}/?p=2&share_source=other");
        let result = collect(&source, true, Some("a%2Cb"), |url, cookie, _| {
            calls.push((url.to_owned(), cookie.map(str::to_owned)));
            Ok(match calls.len() {
                1 => json!({"code":0,"data":{"bvid":bv,"title":"瓦片","pages":[
                    {"page":1,"cid":101},{"page":2,"cid":102,"part":"边缘匹配"}]}}),
                2 => json!({"code":0,"data":{"subtitle":{"subtitles":[
                    {"lan":"ai-zh","subtitle_url":"https://i0.hdslb.com/auto"},
                    {"lan":"zh-CN","subtitle_url":"http://i0.hdslb.com/manual"}]}}}),
                3 => json!({"body":[{"from":3.0,"to":3.944,"content":"第二句"},
                    {"from":2.0,"to":2.56,"content":"第一句"}]}),
                4 => json!({"code":0,"data":[{"tag_name":"教程"}]}),
                _ => panic!("unexpected extra request"),
            })
        })
        .unwrap();
        assert_eq!(
            calls[1].0,
            format!("{API}/x/player/wbi/v2?bvid={bv}&cid=102")
        );
        assert_eq!(calls[2], ("https://i0.hdslb.com/manual".into(), None));
        assert_eq!(calls[3], (format!("{TAG_URL}{bv}"), Some("a%2Cb".into())));
        assert_eq!(result.tags, ["教程"]);
        assert_eq!(calls[0].1.as_deref(), Some("a%2Cb"));
        assert_eq!(
            result.source_url,
            format!("https://www.bilibili.com/video/{bv}?p=2")
        );
        assert_eq!(result.title, "瓦片 · P2 边缘匹配");
        assert!(result
            .transcript
            .starts_with("1\n00:00:02,000 --> 00:00:02,560\n第一句\n\n2\n"));
    }

    #[test]
    fn conflicting_part_evidence_never_yields_text_or_signals_missing() {
        let source = "https://www.bilibili.com/video/BV1xx411c7mD?p=2";
        let meta = json!({"code":0,"data":{"bvid":"BV1xx411c7mD","aid":102,"cid":100,"title":"课程",
            "pages":[{"page":1,"cid":100,"duration":500},{"page":2,"cid":123,"duration":80}]}});
        let read = |player: Value, caption: Option<Value>| {
            collect(source, true, None, |url, _, _| {
                if url.contains("/x/web-interface/view?") {
                    return Ok(meta.clone());
                }
                if url.contains("/x/player/wbi/v2?") {
                    assert!(url.ends_with("&cid=123"));
                    return Ok(json!({"code":0,"data":player}));
                }
                if url.starts_with(TAG_URL) {
                    return Ok(json!({"code":0,"data":[]}));
                }
                Ok(caption
                    .clone()
                    .expect("a mismatched track must not be downloaded"))
            })
        };
        for conflict in [
            json!({"bvid":"BV1xx411c7mE"}),
            json!({"aid":103}),
            json!({"cid":"100"}),
            json!({"page_no":1}),
        ] {
            let mut player = conflict.clone();
            player["subtitle"] = json!({"subtitles":[]});
            assert!(read(player, None).err().unwrap().contains("不一致"));
            let mut track = conflict;
            track["subtitle_url"] = json!("//i1.hdslb.com/wrong");
            assert!(read(json!({"subtitle":{"subtitles":[track]}}), None)
                .err()
                .unwrap()
                .contains("不一致"));
        }
        let digest = "9f07e27d444c4d90a71b3e920c5ca313";
        let tracks = |prefix: &str| {
            json!({
                "bvid":"BV1xx411c7mD","aid":"102","cid":123,"page_no":2,
                "subtitle":{"subtitles":[{"lan":"ai-zh","subtitle_url":
                    format!("//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/{prefix}{digest}?auth_key=123")}]}
            })
        };
        for prefix in ["102100", "1021239", "202123"] {
            assert!(read(tracks(prefix), None)
                .err()
                .unwrap()
                .contains("其他视频"));
        }
        let mut text = json!({"body":[{"from":1,"to":82,"content":"第二节"}]});
        for prefix in ["102123", ""] {
            assert!(read(tracks(prefix), Some(text.clone()))
                .unwrap()
                .transcript
                .contains("第二节"));
        }
        text["cid"] = json!(100);
        assert!(read(tracks("102123"), Some(text.clone()))
            .err()
            .unwrap()
            .contains("不一致"));
        text["cid"] = json!(123);
        text["body"][0]["to"] = json!(480);
        assert!(read(tracks("102123"), Some(text))
            .err()
            .unwrap()
            .contains("时长"));
    }

    #[test]
    fn rejects_ambiguous_parts_and_conflicting_single_part_captions() {
        let bv = "BV1xx411c7mD";
        for data in [
            json!({"bvid":bv, "title":"课程","pages":[{"page":1,"cid":1},{"page":1,"cid":2}]}),
            json!({"bvid":bv, "title":"课程","pages":[{"page":1,"cid":1}],"cid":2}),
            json!({"bvid":bv, "title":"课程","pages":[{"page":1,"cid":1}],"subtitle":{"list":[
                {"lan":"zh-CN","cid":2,"subtitle_url":"//i0.hdslb.com/wrong"}]}}),
        ] {
            let result = collect(bv, true, None, |url, _, _| {
                assert!(url.contains("/x/web-interface/view?"));
                Ok(json!({"code":0,"data":data}))
            });
            assert!(result.err().unwrap().contains("不一致"));
        }
    }

    #[test]
    fn session_respects_guest_and_explicit_account_scopes() {
        let current = || Ok(Some(("12".to_owned(), "saved".to_owned())));
        assert_eq!(
            resolve_session(Some("manual"), Some(""), || panic!()).unwrap(),
            None
        );
        assert_eq!(
            resolve_session(Some("manual"), Some("12"), current)
                .unwrap()
                .as_deref(),
            Some("saved")
        );
        assert!(resolve_session(Some("manual"), Some("13"), current).is_err());
        assert!(resolve_session(None, Some("12"), || Ok(None)).is_err());
        assert_eq!(
            resolve_session(Some(" manual "), None, || panic!())
                .unwrap()
                .as_deref(),
            Some("manual")
        );
        assert_eq!(
            resolve_session(Some(" "), None, current)
                .unwrap()
                .as_deref(),
            Some("saved")
        );
        let error = resolve_session(Some("secret;invalid"), None, || panic!()).unwrap_err();
        assert!(!error.contains("secret"));
    }

    #[test]
    fn empty_tracks_or_bodies_preserve_the_selected_part_for_transcription() {
        let source = "https://www.bilibili.com/video/BV1xx411c7mD?p=2";
        for tracks in [
            json!([]),
            json!([{"lan":"zh-CN","subtitle_url":""}]),
            json!([{"subtitle_url":"//i1.hdslb.com/empty"},{"subtitle_url":"//i1.hdslb.com/blank"}]),
        ] {
            let result = collect(source, true, Some("valid"), |url, cookie, _| {
                if url.contains("/x/web-interface/view?") {
                    return Ok(json!({"code":0,"data":{"bvid":"BV1xx411c7mD","title":"课程",
                        "pages":[{"page":1,"cid":1},{"page":2,"cid":2,"part":"下篇"}],
                        "subtitle":{"list":[{"lan":"zh-CN","subtitle_url":"//i1.hdslb.com/first"}]}}}));
                }
                if url.contains("/x/player/wbi/v2?") {
                    assert!(url.ends_with("&cid=2"));
                    return Ok(json!({"code":0,"data":{"cid":2,"login_mid":12,"subtitle":{"subtitles":tracks}}}));
                }
                if url.starts_with(TAG_URL) {
                    return Ok(json!({"code":0,"data":[{"tag_name":"教程"}]}));
                }
                assert_eq!(cookie, None);
                match url {
                    "https://i1.hdslb.com/empty" => Ok(json!({"body":[]})),
                    "https://i1.hdslb.com/blank" => Ok(json!({"body":[{"from":1,"to":2,"content":" \t\n"}]})),
                    _ => panic!("unexpected caption request"),
                }
            }).unwrap();
            assert_eq!(
                serde_json::to_value(result).unwrap(),
                json!({
                    "title":"课程 · P2 下篇", "sourceUrl":source, "transcript":"", "missing":true, "tags":["教程"]
                })
            );
        }
    }

    #[test]
    fn empty_manual_track_falls_through_to_chinese_auto_then_other_languages() {
        let bv = "BV1xx411c7mD";
        let mut calls = Vec::new();
        let result = collect(bv, true, None, |url, _, _| {
            calls.push(url.to_owned());
            Ok(match calls.len() {
                1 => json!({"code":0,"data":{"bvid":bv,"title":"课程","pages":[{"page":1,"cid":1}],
                    "subtitle":{"list":[{"lan":"en","subtitle_url":"//i1.hdslb.com/en"},
                        {"lan":"zh-CN","subtitle_url":"//i1.hdslb.com/manual"}]}}}),
                2 | 4 => json!({"body":[]}),
                3 => json!({"code":0,"data":{"subtitle":{"subtitles":[
                    {"lan":"ai-zh","subtitle_url":"//i1.hdslb.com/auto"},
                    {"lan":"zh-CN","subtitle_url":"https://i1.hdslb.com/manual"}]}}}),
                5 => json!({"body":[{"from":1,"to":2,"content":"Hello"}]}),
                6 => json!({"code":-352}),
                _ => panic!("unexpected request"),
            })
        })
        .unwrap();
        assert_eq!(calls[1], "https://i1.hdslb.com/manual");
        assert_eq!(calls[3], "https://i1.hdslb.com/auto");
        assert_eq!(calls[4], "https://i1.hdslb.com/en");
        assert!(!result.missing);
        assert!(result.transcript.contains("Hello"));
    }

    #[test]
    fn player_and_caption_errors_never_signal_missing() {
        let bv = "BV1xx411c7mD";
        let read = |player: Value, captions: Result<Value, String>| {
            collect(bv, true, Some("valid"), |url, _, _| {
                if url.contains("/x/web-interface/view?") {
                    return Ok(
                        json!({"code":0,"data":{"bvid":bv,"title":"课程","pages":[{"page":1,"cid":1}]}}),
                    );
                }
                if url.contains("/x/player/wbi/v2?") {
                    return Ok(player.clone());
                }
                assert_eq!(url, "https://i1.hdslb.com/sub");
                captions.clone()
            })
        };
        for player in [
            json!({"code":-101}),
            json!({"code":-403}),
            json!({"code":-352}),
            json!({"code":0,"data":{"login_mid":0,"subtitle":{"subtitles":[]}}}),
            json!({"code":0,"data":{"need_login_subtitle":true,"subtitle":{"subtitles":[]}}}),
            json!({"code":0,"data":{"cid":2,"subtitle":{"subtitles":[]}}}),
            json!({"code":0,"data":{}}),
            json!({"code":0,"data":{"subtitle":{"subtitles":"invalid"}}}),
            json!({"code":0,"data":{"subtitle":{"subtitles":[{}]}}}),
            json!({"code":0,"data":{"subtitle":{"subtitles":[{"subtitle_url":"//foreign.example/sub"}]}}}),
        ] {
            assert!(read(player, Ok(json!({"body":[]}))).is_err());
        }
        let player = json!({"code":0,"data":{"subtitle":{"subtitles":[
            {"subtitle_url":"//i1.hdslb.com/sub"},{"subtitle_url":"//i1.hdslb.com/other"}]}}});
        for captions in [
            Err("offline".to_owned()),
            Ok(json!({"code":-403,"body":[]})),
            Ok(json!({})),
            Ok(json!({"body":[{}]})),
            Ok(json!({"body":[{"content":"文字","from":2,"to":1}]})),
        ] {
            assert!(read(player.clone(), captions).is_err());
        }
    }

    #[test]
    fn rejects_invalid_part_and_foreign_hosts_before_fetch() {
        let bad = [
            "https://wrong.example/video/BV1xx411c7mD",
            "https://www.bilibili.com/video/BV1xx411c7mD?p=0",
            "https://www.bilibili.com/video/BV1xx411c7mD?p=1&p=2",
        ];
        for input in bad {
            assert!(collect(input, true, None, |_, _, _| panic!()).is_err());
        }
        assert!(collect("BV1xx411c7mD", false, None, |_, _, _| panic!()).is_err());
        assert!(collect(
            "BV1xx411c7mD",
            true,
            Some("x; other=bad"),
            |_, _, _| panic!()
        )
        .is_err());
        assert!(subtitle_url("https://cdn.hdslb.com.bad.example/sub").is_none());
        assert!(subtitle_url("https://user:pw@i0.hdslb.com/sub").is_none());
        assert!(subtitle_url("//i0.hdslb.com/sub").is_some());
    }
}
