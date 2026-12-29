use crate::bili_reader::valid_bv;
use crate::{bili_account, bili_reader, storage, transport};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Url};

type Result<T> = std::result::Result<T, String>;
const COOLDOWN: u64 = 10 * 60;
const FULL_SCAN_INTERVAL: u64 = 24 * 3600;
const MENTIONS: &str = "@ 我的消息";
const API: &str = "https://api.bilibili.com";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    enabled_mentions: bool,
    enabled_favorites: bool,
    folders: Vec<InboxFolder>,
    items: Vec<InboxVideo>,
    last_checked: Option<u64>,
    notices: Vec<String>,
    has_more: bool,
}

#[derive(Serialize)]
struct InboxFolder {
    id: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InboxVideo {
    bvid: String,
    title: String,
    url: String,
    sources: Vec<String>,
    folder_ids: Vec<String>,
    updated_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Video {
    title: String,
    mention: Option<u64>,
    favorites: BTreeMap<u64, u64>,
}

#[derive(Default, Serialize, Deserialize)]
struct Mentions {
    // Last completed scan's newest notification. Only promote head after reaching it
    // or the end; a failed request or a budget boundary must not skip older pages.
    previous_head: u64,
    head: u64,
    cursor: Option<(u64, u64)>,
    dynamics: VecDeque<(u64, u64)>,
}

#[derive(Default, Serialize, Deserialize)]
struct Folder {
    name: String,
    count: u64,
    newest: u64,
    fully_scanned: u64,
}

#[derive(Serialize, Deserialize)]
struct FolderPage {
    id: u64,
    page: u64,
    newest: u64,
    count: u64,
    // Full scans also reconcile items removed on Bilibili. Incremental scans
    // use the previous timestamp, including *all* items sharing that second.
    seen: Option<BTreeSet<String>>,
}

#[derive(Serialize, Deserialize)]
struct Cache {
    mentions_on: bool,
    favorites_on: bool,
    last_attempt: u64,
    #[serde(default)]
    retry_after: u64,
    last_checked: Option<u64>,
    notices: Vec<String>,
    mentions: Mentions,
    folders: BTreeMap<u64, Folder>,
    pages: VecDeque<FolderPage>,
    videos: BTreeMap<String, Video>,
}

impl Default for Cache {
    fn default() -> Self {
        Self {
            mentions_on: true,
            favorites_on: true,
            last_attempt: 0,
            retry_after: 0,
            last_checked: None,
            notices: vec![],
            mentions: Mentions::default(),
            folders: BTreeMap::new(),
            pages: VecDeque::new(),
            videos: BTreeMap::new(),
        }
    }
}

impl Cache {
    fn view(&self) -> Inbox {
        let mut items: Vec<_> = self
            .videos
            .iter()
            .filter_map(|(key, video)| {
                // Folder items still use a bare BV. An explicit mention may
                // select a different part of that same video.
                let url = format!("https://www.bilibili.com/video/{key}");
                let bvid = if valid_bv(key) {
                    key.clone()
                } else {
                    bili_reader::locator(&url).ok()?.0
                };
                let mut sources = Vec::new();
                let mut folder_ids = Vec::new();
                if video.mention.is_some() {
                    sources.push(MENTIONS.to_string());
                }
                for fid in video.favorites.keys() {
                    if let Some(folder) = self.folders.get(fid) {
                        sources.push(format!("收藏夹 · {}", folder.name));
                        folder_ids.push(fid.to_string());
                    }
                }
                if sources.is_empty() {
                    return None;
                }
                Some(InboxVideo {
                    bvid,
                    title: video.title.clone(),
                    url,
                    updated_at: video
                        .favorites
                        .values()
                        .copied()
                        .chain(video.mention)
                        .max()
                        .unwrap_or(0),
                    sources,
                    folder_ids,
                })
            })
            .collect();
        items.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.bvid.cmp(&b.bvid))
        });
        Inbox {
            enabled_mentions: self.mentions_on,
            enabled_favorites: self.favorites_on,
            folders: self
                .folders
                .iter()
                .map(|(id, folder)| InboxFolder {
                    id: id.to_string(),
                    name: folder.name.clone(),
                })
                .collect(),
            items,
            last_checked: self.last_checked,
            notices: self.notices.clone(),
            has_more: !self.pages.is_empty()
                || self.mentions.cursor.is_some()
                || !self.mentions.dynamics.is_empty(),
        }
    }

    fn record(&mut self, bvid: &str, title: &str, time: u64, folder: Option<u64>) {
        let v = self.videos.entry(bvid.to_owned()).or_default();
        if v.title.is_empty() {
            v.title = bvid.to_owned();
        }
        if !title.trim().is_empty() && (folder.is_some() || v.title == bvid) {
            v.title = title.trim().chars().take(512).collect();
        }
        if let Some(fid) = folder {
            let previous = v.favorites.entry(fid).or_default();
            *previous = (*previous).max(time);
        } else {
            v.mention = Some(v.mention.unwrap_or(0).max(time));
        }
    }

    fn prune(&mut self) {
        self.videos
            .retain(|_, v| v.mention.is_some() || !v.favorites.is_empty());
    }
}

fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse().ok())
}

fn aid_to_bv(aid: u64) -> Option<String> {
    if aid == 0 || aid >= 1 << 51 {
        return None;
    }
    const BASE58: &[u8] = b"FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";
    let mut id = ((1 << 51) | aid) ^ 23442827791579;
    let mut bv = *b"BV1000000000";
    for digit in bv[3..].iter_mut().rev() {
        *digit = BASE58[(id % 58) as usize];
        id /= 58;
    }
    bv.swap(3, 9);
    bv.swap(4, 7);
    String::from_utf8(bv.to_vec()).ok()
}

fn video_uri(uri: &str) -> Option<(String, Url)> {
    let url = Url::parse(uri).ok()?;
    let id = match (url.scheme(), url.host_str()?) {
        ("https" | "http", "www.bilibili.com" | "m.bilibili.com" | "bilibili.com") => {
            url.path().trim_end_matches('/').strip_prefix("/video/")?
        }
        ("bilibili", "video") => url.path().trim_matches('/'),
        _ => return None,
    };
    let bv = if valid_bv(id) {
        id.to_owned()
    } else {
        aid_to_bv(id.strip_prefix("av").unwrap_or(id).parse().ok()?)?
    };
    Some((bv, url))
}

fn mention_key((bv, url): (String, Url)) -> Option<String> {
    match bili_reader::part_number(&url).ok()? {
        1 => Some(bv),
        part => Some(format!("{bv}?p={part}")),
    }
}

fn dynamic_uri(uri: &str) -> Option<u64> {
    let url = Url::parse(uri).ok()?;
    let path = url.path().trim_end_matches('/');
    let id = match url.host_str()? {
        "t.bilibili.com" => path.strip_prefix('/')?,
        "www.bilibili.com" | "bilibili.com" => path
            .strip_prefix("/opus/")
            .or_else(|| path.strip_prefix("/dynamic/"))?,
        _ => return None,
    };
    id.parse().ok().filter(|v| *v > 0)
}

fn mentioned_videos(d: &Value) -> BTreeSet<String> {
    let explicit = |url: &Url| url.query_pairs().any(|(key, _)| key == "p");
    let mut links = ["uri", "native_uri"]
        .into_iter()
        .filter_map(|field| d[field].as_str().and_then(video_uri));
    let subject = if let Some(primary) = links.next() {
        // An explicit part overrides a generic link to the same BV. A malformed
        // part must not fall through to the bare subject_id (which implies P1).
        if explicit(&primary.1) {
            return mention_key(primary).into_iter().collect();
        }
        if let Some(part) = links.find(|(bv, url)| bv == &primary.0 && explicit(url)) {
            return mention_key(part).into_iter().collect();
        }
        Some(primary.0)
    } else if number(&d["business_id"]) == Some(1) {
        number(&d["subject_id"]).and_then(aid_to_bv)
    } else {
        None
    };
    // Only recognize explicit Bilibili links inside a mention. Never navigate
    // to or request arbitrary URLs contained in user-written notification text.
    let mut result = BTreeSet::new();
    let mut has_part = false;
    let content = d["source_content"].as_str().unwrap_or("");
    for (start, _) in content.match_indices("http") {
        let raw = content[start..]
            .split(|c: char| !c.is_ascii() || c.is_whitespace() || "<>\"'[]()".contains(c))
            .next()
            .unwrap_or("")
            .trim_end_matches(['.', ',', '!', ';']);
        let Some(link) = video_uri(raw) else { continue };
        if let Some(bv) = &subject {
            // When the parent link has no part, only a more specific link
            // to that video can refine it. Ignore unrelated links in comments.
            if &link.0 != bv || !explicit(&link.1) {
                continue;
            }
            has_part = true;
        }
        if let Some(bv) = mention_key(link) {
            result.insert(bv);
        }
    }
    if !has_part {
        result.extend(subject);
    }
    result
}

