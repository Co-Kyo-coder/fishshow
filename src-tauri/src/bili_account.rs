use crate::{secrets, transport};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Url};

const GENERATE: &str = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
const POLL: &str = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const TTL: Duration = Duration::from_secs(180);
const POLL_INTERVAL: Duration = Duration::from_secs(2);
const SECRET: &str = "bilibili-account";
type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountStatus {
    logged_in: bool,
    user_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Challenge {
    id: String,
    url: String,
    expires_in: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Waiting,
    Scanned,
    Confirmed,
    Expired,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PollStatus {
    status: Phase,
    user_id: Option<String>,
}

impl PollStatus {
    fn at(status: Phase) -> Self {
        Self {
            status,
            user_id: None,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Account {
    uid: String,
    sessdata: String,
}

impl Account {
    fn valid(&self) -> bool {
        self.uid.parse::<u64>().is_ok_and(|uid| uid != 0)
            && self.uid.bytes().all(|b| b.is_ascii_digit())
            && !self.sessdata.is_empty()
            && self.sessdata.len() <= 4096
            && self
                .sessdata
                .bytes()
                .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b',' | b';' | b'\\'))
    }
}

pub(crate) fn account_session(app: &AppHandle) -> Result<Option<(String, String)>> {
    let Some(raw) = secrets::load_secret(app, SECRET)? else {
        return Ok(None);
    };
    let account: Account =
        serde_json::from_str(&raw).map_err(|_| "B 站登录信息损坏，请重新扫码")?;
    if !account.valid() {
        return Err("B 站登录信息无效，请重新扫码".into());
    }
    Ok(Some((account.uid, account.sessdata)))
}

pub(crate) fn session(app: &AppHandle) -> Result<Option<String>> {
    Ok(account_session(app)?.map(|(_, session)| session))
}

#[tauri::command]
pub(crate) fn bili_account_status(app: AppHandle) -> Result<AccountStatus> {
    let user_id = account_session(&app)?.map(|(uid, _)| uid);
    Ok(AccountStatus {
        logged_in: user_id.is_some(),
        user_id,
    })
}

struct Pending {
    id: String,
    key: String,
    expires: Instant,
    phase: Phase,
    last_poll: Option<Instant>,
}
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn pending() -> Result<MutexGuard<'static, Option<Pending>>> {
    PENDING
        .lock()
        .map_err(|_| "无法读取扫码状态，请重启 FishShow".into())
}

// Several app instances may share an account. This file only contains the public local
// flow id; the passport poll key stays in memory. Hold the OS lock while committing a login.
struct ActiveFlow(File);
impl ActiveFlow {
    fn open(path: &Path) -> Result<Self> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)
            .map_err(|_| "无法打开 B 站账号状态文件")?;
        file.lock().map_err(|_| "无法锁定 B 站账号状态文件")?;
        Ok(Self(file))
    }
    fn matches(&mut self, id: &str) -> Result<bool> {
        self.0.rewind().map_err(|_| "无法读取扫码状态")?;
        let mut bytes = Vec::new();
        (&mut self.0)
            .take(128)
            .read_to_end(&mut bytes)
            .map_err(|_| "无法读取扫码状态")?;
        Ok(!id.is_empty() && id.len() < 128 && bytes == id.as_bytes())
    }
    fn set(&mut self, id: &str) -> Result<()> {
        self.0
            .rewind()
            .and_then(|_| self.0.set_len(0))
            .and_then(|_| self.0.write_all(id.as_bytes()))
            .and_then(|_| self.0.sync_data())
            .map_err(|_| "无法保存扫码状态".into())
    }
}

fn state_path(app: &AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "无法定位账号目录")?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建账号目录")?;
    Ok(dir.join("bili-login-flow.lock"))
}

fn new_id() -> String {
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "{:x}-{time:x}-{:x}",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    )
}

