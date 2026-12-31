//! Bounded, read-only discovery. Search and context use the same paced transport
//! as subtitle reads. No cover, description link or comment link is followed.
use crate::{
    bili_account,
    bili_reader::{
        check_api, get_json, get_json_with_device, locator, valid_bv, API, META_LIMIT, TAG_URL,
    },
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Url};

type Result<T> = std::result::Result<T, String>;
const MAX_COMMENTS: usize = 10;
const SEARCH_PAGE_SIZE: usize = 20;
const MAX_SEARCH_PAGES: u32 = 10;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchVideo {
    bvid: String,
    title: String,
    tags: Vec<String>,
    author: String,
    views: u64,
    published_at: u64,
    duration: String,
    cover: String,
}

#[derive(Serialize)]
pub(crate) struct VideoContext {
    description: String,
    tags: Vec<String>,
    comments: Vec<Comment>,
    warning: String,
}

#[derive(Serialize)]
struct Comment {
    text: String,
    likes: u64,
    pinned: bool,
}

fn now() -> Result<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_secs())
        .map_err(|_| "系统时间异常，请校对时钟。".into())
}

fn number(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

// Keep only the platform-issued web parameters in memory, never SESSDATA.
#[derive(Clone)]
struct SearchSession {
    created: Instant,
    uid: Option<String>,
    mixin: String,
    b3: String,
    b4: String,
}

static SEARCH_SESSION: Mutex<Option<SearchSession>> = Mutex::new(None);

fn mixin_key(images: &Value) -> Result<String> {
    // WBI's standard 32 selected positions in the two navigation image IDs.
    const INDEX: [usize; 32] = [
        46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19,
        29, 28, 14, 39, 12, 38, 41, 13,
    ];
    let mut ids = String::new();
    for field in ["img_url", "sub_url"] {
        let url = images[field]
            .as_str()
            .and_then(|s| Url::parse(s).ok())
            .ok_or("B 站未返回所需的导航信息。")?;
        let id = url
            .path()
            .rsplit('/')
            .next()
            .and_then(|s| s.split_once('.'))
            .map(|(id, _)| id)
            .filter(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("B 站导航参数格式异常。")?;
        ids.push_str(id);
    }
    Ok(INDEX
        .into_iter()
        .map(|i| ids.as_bytes()[i] as char)
        .collect())
}

fn navigation_key(nav: &Value, guest: bool) -> Result<String> {
    // The guest navigation response carries public parameters alongside
    // isLogin=false. Never treat an expired saved login as a guest session.
    let data = if guest && nav["code"] == -101 && nav["data"]["isLogin"] == false {
        &nav["data"]
    } else {
        check_api(nav)?
    };
    mixin_key(&data["wbi_img"])
}

fn search_session(uid: Option<&str>, token: Option<&str>) -> Result<SearchSession> {
    let mut slot = SEARCH_SESSION.lock().map_err(|_| "无法读取搜索状态。")?;
    if let Some(session) = &*slot {
        if session.uid.as_deref() == uid && session.created.elapsed() < Duration::from_secs(1800) {
            return Ok(session.clone());
        }
    }
    let nav = get_json(&format!("{API}/x/web-interface/nav"), token, META_LIMIT)?;
    let mixin = navigation_key(&nav, token.is_none())?;
    let device = get_json(&format!("{API}/x/frontend/finger/spi"), None, META_LIMIT)?;
    let identifiers = check_api(&device)?;
    let value = |key: &str| {
        identifiers[key]
            .as_str()
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or("B 站未返回搜索所需的设备标识。")
    };
    let session = SearchSession {
        created: Instant::now(),
        uid: uid.map(str::to_owned),
        mixin,
        b3: value("b_3")?,
        b4: value("b_4")?,
    };
    *slot = Some(session.clone());
    Ok(session)
}

#[cfg(windows)]
fn wbi_digest(input: &str) -> Result<String> {
    use windows_sys::Win32::Security::Cryptography::{BCryptHash, BCRYPT_MD5_ALG_HANDLE};
    let mut output = [0u8; 16];
    let size = input.len().try_into().map_err(|_| "B 站请求过长。")?;
    // The web protocol specifies MD5 for this request field. The pseudo-handle
    // belongs to Windows, both buffers remain valid for the synchronous call.
    let status = unsafe {
        BCryptHash(
            BCRYPT_MD5_ALG_HANDLE,
            std::ptr::null(),
            0,
            input.as_ptr(),
            size,
            output.as_mut_ptr(),
            output.len() as u32,
        )
    };
    if status < 0 {
        return Err("Windows 无法生成 B 站请求。".into());
    }
    Ok(output.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(not(windows))]
fn wbi_digest(_: &str) -> Result<String> {
    Err("此 B 站请求需要 Windows 10 或更高版本。".into())
}

// Player requests share the navigation key within a batch. Keep neither the
// navigation response (which contains account data) nor the session token.
pub(crate) fn player_url(
    bv: &str,
    aid: Option<u64>,
    cid: u64,
    token: Option<&str>,
) -> Result<String> {
    static KEY: Mutex<Option<(Option<u64>, Instant, String)>> = Mutex::new(None);
    let session = crate::bili_reader::session_id(token)?;
    let mut slot = KEY.lock().map_err(|_| "无法读取播放器参数。")?;
    if let Some((id, created, key)) = &*slot {
        if *id == session && created.elapsed() < Duration::from_secs(600) {
            return signed_player_url(bv, aid, cid, now()?, key);
        }
    }
    let nav = get_json(&format!("{API}/x/web-interface/nav"), token, META_LIMIT)?;
    let key = navigation_key(&nav, token.is_none())?;
    let url = signed_player_url(bv, aid, cid, now()?, &key)?;
    *slot = Some((session, Instant::now(), key));
    Ok(url)
}

fn signed_player_url(
    bv: &str,
    aid: Option<u64>,
    cid: u64,
    timestamp: u64,
    key: &str,
) -> Result<String> {
    let prefix = aid.map(|id| format!("aid={id}&")).unwrap_or_default();
    let query = format!("{prefix}bvid={bv}&cid={cid}&wts={timestamp}");
    let digest = wbi_digest(&format!("{query}{key}"))?;
    Ok(format!("{API}/x/player/wbi/v2?{query}&w_rid={digest}"))
}

fn search_url(
    keyword: &str,
    order: &str,
    page: u32,
    start: u64,
    end: u64,
    timestamp: u64,
    mixin: &str,
) -> Result<String> {
    let mut url = Url::parse(&format!("{API}/x/web-interface/wbi/search/type"))
        .map_err(|_| "搜索地址无效。")?;
    // WBI expects the query in lexicographic key order, encoded once.
    url.query_pairs_mut()
        .append_pair("keyword", keyword)
        .append_pair("order", order)
        .append_pair("page", &page.to_string())
        .append_pair("page_size", &SEARCH_PAGE_SIZE.to_string())
        .append_pair("pubtime_begin_s", &start.to_string())
        .append_pair("pubtime_end_s", &end.to_string())
        .append_pair("search_type", "video")
        .append_pair("web_location", "1550101")
        .append_pair("wts", &timestamp.to_string());
    let query = url
        .query()
        .unwrap_or_default()
        .replace('*', "%2A")
        .replace("%7E", "~");
    let digest = wbi_digest(&format!("{query}{mixin}"))?;
    url.set_query(Some(&format!("{query}&w_rid={digest}")));
    Ok(url.into())
}

fn search_text(field: &Value) -> String {
    field
        .as_str()
        .unwrap_or_default()
        .trim()
        .replace("<em class=\"keyword\">", "")
        .replace("<em class='keyword'>", "")
        .replace("<em>", "")
        .replace("</em>", "")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn tag_names<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    names
        .map(str::trim)
        .filter(|name| {
            !name.is_empty()
                && name.chars().count() <= 80
                && !name.chars().any(char::is_control)
                && seen.insert(name.to_lowercase())
        })
        .take(30)
        .map(str::to_owned)
        .collect()
}

// Tags belong to the whole video. Keep only the names, never follow
// cover or topic URLs present in the returned tag objects.
pub(crate) fn video_tags(
    bv: &str,
    fetch: impl FnOnce(&str) -> Result<Value>,
) -> Result<Vec<String>> {
    if !valid_bv(bv) {
        return Err("视频 BV 号无效。".into());
    }
    let reply = fetch(&format!("{TAG_URL}{bv}"))?;
    if reply["code"] != 0 {
        check_api(&reply)?;
    }
    let tags = reply["data"]
        .as_array()
        .ok_or("B 站返回的视频标签格式异常。")?;
    Ok(tag_names(
        tags.iter().filter_map(|tag| tag["tag_name"].as_str()),
    ))
}

#[tauri::command]
pub(crate) async fn read_bili_tags(app: AppHandle, url: String) -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bv, _) = locator(&url)?;
        let token = bili_account::session(&app)?;
        video_tags(&bv, |api| get_json(api, token.as_deref(), META_LIMIT))
    })
    .await
    .map_err(|_| "B 站标签读取任务未完成。".to_string())?
}