fn read_mentions(cache: &mut Cache, get: &mut impl FnMut(&str) -> Result<Value>) -> Result<()> {
    for _ in 0..2 {
        let mut path = "/x/msgfeed/at?platform=web&build=0&mobi_app=web".to_string();
        if let Some((id, time)) = cache.mentions.cursor {
            path.push_str(&format!("&id={id}&at_time={time}"));
        }
        let data = get(&path)?;
        let items = data["items"]
            .as_array()
            .ok_or("B 站 @ 消息格式异常，已保留读取位置")?;
        let mut reached = items.is_empty();
        let mut additions = Vec::new();
        let mut pending = Vec::new();
        let mut page_head = 0;
        for item in items {
            let id = number(&item["id"])
                .filter(|v| *v > 0)
                .ok_or("B 站 @ 消息缺少标识")?;
            if page_head == 0 {
                page_head = id;
            }
            if id == cache.mentions.previous_head {
                reached = true;
                break;
            }
            let d = &item["item"];
            let at = number(&item["at_time"])
                .or_else(|| number(&item["time"]))
                .unwrap_or(0);
            let videos = mentioned_videos(d);
            if videos.is_empty() {
                if let Some(id) = d["uri"].as_str().and_then(dynamic_uri) {
                    pending.push((id, at));
                }
            }
            let title = if videos.len() == 1 {
                d["title"].as_str().unwrap_or("")
            } else {
                // The notification title cannot identify several distinct links.
                ""
            };
            for bv in videos {
                additions.push((bv, title, at));
            }
        }
        let end = reached
            || data["cursor"]["is_end"].as_bool() == Some(true)
            || data["cursor"]["is_end"].as_u64() == Some(1);
        let next = if end {
            None
        } else {
            let id = number(&data["cursor"]["id"])
                .filter(|v| *v > 0)
                .ok_or("@ 消息缺少下一页标识")?;
            let time = number(&data["cursor"]["time"]).ok_or("@ 消息缺少下一页时间")?;
            if cache.mentions.cursor == Some((id, time)) {
                return Err("B 站重复返回同一页 @ 消息，请稍后再试".into());
            }
            Some((id, time))
        };
        for (bv, title, at) in additions {
            cache.record(&bv, title, at, None);
        }
        for pair in pending {
            if !cache.mentions.dynamics.contains(&pair) {
                cache.mentions.dynamics.push_back(pair);
            }
        }
        if cache.mentions.cursor.is_none() {
            cache.mentions.head = page_head;
        }
        cache.mentions.cursor = next;
        if end {
            if cache.mentions.head > 0 {
                cache.mentions.previous_head = cache.mentions.head;
            }
            cache.mentions.head = 0;
            break;
        }
    }
    Ok(())
}

fn resolve_dynamics(cache: &mut Cache, get: &mut impl FnMut(&str) -> Result<Value>) -> Result<()> {
    for _ in 0..2 {
        let Some(&(id, time)) = cache.mentions.dynamics.front() else {
            break;
        };
        let data = match get(&format!("/x/polymer/web-dynamic/v1/detail?id={id}")) {
            Ok(data) => data,
            Err(error) if error == MISSING => {
                cache.mentions.dynamics.pop_front();
                continue;
            }
            Err(error) => {
                cache.mentions.dynamics.rotate_left(1);
                return Err(error);
            }
        };
        for item in [&data["item"], &data["item"]["orig"]] {
            let archive = &item["modules"]["module_dynamic"]["major"]["archive"];
            if let Some(bv) = archive["bvid"].as_str().filter(|s| valid_bv(s)) {
                cache.record(bv, archive["title"].as_str().unwrap_or(""), time, None);
            }
        }
        cache.mentions.dynamics.pop_front();
    }
    Ok(())
}

fn begin_folders(
    cache: &mut Cache,
    uid: &str,
    now: u64,
    manual: bool,
    get: &mut impl FnMut(&str) -> Result<Value>,
) -> Result<()> {
    let data = get(&format!(
        "/x/v3/fav/folder/created/list-all?up_mid={uid}&platform=web"
    ))?;
    let list: &[Value] = match data["list"].as_array() {
        Some(items) => items,
        None if data["list"].is_null() && number(&data["count"]) == Some(0) => &[],
        None => return Err("B 站收藏夹清单格式异常，已保留原有记录".into()),
    };
    let mut ids = BTreeSet::new();
    let mut found = Vec::new();
    for item in list {
        let id = number(&item["id"])
            .filter(|n| *n > 0)
            .ok_or("B 站收藏夹缺少标识")?;
        let name = item["title"].as_str().unwrap_or("").trim();
        let count = number(&item["media_count"]).ok_or("B 站收藏夹缺少条目数量")?;
        if ids.insert(id) {
            found.push((
                id,
                if name.is_empty() {
                    format!("收藏夹 {id}")
                } else {
                    name.chars().take(256).collect()
                },
                count,
            ));
        }
    }
    cache.folders.retain(|id, _| ids.contains(id));
    for v in cache.videos.values_mut() {
        v.favorites.retain(|id, _| ids.contains(id));
    }
    for (id, name, count) in found {
        let folder = cache.folders.entry(id).or_default();
        folder.name = name;
        if count == 0 {
            for v in cache.videos.values_mut() {
                v.favorites.remove(&id);
            }
            folder.count = 0;
            folder.newest = 0;
            folder.fully_scanned = now;
        } else {
            let full = manual
                || folder.fully_scanned == 0
                || count < folder.count
                || now.saturating_sub(folder.fully_scanned) >= FULL_SCAN_INTERVAL;
            cache.pages.push_back(FolderPage {
                id,
                page: 1,
                newest: 0,
                count,
                seen: full.then(BTreeSet::new),
            });
        }
    }
    cache.prune();
    Ok(())
}