fn fetch(url: &str) -> Result<Vec<u8>> {
    transport::request(
        &format!("url = {}\n", transport::quote(url)),
        &[
            "--proto",
            "=https",
            "--suppress-connect-headers",
            "--connect-timeout",
            "5",
            "--max-time",
            "15",
            "--header",
            "Accept: application/json",
            "--user-agent",
            "FishShow (desktop video reader)",
            "--referer",
            "https://passport.bilibili.com/",
        ],
        transport::Output::HeadersAndBody,
        128 * 1024,
    )
    .map_err(|_| "无法连接 B 站登录服务，请检查网络后再试".into())
}

// Extract cookies only from the final successful HTTPS response, never from a redirect.
fn response(mut raw: &[u8]) -> Result<(&str, Value)> {
    loop {
        let end = raw
            .windows(4)
            .position(|s| s == b"\r\n\r\n")
            .ok_or("登录服务响应格式异常")?;
        let headers = std::str::from_utf8(&raw[..end]).map_err(|_| "登录服务响应头无效")?;
        let status: u16 = headers
            .lines()
            .next()
            .and_then(|s| s.split_whitespace().nth(1))
            .and_then(|s| s.parse().ok())
            .ok_or("登录服务状态码缺失")?;
        raw = &raw[end + 4..];
        if (100..200).contains(&status) {
            continue;
        }
        if status != 200 {
            return Err(format!("B 站登录服务返回 HTTP {status}，请稍后重试"));
        }
        let payload: Value = serde_json::from_slice(raw).map_err(|_| "B 站未返回可读的登录信息")?;
        if payload["code"].as_i64() != Some(0) {
            return Err("B 站未接受此次登录请求，请稍后重试".into());
        }
        return Ok((headers, payload));
    }
}

fn valid_scan_target(url: &Url, key: &str) -> bool {
    // The passport API can return a mobile scan page on the account host.
    match url.host_str() {
        Some("passport.bilibili.com") => true,
        Some("account.bilibili.com") if url.path() == "/h5/account-h5/auth/scan-web" => {
            let mut keys = url.query_pairs().filter(|(name, _)| name == "qrcode_key");
            keys.next().is_some_and(|(_, value)| value == key) && keys.next().is_none()
        }
        _ => false,
    }
}

fn challenge_data(payload: &Value) -> Result<(String, String)> {
    let data = &payload["data"];
    let key = data["qrcode_key"].as_str().ok_or("B 站未返回二维码标识")?;
    let raw = data["url"].as_str().ok_or("B 站未返回二维码地址")?;
    let url = Url::parse(raw).map_err(|_| "B 站二维码地址无效")?;
    if key.is_empty()
        || key.len() > 256
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        || raw.len() > 2048
        || url.scheme() != "https"
        || !valid_scan_target(&url, key)
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("B 站没有返回有效的官方登录二维码".into());
    }
    Ok((key.into(), url.into()))
}

fn extract_cookie<'a>(headers: &'a str, wanted: &str) -> Option<&'a str> {
    headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("Set-Cookie"))
        .filter_map(|(_, v)| v.trim().split(';').next()?.split_once('='))
        .find_map(|(k, v)| (k == wanted && !v.is_empty()).then_some(v))
}

fn poll_data(headers: &str, payload: &Value) -> Result<(Phase, Option<Account>)> {
    match payload["data"]["code"].as_i64() {
        Some(86101) => Ok((Phase::Waiting, None)),
        Some(86090) => Ok((Phase::Scanned, None)),
        Some(86038) => Ok((Phase::Expired, None)),
        Some(0) => {
            let account = Account {
                uid: extract_cookie(headers, "DedeUserID")
                    .unwrap_or_default()
                    .into(),
                sessdata: extract_cookie(headers, "SESSDATA")
                    .unwrap_or_default()
                    .into(),
            };
            if !account.valid() {
                return Err("B 站已确认扫码，但登录信息不完整，请刷新二维码后重试".into());
            }
            Ok((Phase::Confirmed, Some(account)))
        }
        _ => Err("B 站返回未知的扫码状态，请刷新二维码后重试".into()),
    }
}