fn cover_url(input: &str) -> Option<String> {
    if input.len() > 2048 || input.chars().any(char::is_control) {
        return None;
    }
    let mut url = if input.starts_with("//") {
        Url::parse(&format!("https:{input}")).ok()?
    } else {
        Url::parse(input).ok()?
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.host_str()?.ends_with(".hdslb.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url.into())
}

fn candidate(raw: &Value, terms: &str, start: u64, end: u64) -> Option<SearchVideo> {
    if raw["type"].as_str().is_some_and(|kind| kind != "video") {
        return None;
    }
    let bvid = raw["bvid"].as_str().filter(|bv| valid_bv(bv))?;
    let published_at = number(&raw["pubdate"])?;
    if !(start..=end).contains(&published_at) {
        return None;
    }
    let title = search_text(&raw["title"]);
    let author = search_text(&raw["author"]);
    let tags = search_text(&raw["tag"]);
    let fields = format!(
        "{title}\n{author}\n{}\n{tags}",
        search_text(&raw["description"])
    )
    .to_lowercase();
    if title.is_empty() || !terms.split_whitespace().all(|term| fields.contains(term)) {
        return None;
    }
    Some(SearchVideo {
        bvid: bvid.to_owned(),
        title: title.chars().take(512).collect(),
        tags: tag_names(tags.split([',', '，'])),
        author: author.chars().take(128).collect(),
        views: number(&raw["play"])?,
        published_at,
        duration: raw["duration"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(16)
            .collect(),
        cover: raw["pic"].as_str().and_then(cover_url).unwrap_or_default(),
    })
}

fn discover(
    keyword: &str,
    hours: u32,
    limit: u32,
    end: u64,
    excluded: &HashSet<String>,
    mut fetch: impl FnMut(&str, u64, u32) -> Result<Value>,
) -> Result<Vec<SearchVideo>> {
    if keyword.is_empty() || keyword.chars().count() > 80 || keyword.chars().any(char::is_control) {
        return Err("请输入 1 至 80 字的关键词。".into());
    }
    if !(1..=720).contains(&hours) || !(1..=100).contains(&limit) {
        return Err("搜索时间范围为 1 至 720 小时，每个关键词可取 1 至 100 条。".into());
    }
    let start = end.saturating_sub(u64::from(hours) * 3600);
    let terms = keyword.to_lowercase();
    let mut videos = Vec::new();
    let mut found = HashSet::new();
    // A full page can consist entirely of library entries. Count new eligible
    // BVs separately from raw page progress, and stop on repeated pages.
    for order in ["click", "pubdate"] {
        let mut scanned = HashSet::new();
        let mut expired = false;
        for page in 1..=MAX_SEARCH_PAGES {
            let response = fetch(order, start, page)?;
            let data = check_api(&response)?;
            if data["v_voucher"].as_str().is_some_and(|s| !s.is_empty()) {
                return Err("B 站要求验证，请在 B 站完成验证后稍后重试。".into());
            }
            let rows = match data["result"].as_array() {
                Some(rows) => rows,
                None if data["result"].is_null() && number(&data["numResults"]) == Some(0) => break,
                None => return Err("B 站搜索结果格式异常。".into()),
            };
            let before = scanned.len();
            for raw in rows.iter().take(50) {
                expired |= number(&raw["pubdate"]).is_some_and(|s| s < start);
                let Some(bvid) = raw["bvid"].as_str().filter(|bv| valid_bv(bv)) else {
                    continue;
                };
                scanned.insert(bvid.to_owned());
                if excluded.contains(bvid) {
                    continue;
                }
                if let Some(video) = candidate(raw, &terms, start, end) {
                    found.insert(video.bvid.clone());
                    videos.push(video);
                }
            }
            let last = number(&data["numPages"]).map_or(rows.len() < SEARCH_PAGE_SIZE, |pages| {
                u64::from(page) >= pages
            });
            if expired || last || scanned.len() == before || found.len() >= limit as usize {
                break;
            }
        }
        // If the date filter was ignored, supplement with newest releases.
        if !expired {
            break;
        }
    }
    videos.sort_by(|a, b| {
        b.views
            .cmp(&a.views)
            .then_with(|| b.published_at.cmp(&a.published_at))
            .then_with(|| a.bvid.cmp(&b.bvid))
    });
    videos.retain(|v| found.remove(&v.bvid));
    videos.truncate(limit as usize);
    Ok(videos)
}

fn search(
    account: Option<(String, String)>,
    keyword: &str,
    hours: u32,
    limit: u32,
    excluded: &HashSet<String>,
) -> Result<Vec<SearchVideo>> {
    let uid = account.as_ref().map(|(uid, _)| uid.as_str());
    let token = account.as_ref().map(|(_, s)| s.as_str());
    let end = now()?;
    let keyword = keyword.trim();
    discover(
        keyword,
        hours,
        limit,
        end,
        excluded,
        |order, start, page| {
            let session = search_session(uid, token)?;
            let url = search_url(keyword, order, page, start, end, now()?, &session.mixin)?;
            get_json_with_device(&url, token, Some((&session.b3, &session.b4)), META_LIMIT)
        },
    )
}

#[tauri::command]
pub(crate) async fn search_bili_videos(
    app: AppHandle,
    keyword: String,
    hours: u32,
    limit: u32,
    exclude_bvids: HashSet<String>,
) -> Result<Vec<SearchVideo>> {
    tauri::async_runtime::spawn_blocking(move || {
        search(
            bili_account::account_session(&app)?,
            &keyword,
            hours,
            limit,
            &exclude_bvids,
        )
    })
    .await
    .map_err(|_| "B 站搜索任务未完成。".to_string())?
}

fn comments(reply: &Value, aid: u64) -> Result<Vec<Comment>> {
    let data = check_api(reply)?;
    let mut list = Vec::new();
    let mut seen = HashSet::new();
    let mut ids = HashSet::new();
    // The same reply can be repeated under upper, top and the ranked list.
    // Process explicit pins first so they keep their label even with zero likes.
    let pins = [
        &data["upper"]["top"],
        &data["top"]["upper"],
        &data["top"]["admin"],
        &data["top_replies"],
        &data["top"],
        &data["upper"],
    ]
    .into_iter()
    .flat_map(|entry| {
        entry
            .as_array()
            .map_or(std::slice::from_ref(entry), Vec::as_slice)
    });
    let mut hot: Vec<_> = [&data["hots"], &data["replies"]]
        .into_iter()
        .filter_map(Value::as_array)
        .flatten()
        .collect();
    hot.sort_by_key(|r| std::cmp::Reverse(number(&r["like"]).unwrap_or_default()));
    for (r, pinned) in pins
        .map(|r| (r, true))
        .chain(hot.into_iter().map(|r| (r, false)))
    {
        let Some(text) = r["content"]["message"].as_str() else {
            continue;
        };
        if (!r["oid"].is_null() && number(&r["oid"]) != Some(aid))
            || (!r["type"].is_null() && number(&r["type"]) != Some(1))
        {
            return Err("评论与当前视频不匹配，已停止更新评论。".into());
        }
        let id = number(&r["rpid"]).or_else(|| number(&r["rpid_str"]));
        if text.trim().is_empty()
            || id.is_some_and(|id| id > 0 && !ids.insert(id))
            || !seen.insert(text.trim())
        {
            continue;
        }
        list.push(Comment {
            text: text.to_owned(),
            likes: number(&r["like"]).unwrap_or_default(),
            pinned,
        });
        if list.len() == MAX_COMMENTS {
            break;
        }
    }
    if list.is_empty() && !data["replies"].is_array() && number(&data["page"]["count"]) != Some(0) {
        return Err("未取得可读的评论列表。".into());
    }
    Ok(list)
}

fn comment_url(aid: u64) -> String {
    format!("{API}/x/v2/reply?type=1&oid={aid}&pn=1&ps=20&sort=2")
}

fn context(input: &str, mut fetch: impl FnMut(&str) -> Result<Value>) -> Result<VideoContext> {
    let (bv, part) = locator(input)?;
    let response = fetch(&format!("{API}/x/web-interface/view?bvid={bv}"))?;
    let video = check_api(&response)?;
    if video["bvid"].as_str() != Some(&bv) {
        return Err("视频标识与所选链接不一致。".into());
    }
    if part > 1
        && !video["pages"].as_array().is_some_and(|pages| {
            pages
                .iter()
                .any(|p| number(&p["page"]) == Some(u64::from(part)))
        })
    {
        return Err(format!("视频没有第 {part} 分 P。"));
    }
    let description = video["desc"].as_str().unwrap_or_default().to_owned();
    let replies = number(&video["aid"])
        .filter(|id| *id > 0)
        .ok_or_else(|| "缺少视频编号。".to_owned())
        .and_then(|aid| comments(&fetch(&comment_url(aid))?, aid));
    let (comments, warning) = match replies {
        Ok(comments) => (comments, String::new()),
        Err(error) => (vec![], format!("评论读取失败，{error}")),
    };
    Ok(VideoContext {
        description,
        tags: video_tags(&bv, fetch).unwrap_or_default(),
        comments,
        warning,
    })
}

#[tauri::command]
pub(crate) async fn read_bili_context(app: AppHandle, url: String) -> Result<VideoContext> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = bili_account::session(&app)?;
        context(&url, |api| get_json(api, token.as_deref(), META_LIMIT))
    })
    .await
    .map_err(|_| "B 站简介与评论读取任务未完成。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const BV: &str = "BV1xx411c7mD";

    #[test]
    #[ignore = "联网烟测，匿名读取公开示例视频的标签"]
    fn public_video_tags() -> Result<()> {
        let names = video_tags("BV1M741177Kg", |url| get_json(url, None, META_LIMIT))?;
        assert!(!names.is_empty());
        Ok(())
    }

    #[test]
    #[ignore = "联网烟测，匿名检查公开示例视频的置顶评论"]
    fn public_pinned_comment() -> Result<()> {
        let aid = 243322853;
        let reply = get_json(&comment_url(aid), None, META_LIMIT)?;
        let expected = check_api(&reply)?["upper"]["top"]["content"]["message"]
            .as_str()
            .ok_or("示例视频当前无 UP 主置顶评论。")?;
        let rows = comments(&reply, aid)?;
        assert!(rows.first().is_some_and(|r| r.pinned && r.text == expected));
        assert_eq!(rows.iter().filter(|r| r.text == expected).count(), 1);
        Ok(())
    }

    #[test]
    #[ignore = "联网烟测，匿名搜索一次并检查第一条的公开简介和评论"]
    fn guest_search_and_public_context() -> Result<()> {
        let start = now()?.saturating_sub(86400);
        let hits =
            search(None, "AI", 24, 5, &HashSet::new()).map_err(|e| format!("匿名搜索失败，{e}"))?;
        eprintln!(
            "Guest search returned {} hits, {} with tags.",
            hits.len(),
            hits.iter().filter(|hit| !hit.tags.is_empty()).count()
        );
        assert!(hits.iter().all(|hit| hit.published_at >= start));
        assert!(hits.windows(2).all(|pair| pair[0].views >= pair[1].views));
        let first = hits.first().ok_or("未取得当日匹配的视频。")?;
        let details = context(&first.bvid, |url| get_json(url, None, META_LIMIT))?;
        eprintln!(
            "Description chars: {}, comments: {}, tags: {}",
            details.description.chars().count(),
            details.comments.len(),
            details.tags.len()
        );
        if !details.warning.is_empty() {
            return Err(details.warning);
        }
        Ok(())
    }

    #[test]
    fn validates_navigation_ids_and_encodes_search_once() {
        assert!(mixin_key(&json!({"img_url":"https://example.com/short.png"})).is_err());
        let images = json!({
            "img_url":"https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
            "sub_url":"https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
        });
        let key = mixin_key(&images).unwrap();
        assert_eq!(key, "ea1db124af3c7062474693fa704f4ff8");
        let guest = json!({"code":-101, "data":{"isLogin":false,"wbi_img":images}});
        assert_eq!(navigation_key(&guest, true).unwrap(), key);
        assert!(navigation_key(&guest, false).is_err());
        #[cfg(windows)]
        {
            assert_eq!(
                signed_player_url("BV17x411w7KC", Some(170001), 99, 201, &key).unwrap(),
                "https://api.bilibili.com/x/player/wbi/v2?aid=170001&bvid=BV17x411w7KC&cid=99&wts=201&w_rid=f7b9af1f02ebe438075d8c4d0bc3675d"
            );
            let url = search_url("AI & 模型", "click", 1, 100, 200, 201, &key).unwrap();
            let next = search_url("AI & 模型", "click", 2, 100, 200, 201, &key).unwrap();
            assert!(next.contains("&page=2&page_size=20&"));
            assert!(url.starts_with("https://api.bilibili.com/x/web-interface/wbi/search/type?keyword=AI+%26+%E6%A8%A1%E5%9E%8B&order=click&"));
            assert!(url.ends_with("&w_rid=84274e980b15f15bfffb15d093de89b3"));
        }
    }

    #[test]
    fn filters_time_terms_and_ids_then_ranks_before_truncating() {
        let mut requests = vec![];
        let found = discover("ai 教程", 1, 2, 5000, &HashSet::new(), |order, start, page| {
            assert_eq!(page, 1);
            assert_eq!(start, 1400);
            requests.push(order.to_owned());
            Ok(if order == "click" {
                json!({"code":0, "data":{"result":[
                    {"bvid":BV,"pubdate":1399,"play":999,"title":"AI 教程过期"},
                    {"bvid":"BV1xx411c7mA","pubdate":5001,"play":998,"title":"AI 教程未来"},
                    {"bvid":"BV1xx411c7mB","pubdate":4500,"play":997,"title":"无关"},
                    {"bvid":"invalid","pubdate":5000,"play":996,"title":"AI 教程"},
                    {"bvid":BV,"pubdate":1400,"play":22,"title":"AI 教程"},
                    {"bvid":"BV1xx411c7mC","pubdate":"5000","play":"30","title":"<em class=\"keyword\">AI</em> &amp; 视觉","tag":"教程","pic":"//i2.hdslb.com/p.jpg"}
                ]}})
            } else {
                json!({"code":0,"data":{"result":[
                    {"bvid":BV,"pubdate":1400,"play":40,"title":"AI 教程","pic":"https://bad.example/p"},
                    {"bvid":BV,"pubdate":1400,"play":35,"title":"AI 教程重复"},
                    {"bvid":"BV1xx411c7mE","pubdate":4000,"play":29,"title":"AI 教程3"}
                ]}})
            })
        }).unwrap();
        assert_eq!(requests, ["click", "pubdate"]);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].bvid, BV);
        assert_eq!(found[0].views, 40);
        assert!(found[0].cover.is_empty());
        assert_eq!(found[1].title, "AI & 视觉");
        assert_eq!(found[1].tags, ["教程"]);
        assert_eq!(found[1].cover, "https://i2.hdslb.com/p.jpg");
        assert_eq!(
            serde_json::to_value(&found[1]).unwrap()["publishedAt"],
            5000
        );
    }

    #[test]
    fn search_extracts_distinct_tags_without_an_extra_request_per_video() {
        let mut calls = 0;
        let hits = discover("教程", 1, 5, 5000, &HashSet::new(), |_, _, _| {
            calls += 1;
            Ok(json!({"code":0,"data":{"result":[
                {"bvid":BV,"pubdate":4500,"play":100,"title":"实操","tag":" AI ,<em>教程</em>，ai, , C&amp;C "},
                {"bvid":"BV1xx411c7mE","pubdate":4500,"play":50,"title":"基础教程"}
            ]}}))
        }).unwrap();
        assert_eq!(calls, 1);
        assert_eq!(hits[0].tags, ["AI", "教程", "C&C"]);
        assert!(hits[1].tags.is_empty());
    }

    #[test]
    fn tags_are_scoped_to_the_video_and_cannot_redirect_the_reader() {
        let url = format!("https://www.bilibili.com/video/{BV}?p=2");
        let result = context(&url, |url| {
            if url.ends_with(&format!("/view?bvid={BV}")) {
                return Ok(json!({"code":0,"data":{"bvid":BV,"aid":123,"desc":"简介","pages":[{"page":2}]}}));
            }
            if url == comment_url(123) {
                return Ok(json!({"code":0,"data":{"replies":[]}}));
            }
            assert_eq!(url, format!("{API}/x/web-interface/view/detail/tag?bvid={BV}"));
            Ok(json!({"code":0,"data":[
                {"tag_name":" AI ","jump_url":"https://example.org/"},
                {"tag_name":"ai"},{"tag_name":"C,C++"},{"tag_name":" "},
                {"tag_name":"a\nb"},{"tag_name":"长".repeat(81)},{"tag_name":true}
            ]}))
        }).unwrap();
        assert_eq!(result.tags, ["AI", "C,C++"]);
        assert!(result.warning.is_empty());
        assert!(video_tags("bad&param=1", |_| panic!()).is_err());
        assert!(video_tags(BV, |_| Ok(json!({"code":-352,"data":[]}))).is_err());
        assert!(video_tags(BV, |_| Ok(json!({"code":0,"data":{}}))).is_err());
    }

    #[test]
    fn fills_a_hundred_new_videos_past_known_and_overlapping_pages() {
        let id = |i: u32| format!("BV{i:010}");
        let excluded = (0..20).map(id).collect();
        let mut pages = vec![];
        let found = discover("AI", 1, 100, 5000, &excluded, |order, _, page| {
            assert_eq!(order, "click");
            pages.push(page);
            let offset = (page - 1) * 19;
            let rows: Vec<_> = (offset..offset + 20)
                .map(|i| json!({"bvid":id(i),"pubdate":4500,"play":1000-i,"title":"AI"}))
                .collect();
            Ok(json!({"code":0,"data":{"result":rows,"numPages":12}}))
        })
        .unwrap();
        assert_eq!(pages, [1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(found.len(), 100);
        for (i, video) in found.iter().enumerate() {
            assert_eq!(video.bvid, id(i as u32 + 20));
        }
    }

    #[test]
    fn stops_on_last_or_repeated_page_and_propagates_later_rejections() {
        for (pages, expected) in [("1", 1), ("15", 2)] {
            let mut calls = 0;
            let found = discover("AI", 1, 50, 5000, &HashSet::new(), |_, _, _| {
                calls += 1;
                Ok(json!({"code":0,"data":{"numPages":pages,"result":[
                    {"bvid":BV,"pubdate":4500,"play":100,"title":"AI"}
                ]}}))
            })
            .unwrap();
            assert_eq!(calls, expected);
            assert_eq!(found.len(), 1);
        }
        let result = discover(
            "AI",
            1,
            30,
            5000,
            &HashSet::new(),
            |_, _, page| match page {
                1 => Ok(json!({"code":0,"data":{"numPages":3,"result":[
                    {"bvid":BV,"pubdate":4500,"play":100,"title":"AI"}
                ]}})),
                2 => Ok(json!({"code":0,"data":{"v_voucher":"verify"}})),
                _ => panic!("unexpected retry"),
            },
        );
        assert!(result.err().unwrap().contains("验证"));
    }

    #[test]
    fn rejects_invalid_inputs_before_requests_and_stops_on_limits() {
        for (keyword, hours, limit) in
            [("", 1, 1), ("AI\nabc", 1, 1), ("AI", 0, 1), ("AI", 24, 101)]
        {
            assert!(discover(
                keyword,
                hours,
                limit,
                5000,
                &HashSet::new(),
                |_, _, _| panic!()
            )
            .is_err());
        }
        for response in [
            json!({"code":-352}),
            json!({"code":0,"data":{"v_voucher":"verify"}}),
            json!({"code":0,"data":{"result":"bad"}}),
        ] {
            let mut calls = 0;
            assert!(discover("AI", 1, 1, 5000, &HashSet::new(), |_, _, _| {
                calls += 1;
                Ok(response.clone())
            })
            .is_err());
            assert_eq!(calls, 1);
        }
        let empty = discover("AI", 1, 1, 5000, &HashSet::new(), |_, _, _| {
            Ok(json!({"code":0,"data":{"numResults":0}}))
        })
        .unwrap();
        assert!(empty.is_empty());
    }

    #[test]
    fn keeps_pinned_prompt_before_top_liked_comments_with_no_duplicate_text() {
        let prompt = "提示词：\n    逐行  输出\n  https://test.example/a?x=1&y=2";
        let hot: Vec<_> = (1..=20)
            .map(|n| json!({"content":{"message":n.to_string()},"like":n}))
            .collect();
        let reply = json!({"code":0, "data":{
            "upper":{"top":{"content":{"message":prompt},"like":1}},
            "hots":hot,
            "replies":[{"content":{"message":prompt},"like":500},{"content":{"message":"20"},"like":20}]
        }});
        let rows = comments(&reply, 123).unwrap();
        assert_eq!(rows.len(), 10);
        assert_eq!(rows[0].text, prompt);
        assert!(rows[0].pinned);
        assert!(rows[1..].iter().all(|r| !r.pinned));
        assert_eq!(rows[1].likes, 20);
        assert_eq!(rows[2].text, "19");
    }

    #[test]
    fn pins_are_identified_by_the_platform_and_only_for_the_requested_video() {
        let pin = json!({"oid":"123","type":1,"rpid_str":"44","content":{"message":"补充资料"}});
        for top in [
            json!({"top":{"upper":pin,"admin":pin}}),
            json!({"top_replies":[pin,pin]}),
            json!({"top_replies":pin}),
        ] {
            let mut reply = json!({"code":0,"data":top});
            reply["data"]["replies"] = json!([
                {"rpid":44,"content":{"message":"重复条目"},"like":999},
                {"oid":123,"content":{"message":"普通热评"},"like":500}
            ]);
            let rows = comments(&reply, 123).unwrap();
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].text, "补充资料");
            assert_eq!(serde_json::to_value(&rows[0]).unwrap()["pinned"], true);
            assert!(!rows[1].pinned);
            assert!(comments(&reply, 124).is_err());
        }
        let reply = json!({"code":0,"data":{"upper":{"top":null},"top":null,
            "replies":[{"content":{"message":"热评"},"like":9999}]}});
        assert!(!comments(&reply, 123).unwrap()[0].pinned);
    }

    #[test]
    fn keeps_description_if_comments_fail_and_never_follows_external_links() {
        let desc = "完整提示词\n  逐字保留\nhttps://example.org/?a=1&b=2";
        let mut calls = vec![];
        let result = context(BV, |url| {
            calls.push(url.to_owned());
            if calls.len() == 1 {
                Ok(json!({"code":0,"data":{"bvid":BV,"aid":"123","desc":desc}}))
            } else {
                Err("暂时受限".into())
            }
        })
        .unwrap();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0], format!("{API}/x/web-interface/view?bvid={BV}"));
        assert_eq!(
            calls[1],
            format!("{API}/x/v2/reply?type=1&oid=123&pn=1&ps=20&sort=2")
        );
        assert_eq!(result.description, desc);
        assert!(result.comments.is_empty());
        assert!(result.tags.is_empty());
        assert!(result.warning.contains("暂时受限"));
        assert!(context("https://other.example/video/BV1xx411c7mD", |_| panic!()).is_err());
        assert!(context(BV, |_| Ok(json!({"code":0,"data":{"bvid":"BV1xx411c7mC"}}))).is_err());
    }
}