fn favorite_page(
    cache: &mut Cache,
    now: u64,
    get: &mut impl FnMut(&str) -> Result<Value>,
) -> Result<()> {
    let Some(job) = cache.pages.front() else {
        return Ok(());
    };
    let fid = job.id;
    let data = get(&format!(
        "/x/v3/fav/resource/list?media_id={fid}&pn={}&ps=20&order=mtime&platform=web",
        job.page
    ))?;
    let medias: &[Value] = match data["medias"].as_array() {
        Some(items) => items,
        None if data.is_object()
            && data["medias"].is_null()
            && data.get("medias").is_some()
            && data["has_more"] == false =>
        {
            &[]
        }
        None => return Err("B 站收藏夹内容格式异常，已保留读取位置".into()),
    };
    let more = data["has_more"]
        .as_bool()
        .or_else(|| number(&data["has_more"]).map(|n| n != 0))
        .ok_or("B 站收藏夹缺少分页信息")?;
    if more && medias.is_empty() {
        return Err("B 站收藏夹分页为空，请稍后重试".into());
    }
    let folder = cache.folders.get(&fid).ok_or("收藏夹索引失效")?;
    let mut newest = job.newest;
    let mut reached = false;
    let mut hits = Vec::new();
    for media in medias {
        let time = number(&media["fav_time"]).unwrap_or(0);
        newest = newest.max(time);
        if job.seen.is_none() && time > 0 && time < folder.newest {
            reached = true;
        }
        if number(&media["type"]) != Some(2) || media["title"].as_str() == Some("已失效视频") {
            continue;
        }
        let bv = media["bvid"]
            .as_str()
            .filter(|s| valid_bv(s))
            .map(str::to_owned)
            .or_else(|| number(&media["id"]).and_then(aid_to_bv));
        if let Some(bv) = bv {
            hits.push((bv, media["title"].as_str().unwrap_or(""), time));
        }
    }
    let mut job = cache.pages.pop_front().expect("validated front folder");
    for (bv, title, time) in hits {
        if let Some(seen) = job.seen.as_mut() {
            seen.insert(bv.clone());
        }
        cache.record(&bv, title, time, Some(fid));
    }
    job.newest = newest;
    if more && !reached {
        job.page += 1;
        cache.pages.push_back(job);
    } else {
        let folder = cache.folders.get_mut(&fid).expect("validated folder");
        folder.newest = newest;
        folder.count = job.count;
        if let Some(seen) = job.seen {
            for (bv, v) in &mut cache.videos {
                if !seen.contains(bv) {
                    v.favorites.remove(&fid);
                }
            }
            folder.fully_scanned = now;
            cache.prune();
        }
    }
    Ok(())
}

fn read_favorites(
    cache: &mut Cache,
    uid: &str,
    now: u64,
    manual: bool,
    get: &mut impl FnMut(&str) -> Result<Value>,
) -> Result<()> {
    if cache.pages.is_empty() {
        begin_folders(cache, uid, now, manual, get)?;
    }
    for _ in 0..4 {
        if cache.pages.is_empty() {
            break;
        }
        if let Err(e) = favorite_page(cache, now, get) {
            // The remote folder may have been deleted since its scan began.
            // Re-list next time rather than retrying a deleted folder forever.
            if e == MISSING {
                let removed = cache.pages.pop_front().expect("requested folder").id;
                cache.folders.remove(&removed);
                for v in cache.videos.values_mut() {
                    v.favorites.remove(&removed);
                }
                cache.prune();
                continue;
            }
            // Other folders can make progress on the next bounded refresh.
            cache.pages.rotate_left(1);
            return Err(e);
        }
    }
    Ok(())
}

const MISSING: &str = "视频或收藏夹已删除或不可用";
const EXPIRED: &str = "B 站登录已失效，请重新扫码登录";
const LIMITED: &str = "B 站暂时限制了本次读取，请稍后再试";