fn start(path: &Path) -> Result<Challenge> {
    let id = new_id();
    {
        let mut flow = ActiveFlow::open(path)?;
        flow.set(&id)?;
        *pending()? = None;
    }
    let raw = fetch(GENERATE)?;
    let (_, payload) = response(&raw)?;
    let (key, url) = challenge_data(&payload)?;
    let mut flow = ActiveFlow::open(path)?;
    if !flow.matches(&id)? {
        return Err("此次扫码已取消，请使用新的二维码".into());
    }
    *pending()? = Some(Pending {
        id: id.clone(),
        key,
        expires: Instant::now() + TTL,
        phase: Phase::Waiting,
        last_poll: None,
    });
    Ok(Challenge {
        id,
        url,
        expires_in: TTL.as_secs(),
    })
}

#[tauri::command]
pub(crate) async fn bili_qr_start(app: AppHandle) -> Result<Challenge> {
    tauri::async_runtime::spawn_blocking(move || start(&state_path(&app)?))
        .await
        .map_err(|_| "扫码登录请求未完成")?
}

fn fetch_poll(key: &str) -> Result<(Phase, Option<Account>)> {
    let mut url = Url::parse(POLL).expect("fixed Bilibili passport endpoint");
    url.query_pairs_mut().append_pair("qrcode_key", key);
    let raw = fetch(url.as_str())?;
    let (headers, payload) = response(&raw)?;
    poll_data(headers, &payload)
}

fn poll(app: &AppHandle, id: &str) -> Result<PollStatus> {
    let path = state_path(app)?;
    let key = {
        let mut flow = ActiveFlow::open(&path)?;
        let mut state = pending()?;
        let Some(p) = state.as_mut().filter(|p| p.id == id) else {
            return Ok(PollStatus::at(Phase::Expired));
        };
        if !flow.matches(id)? || Instant::now() >= p.expires {
            *state = None;
            return Ok(PollStatus::at(Phase::Expired));
        }
        if p.last_poll
            .is_some_and(|last| last.elapsed() < POLL_INTERVAL)
        {
            return Ok(PollStatus::at(p.phase));
        }
        p.last_poll = Some(Instant::now());
        p.key.clone()
    };
    let (phase, account) = fetch_poll(&key)?;
    let mut flow = ActiveFlow::open(&path)?;
    let mut state = pending()?;
    let active = state
        .as_mut()
        .filter(|p| p.id == id && Instant::now() < p.expires);
    let Some(p) = active else {
        return Ok(PollStatus::at(Phase::Expired));
    };
    if !flow.matches(id)? {
        *state = None;
        return Ok(PollStatus::at(Phase::Expired));
    }
    // Two views can poll the same challenge. A slower reply must not revert a scan.
    if phase == Phase::Waiting && p.phase == Phase::Scanned {
        return Ok(PollStatus::at(p.phase));
    }
    let mut result = PollStatus::at(phase);
    if let Some(account) = account {
        let value = serde_json::to_string(&account).map_err(|_| "无法保存 B 站账号")?;
        secrets::save_secret(app, SECRET, &value)?;
        result.user_id = Some(account.uid);
    }
    if matches!(phase, Phase::Confirmed | Phase::Expired) {
        flow.set("")?;
        *state = None;
    } else {
        p.phase = phase;
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn bili_qr_poll(app: AppHandle, id: String) -> Result<PollStatus> {
    tauri::async_runtime::spawn_blocking(move || poll(&app, &id))
        .await
        .map_err(|_| "扫码状态读取未完成")?
}

#[tauri::command]
pub(crate) fn bili_qr_cancel(app: AppHandle, id: String) -> Result<()> {
    let mut flow = ActiveFlow::open(&state_path(&app)?)?;
    if flow.matches(&id)? {
        flow.set("")?;
        *pending()? = None;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn bili_logout(app: AppHandle, expected_user_id: Option<String>) -> Result<()> {
    let mut flow = ActiveFlow::open(&state_path(&app)?)?;
    if let Some(expected) = expected_user_id {
        if account_session(&app)?.is_some_and(|(uid, _)| uid != expected) {
            return Err("账号已切换，请重新打开收件箱。".into());
        }
    }
    flow.set("")?;
    *pending()? = None;
    secrets::remove_secret(&app, SECRET)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    #[ignore = "联网烟测，匿名获取一次二维码并查询一次待扫码状态"]
    fn live_qr_waits_for_scan() -> Result<()> {
        let dir = tempfile::tempdir().unwrap();
        start(&dir.path().join("flow.lock"))?;
        let key = pending()?.take().ok_or("缺少扫码会话")?.key;
        let (phase, account) = fetch_poll(&key)?;
        assert_eq!(phase, Phase::Waiting);
        assert!(account.is_none());
        Ok(())
    }

    #[test]
    fn passport_responses_are_bounded_to_the_official_host_and_status() {
        let raw = b"HTTP/1.1 103 Early Hints\r\n\r\nHTTP/2 200\r\nContent-Type: application/json\r\n\r\n{\"code\":0,\"data\":{\"url\":\"https://passport.bilibili.com/h5-app/passport/login/scan?x=y\",\"qrcode_key\":\"key01\"}}";
        let (_, mut data) = response(raw).unwrap();
        assert!(challenge_data(&data).is_ok());
        data["data"]["url"] = json!("https://passport.bilibili.com.example/qr");
        assert!(challenge_data(&data).is_err());
        assert!(
            response(b"HTTP/1.1 302 Redirect\r\nLocation: https://example.com\r\n\r\n{}").is_err()
        );
    }

    #[test]
    fn account_scan_url_must_be_official_and_match_the_poll_key() {
        let scan = "https://account.bilibili.com/h5/account-h5/auth/scan-web";
        let url = format!("{scan}?navhide=1&callback=&qrcode_key=key01&from=web");
        let mut payload = json!({"data":{"url":url, "qrcode_key":"key01"}});
        assert_eq!(
            challenge_data(&payload).unwrap(),
            ("key01".into(), url.clone())
        );
        for invalid in [
            url.replace("https:", "http:"),
            url.replace("bilibili.com", "bilibili.com.example"),
            url.replace("bilibili.com", "bilibili.com:8443"),
            url.replace("account.bilibili.com", "user@account.bilibili.com"),
            url.replace("scan-web", "other"),
            url.replace("key01", "other"),
            format!("{url}&qrcode_key=other"),
            scan.to_string(),
        ] {
            payload["data"]["url"] = json!(invalid);
            assert!(challenge_data(&payload).is_err(), "{invalid}");
        }
    }

    #[test]
    fn qr_confirmation_uses_only_the_expected_native_account_fields() {
        for (code, phase) in [
            (86101, Phase::Waiting),
            (86090, Phase::Scanned),
            (86038, Phase::Expired),
        ] {
            let (actual, account) = poll_data("", &json!({"data":{"code":code}})).unwrap();
            assert_eq!(actual, phase);
            assert!(account.is_none());
        }
        let payload = json!({"data":{"code":0,"refresh_token":"unused","url":"unused"}});
        let headers = "HTTP/2 200\r\nset-cookie: SESSDATA=one%2Ctwo; HttpOnly\r\nSet-Cookie: bili_jct=unused; Secure\r\nSet-Cookie: DedeUserID=1001; Path=/";
        let (actual, account) = poll_data(headers, &payload).unwrap();
        assert_eq!(actual, Phase::Confirmed);
        let raw = serde_json::to_value(account.unwrap()).unwrap();
        assert_eq!(raw, json!({"uid":"1001","sessdata":"one%2Ctwo"}));
        assert!(poll_data("Set-Cookie: SESSDATA=one", &payload).is_err());
        assert!(poll_data("", &json!({"data":{"code":-1}})).is_err());
    }

    #[test]
    fn other_instances_can_invalidate_an_inflight_login() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("flow.lock");
        ActiveFlow::open(&path).unwrap().set("first").unwrap();
        assert!(ActiveFlow::open(&path).unwrap().matches("first").unwrap());
        ActiveFlow::open(&path).unwrap().set("second").unwrap();
        assert!(!ActiveFlow::open(&path).unwrap().matches("first").unwrap());
        ActiveFlow::open(&path).unwrap().set("").unwrap();
        assert!(!ActiveFlow::open(&path).unwrap().matches("second").unwrap());
    }
}