fn fetch(path: &str, cookie: &str) -> Result<Value> {
    // Requests are constructed exclusively from numeric ids and our constant API paths.
    if cookie.is_empty()
        || cookie.len() > 8192
        || !cookie
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b';' | b',' | b'"' | b'\\'))
    {
        return Err(EXPIRED.into());
    }
    let config = format!(
        "url = {}\nheader = {}\n",
        transport::quote(&format!("{API}{path}")),
        transport::quote(&format!("Cookie: SESSDATA={cookie}"))
    );
    let raw = transport::request(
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
        ],
        transport::Output::BodyAndStatus,
        4 * 1024 * 1024,
    )
    .map_err(|_| "读取 B 站失败，请检查网络后重试")?;
    let pos = raw
        .iter()
        .rposition(|b| *b == b'\n')
        .ok_or("B 站响应不完整")?;
    match &raw[pos + 1..] {
        b"200" => (),
        b"401" => return Err(EXPIRED.into()),
        b"403" => return Err("B 站未允许读取该内容，请核对账号权限".into()),
        b"404" => return Err(MISSING.into()),
        b"412" | b"429" => return Err(LIMITED.into()),
        _ => return Err("B 站服务暂时不可用，请稍后重试".into()),
    }
    let mut envelope: Value =
        serde_json::from_slice(&raw[..pos]).map_err(|_| "B 站返回了无法识别的内容")?;
    match envelope["code"].as_i64() {
        Some(0) => Ok(envelope["data"].take()),
        Some(-101) => Err(EXPIRED.into()),
        Some(-352 | -412 | -509) => Err(LIMITED.into()),
        Some(-404 | 62002) => Err(MISSING.into()),
        Some(-403 | -10403) => Err("当前 B 站账号没有访问权限".into()),
        Some(code) => Err(format!("B 站接口返回 {code}，请稍后重试")),
        _ => Err("B 站响应缺少状态码".into()),
    }
}

fn checked_account(
    session: Option<(String, String)>,
    expected: Option<&str>,
) -> Result<(String, String)> {
    let account = session.ok_or("请先扫码登录 B 站")?;
    if account.0.is_empty()
        || account.0.len() > 20
        || !account.0.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("B 站账号信息不完整，请重新登录".into());
    }
    if expected.is_some_and(|uid| uid != account.0) {
        return Err("B 站账号已切换，请重新读取收件箱".into());
    }
    Ok(account)
}

fn account(app: &AppHandle, expected: Option<&str>) -> Result<(String, String)> {
    checked_account(bili_account::account_session(app)?, expected)
}

fn cache_path(app: &AppHandle, uid: &str) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("bili-inbox")
        .join(format!("{uid}.json")))
}

fn load(path: &Path) -> Result<Cache> {
    match fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "本机 B 站收件箱数据无法读取".into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Cache::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn save(path: &Path, cache: &Cache) -> Result<()> {
    storage::atomic_write(
        path,
        &serde_json::to_string(cache).map_err(|e| e.to_string())?,
    )
}

fn writer(path: &Path) -> Result<fs::File> {
    fs::create_dir_all(path.parent().ok_or("无效的收件箱目录")?).map_err(|e| e.to_string())?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))
        .map_err(|e| e.to_string())?;
    file.try_lock()
        .map_err(|_| "另一个窗口正在更新收件箱，请稍后重试")?;
    Ok(file)
}

#[tauri::command]
pub fn bili_feed_state(app: AppHandle, expected_user_id: Option<String>) -> Result<Inbox> {
    let (uid, _) = account(&app, expected_user_id.as_deref())?;
    let view = load(&cache_path(&app, &uid)?)?.view();
    account(&app, Some(&uid))?;
    Ok(view)
}

#[tauri::command]
pub fn bili_feed_options(
    app: AppHandle,
    mentions: bool,
    favorites: bool,
    expected_user_id: Option<String>,
) -> Result<Inbox> {
    let (uid, _) = account(&app, expected_user_id.as_deref())?;
    let path = cache_path(&app, &uid)?;
    let _writer = writer(&path)?;
    let mut cache = load(&path)?;
    cache.mentions_on = mentions;
    cache.favorites_on = favorites;
    account(&app, Some(&uid))?;
    save(&path, &cache)?;
    Ok(cache.view())
}

fn update(
    cache: &mut Cache,
    uid: &str,
    now: u64,
    manual: bool,
    get: &mut impl FnMut(&str) -> Result<Value>,
) -> bool {
    let mentions = manual || cache.mentions_on;
    let favorites = manual || cache.favorites_on;
    if (!mentions && !favorites)
        || (now < cache.retry_after && cache.retry_after - now <= COOLDOWN)
        || (!manual && now >= cache.last_attempt && now - cache.last_attempt < COOLDOWN)
    {
        return false;
    }
    cache.notices.clear();
    cache.last_attempt = now;
    cache.retry_after = 0;

    // Favorites endpoints can return public-only results for an expired cookie.
    // Verify the identity before reconciling private folders against that list.
    let auth_error = match get("/x/web-interface/nav") {
        Ok(nav)
            if nav["isLogin"].as_bool() == Some(true)
                && number(&nav["mid"]).is_some_and(|mid| mid.to_string() == uid) =>
        {
            None
        }
        Ok(_) => Some(EXPIRED.to_owned()),
        Err(error) => Some(error),
    };
    if let Some(error) = auth_error {
        if error == LIMITED {
            cache.retry_after = now + COOLDOWN;
        }
        cache.notices.push(error);
        return true;
    }

    let mut stop = false;
    if mentions {
        match read_mentions(cache, get).and_then(|()| resolve_dynamics(cache, get)) {
            Ok(()) => cache.last_checked = Some(now),
            Err(e) => {
                if e == LIMITED {
                    cache.retry_after = now + COOLDOWN;
                }
                stop = e == EXPIRED || e == LIMITED;
                cache.notices.push(format!("@ 消息：{e}"));
            }
        }
    }
    if favorites && !stop {
        match read_favorites(cache, uid, now, manual, get) {
            Ok(()) => cache.last_checked = Some(now),
            Err(e) => {
                if e == LIMITED {
                    cache.retry_after = now + COOLDOWN;
                }
                cache.notices.push(format!("收藏夹：{e}"));
            }
        }
    }
    true
}

fn sync(app: &AppHandle, manual: bool, expected_user_id: Option<&str>) -> Result<Inbox> {
    let (uid, token) = account(app, expected_user_id)?;
    let path = cache_path(app, &uid)?;
    let _writer = writer(&path)?;
    let mut cache = load(&path)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_secs();
    let mut previous = None::<std::time::Instant>;
    let mut get = |p: &str| {
        if let Some(last) = previous {
            std::thread::sleep(Duration::from_millis(700).saturating_sub(last.elapsed()));
        }
        // A logout or an account switch also stops any remaining network reads.
        if account(app, Some(&uid))?.1 != token {
            return Err("B 站账号已切换".into());
        }
        previous = Some(std::time::Instant::now());
        fetch(p, &token)
    };
    let changed = update(&mut cache, &uid, now, manual, &mut get);
    if account(app, Some(&uid))?.1 != token {
        return Err("B 站账号已切换，请重新打开收件箱".into());
    }
    if changed {
        save(&path, &cache)?;
    }
    Ok(cache.view())
}

#[tauri::command]
pub async fn bili_feed_sync(
    app: AppHandle,
    manual: bool,
    expected_user_id: Option<String>,
) -> Result<Inbox> {
    tauri::async_runtime::spawn_blocking(move || sync(&app, manual, expected_user_id.as_deref()))
        .await
        .map_err(|_| "B 站收件箱同步中断".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const GAME: &str = "BV17x411w7KC";
    const MAP: &str = "BV1xx411c7mD";

    #[test]
    fn stale_view_cannot_read_or_write_the_new_accounts_inbox() {
        let saved = || Some(("123".to_string(), "value".to_string()));
        assert!(checked_account(saved(), Some("456")).is_err());
        assert!(checked_account(None, Some("123")).is_err());
        assert_eq!(checked_account(saved(), Some("123")).unwrap().0, "123");
        assert_eq!(checked_account(saved(), None).unwrap().0, "123");
    }

    #[test]
    fn signed_out_or_rate_limited_refresh_preserves_private_data_and_obeys_cooldown() {
        let mut cache = Cache::default();
        cache.folders.insert(
            1,
            Folder {
                name: "私密收藏".into(),
                ..Default::default()
            },
        );
        cache.record(GAME, "我的收藏", 5, Some(1));
        assert!(update(&mut cache, "7", 5000, true, &mut |p| {
            assert_eq!(p, "/x/web-interface/nav");
            Ok(json!({"isLogin": false, "mid": 0}))
        }));
        assert_eq!(cache.notices, [EXPIRED]);
        assert_eq!(cache.view().items.len(), 1);
        assert_eq!(cache.last_checked, None);
        assert!(!update(&mut cache, "7", 5001, false, &mut |_| panic!(
            "automatic cooldown"
        )));
        assert!(update(&mut cache, "7", 5002, true, &mut |p| {
            if p.ends_with("/nav") {
                return Ok(json!({"isLogin": true, "mid": "7"}));
            }
            assert!(p.contains("/at?"));
            Err(LIMITED.into())
        }));
        assert!(!update(&mut cache, "7", 5010, true, &mut |_| panic!(
            "manual rate-limit backoff"
        )));
        cache.mentions_on = false;
        cache.favorites_on = false;
        assert!(!update(&mut cache, "7", 7000, false, &mut |_| panic!(
            "sources disabled"
        )));
    }

    #[test]
    fn mention_video_accepts_video_canonical_ids_but_not_unrelated_hosts() {
        assert_eq!(aid_to_bv(170001).as_deref(), Some(GAME));
        assert_eq!(
            video_uri("https://www.bilibili.com/video/av170001?x=1")
                .and_then(mention_key)
                .as_deref(),
            Some(GAME)
        );
        assert_eq!(
            video_uri("bilibili://video/170001")
                .and_then(mention_key)
                .as_deref(),
            Some(GAME)
        );
        assert!(video_uri("https://unrelated.test/video/BV17x411w7KC").is_none());
        let msg = json!({"source_content":format!("教程 https://www.bilibili.com/video/{MAP}，另一个 https://www.bilibili.com/video/{GAME}。")});
        assert_eq!(mentioned_videos(&msg).len(), 2);
        assert!(mentioned_videos(&json!({"subject_id":"170001","business_id":9})).is_empty());
    }

    #[test]
    fn mentions_keep_selected_parts_separate_from_favorites_and_bad_parts_do_not_become_p1() {
        assert_eq!(
            mentioned_videos(&json!({
                "business_id":1, "subject_id":170001,
                "source_content":format!("https://www.bilibili.com/video/{GAME}?p=4 https://www.bilibili.com/video/{MAP}?p=2")
            })),
            BTreeSet::from([format!("{GAME}?p=4")])
        );
        for query in ["p=0", "p=", "p=2&p=3", "p=abc"] {
            assert!(mentioned_videos(&json!({
                "uri":format!("https://www.bilibili.com/video/{GAME}?{query}"),
                "native_uri":"bilibili://video/170001",
                "business_id":1, "subject_id":170001
            }))
            .is_empty());
        }
        let mut cache = Cache::default();
        cache.folders.entry(1).or_default();
        cache.record(GAME, "收藏", 2, Some(1));
        read_mentions(&mut cache, &mut |_| Ok(json!({
            "items":[
                {"id":3,"at_time":4,"item":{
                    "uri":format!("https://www.bilibili.com/video/{GAME}/"),
                    "native_uri":"bilibili://video/170001?p=02&share=1", "title":"分集"
                }},
                {"id":2,"at_time":3,"item":{
                    "source_content":format!("https://m.bilibili.com/video/{GAME}?p=3 https://www.bilibili.com/video/{MAP}"),
                    "title":"消息标题"
                }}
            ],
            "cursor":{"is_end":true}
        }))).unwrap();
        let restored: Cache = serde_json::from_slice(&serde_json::to_vec(&cache).unwrap()).unwrap();
        let view = restored.view();
        assert_eq!(view.items.len(), 4);
        assert_eq!(view.items[0].bvid, GAME);
        assert_eq!(
            view.items[0].url,
            format!("https://www.bilibili.com/video/{GAME}?p=2")
        );
        assert_eq!(view.items[0].sources, [MENTIONS]);
        assert!(view.items.iter().any(|v| v.url.ends_with("?p=3")));
        assert!(!view.items.iter().any(|v| v.title == "消息标题"));
        assert_eq!(view.items[3].folder_ids, ["1"]);
        assert!(!view.items[3].sources.iter().any(|s| s == MENTIONS));
    }

    #[test]
    fn mention_checkpoint_survives_failures_and_resolves_original_dynamic_video() {
        let mut cache = Cache::default();
        let page = |id: u64, next: u64, detail: Value| {
            json!({
                "items":[{"id":id, "at_time":id*10,"item":detail}],
                "cursor":{"is_end":false,"id":next,"time":next*10}
            })
        };
        let mut i = 0;
        read_mentions(&mut cache, &mut |path| {
            i += 1;
            match i {
                1 => Ok(page(
                    14,
                    13,
                    json!({"uri":format!("https://www.bilibili.com/video/{GAME}"),"title":"游戏"}),
                )),
                2 => {
                    assert!(path.contains("id=13&at_time=130"));
                    Ok(page(12, 11, json!({"uri":"https://t.bilibili.com/123"})))
                }
                _ => unreachable!(),
            }
        })
        .unwrap();
        assert_eq!(cache.mentions.previous_head, 0);
        assert!(cache.view().has_more);
        assert!(read_mentions(&mut cache, &mut |_| Err("网络中断".into())).is_err());
        let encoded = serde_json::to_vec(&cache).unwrap();
        let mut cache: Cache = serde_json::from_slice(&encoded).unwrap();
        read_mentions(&mut cache, &mut |path| {
            assert!(path.contains("id=11&at_time=110"));
            Ok(json!({"items":[],"cursor":{"is_end":true}}))
        })
        .unwrap();
        assert_eq!(cache.mentions.previous_head, 14);
        resolve_dynamics(&mut cache,&mut |p|{
            assert_eq!(p,"/x/polymer/web-dynamic/v1/detail?id=123");
            Ok(json!({"item":{"orig":{"modules":{"module_dynamic":{"major":{"archive":{"bvid":MAP,"title":"瓦片"}}}}}}}))
        }).unwrap();
        assert!(!cache.view().has_more);
        assert_eq!(cache.view().items.len(), 2);
        read_mentions(&mut cache, &mut |_| Ok(page(14, 13, json!({})))).unwrap();
        assert!(cache.mentions.cursor.is_none());
        cache.mentions.dynamics.push_back((99, 1));
        resolve_dynamics(&mut cache, &mut |_| Err(MISSING.into())).unwrap();
        assert!(!cache.view().has_more);
    }

    fn media(bv: &str, at: u64) -> Value {
        json!({"bvid":bv,"type":2,"title":bv,"fav_time":at})
    }

    #[test]
    fn inbox_exposes_empty_and_same_named_folders_with_exact_string_ids() {
        let mut cache = Cache::default();
        for id in [1, u64::MAX] {
            cache.folders.entry(id).or_default().name = "教程".into();
        }
        cache.record(GAME, "游戏", 50, Some(u64::MAX));
        let view = serde_json::to_value(cache.view()).unwrap();
        assert_eq!(
            view["folders"],
            json!([
                {"id":"1","name":"教程"},
                {"id":"18446744073709551615","name":"教程"}
            ])
        );
        assert_eq!(
            view["items"][0]["folderIds"],
            json!(["18446744073709551615"])
        );
    }

    #[test]
    fn favorites_share_a_video_and_reconcile_removed_and_renamed_folders() {
        let mut cache = Cache::default();
        cache.record(GAME, "游戏", 10, None);
        let mut paths = Vec::new();
        read_favorites(&mut cache,"42",1000,false,&mut |p|{
            paths.push(p.to_string());
            if p.contains("list-all") {
                assert!(p.contains("up_mid=42"));
                return Ok(json!({"list":[{"id":3,"title":"地图","media_count":2},{"id":4,"title":"教程","media_count":1}]}));
            }
            if p.contains("media_id=4") {return Ok(json!({"has_more":false,"medias":[media(GAME,50)]}));}
            if p.contains("pn=2") {return Ok(json!({"has_more":false,"medias":[media(MAP,20)]}));}
            Ok(json!({"has_more":true,"medias":[media(GAME,30),{"type":12}]}))
        }).unwrap();
        assert_eq!(paths.len(), 4);
        let view = cache.view();
        assert_eq!(view.items[0].bvid, GAME);
        assert_eq!(view.items[0].folder_ids, ["3", "4"]);
        assert_eq!(
            view.items[0].sources,
            [MENTIONS, "收藏夹 · 地图", "收藏夹 · 教程"]
        );
        assert_eq!(view.items[0].updated_at, 50);
        assert!(!view.has_more);
        read_favorites(&mut cache, "42", 1100, true, &mut |p| {
            if p.contains("list-all") {
                return Ok(json!({"list":[{"id":3,"title":"新地图","media_count":1}]}));
            }
            Ok(json!({"has_more":false,"medias":[media(MAP,20)]}))
        })
        .unwrap();
        let view = cache.view();
        assert_eq!(view.items[0].sources, ["收藏夹 · 新地图"]);
        assert_eq!(view.items[0].folder_ids, ["3"]);
        assert_eq!(view.items[1].sources, [MENTIONS]);
        assert!(view.items[1].folder_ids.is_empty());
    }

    #[test]
    fn favorites_retry_without_skipping_and_include_equal_timestamp_across_pages() {
        let mut cache = Cache::default();
        cache.folders.insert(
            3,
            Folder {
                name: "项目".into(),
                count: 2,
                newest: 20,
                fully_scanned: 100,
            },
        );
        let folder = json!({"list":[{"id":3,"title":"项目","media_count":3}]});
        begin_folders(&mut cache, "42", 101, false, &mut |_| Ok(folder.clone())).unwrap();
        assert!(favorite_page(&mut cache, 101, &mut |_| Err("断线".into())).is_err());
        assert_eq!(cache.pages[0].page, 1);
        favorite_page(&mut cache, 101, &mut |_| {
            Ok(json!({"has_more":true,"medias":[media(GAME,20)]}))
        })
        .unwrap();
        assert_eq!(cache.pages[0].page, 2);
        favorite_page(&mut cache, 101, &mut |_| {
            Ok(json!({"has_more":true,"medias":[media(MAP,20),media(GAME,19)]}))
        })
        .unwrap();
        assert!(cache.pages.is_empty());
        assert_eq!(cache.videos.len(), 2);
    }

    #[test]
    fn inbox_snapshot_is_account_scoped_and_prevents_two_writers() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("100.json");
        let second = dir.path().join("200.json");
        let guard = writer(&first).unwrap();
        assert!(writer(&first).is_err());
        assert!(writer(&second).is_ok());
        let mut cache = Cache::default();
        cache.record(GAME, "游戏", 10, None);
        cache.mentions_on = false;
        save(&first, &cache).unwrap();
        assert!(!load(&first).unwrap().mentions_on);
        assert!(load(&second).unwrap().view().items.is_empty());
        drop(guard);
        assert!(writer(&first).is_ok());
    }
}
