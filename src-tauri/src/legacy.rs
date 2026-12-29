use crate::transport::{self, quote, Error, Output};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;

const API: &str = "http://127.0.0.1:8000/api/v1";
const MAX_RESPONSE: usize = 8 * 1024 * 1024;

#[derive(Default)]
struct Session {
    token: String,
    csrf: String,
}
static SESSION: Mutex<Session> = Mutex::new(Session {
    token: String::new(),
    csrf: String::new(),
});

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(crate) enum LegacyOp {
    Status,
    Me,
    Login { username: String, password: String },
    Logout,
    Feed { query: String, offset: u32 },
}

#[derive(Debug, Serialize)]
pub(crate) struct Failure {
    status: u16,
    message: String,
}

fn failure(status: u16, text: &str) -> Failure {
    Failure {
        status,
        message: text.to_owned(),
    }
}

fn cookie<'a>(headers: &'a str, target: &str) -> Option<&'a str> {
    headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("set-cookie"))
        .filter_map(|(_, contents)| contents.trim().split(';').next()?.split_once('='))
        .find_map(|(name, value)| {
            (name == target
                && !value.is_empty()
                && value.len() <= 4096
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
            .then_some(value)
        })
}

fn fetch_config(config: &str) -> Result<Vec<u8>, Failure> {
    transport::request(
        config,
        &[
            "--noproxy",
            "*",
            "--proto",
            "=http",
            "--connect-timeout",
            "2",
            "--max-time",
            "12",
        ],
        Output::HeadersAndBody,
        MAX_RESPONSE,
    )
    .map_err(|error| {
        failure(
            0,
            match error {
                Error::SystemDirectory => "无法定位系统 curl。",
                Error::Start => "无法启动系统 curl。",
                Error::Read | Error::Write | Error::TooLarge => {
                    "旧视频库响应中断或过大，请缩小搜索范围。"
                }
                Error::Wait => "无法读取旧视频库响应。",
                Error::Exit(Some(7)) => "请先在本机启动原 FishingNet 视频服务，再点重新连接。",
                Error::Exit(Some(28)) => "旧视频库响应超时，请检查服务状态。",
                Error::Exit(_) => "连接旧视频库失败，请检查原 FishingNet 服务。",
            },
        )
    })
}

fn send(op: LegacyOp, api: &str, session: &Mutex<Session>) -> Result<Value, Failure> {
    let mut session = session.lock().map_err(|_| failure(0, "旧库会话不可用。"))?;
    let login = matches!(op, LegacyOp::Login { .. });
    let logout = matches!(op, LegacyOp::Logout);
    let (path, data) = match op {
        LegacyOp::Status => ("/auth/status".into(), None),
        LegacyOp::Me => ("/auth/me".into(), None),
        LegacyOp::Logout => ("/auth/logout".into(), Some(json!({}))),
        LegacyOp::Login { username, password } => {
            if username.is_empty()
                || username.chars().count() > 50
                || password.is_empty()
                || password.chars().count() > 200
            {
                return Err(failure(422, "请填写有效的旧库用户名和密码。"));
            }
            *session = Session::default();
            (
                "/auth/login".into(),
                Some(json!({"username":username,"password":password})),
            )
        }
        LegacyOp::Feed { query, offset } => {
            if query.chars().count() > 256 {
                return Err(failure(422, "搜索条件过长。"));
            }
            let mut url = tauri::Url::parse(api).unwrap();
            url.query_pairs_mut()
                .append_pair("q", &query)
                .append_pair("offset", &offset.to_string());
            (
                format!("/simple/feed?{}", url.query().unwrap_or_default()),
                None,
            )
        }
    };
    let mut config = format!("url = {}\n", quote(&format!("{api}{path}")));
    if !session.token.is_empty() {
        config.push_str(&format!(
            "header = \"Cookie: fn_session={}; fn_csrf={}\"\n",
            session.token, session.csrf
        ));
        if logout {
            config.push_str(&format!("header = \"X-CSRF-Token: {}\"\n", session.csrf));
        }
    }
    if logout {
        *session = Session::default();
    }
    if let Some(data) = data {
        config.push_str(&format!(
            "header = \"Content-Type: application/json\"\ndata-binary = {}\n",
            quote(&data.to_string())
        ));
    }
    let bytes = fetch_config(&config)?;
    let invalid = || failure(0, "本机 8000 端口没有返回预期的 FishingNet 响应。");
    let raw = std::str::from_utf8(&bytes).map_err(|_| invalid())?;
    let (headers, body) = raw.split_once("\r\n\r\n").ok_or_else(invalid)?;
    let status: u16 = headers
        .lines()
        .next()
        .and_then(|line| line.split_ascii_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .ok_or_else(invalid)?;
    if !(200..300).contains(&status) {
        if status == 401 {
            *session = Session::default();
        }
        return Err(failure(
            status,
            match status {
                401 => "请使用原 FishingNet 账号登录。",
                403 => "当前旧库账号无权读取此内容。",
                429 => "旧视频库请求过于频繁，请稍后再试。",
                _ => "读取旧视频库失败，请检查原服务。",
            },
        ));
    }
    let data: Value = serde_json::from_str(body).map_err(|_| invalid())?;
    if login {
        let token = cookie(headers, "fn_session").ok_or_else(invalid)?;
        let csrf = cookie(headers, "fn_csrf").ok_or_else(invalid)?;
        *session = Session {
            token: token.to_owned(),
            csrf: csrf.to_owned(),
        };
    }
    Ok(data)
}

#[tauri::command]
pub(crate) async fn legacy_request(request: LegacyOp) -> Result<Value, Failure> {
    tauri::async_runtime::spawn_blocking(move || send(request, API, &SESSION))
        .await
        .map_err(|_| failure(0, "旧库请求未完成。"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_feed_under_local_session_and_signs_out() {
        use std::{
            io::{BufRead, BufReader, Read, Write},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for expected in [
                "POST /api/v1/auth/login",
                "GET /api/v1/simple/feed?q=tile&offset=20",
                "POST /api/v1/auth/logout",
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&mut stream);
                let mut first = String::new();
                reader.read_line(&mut first).unwrap();
                assert!(first.starts_with(expected));
                let mut headers = std::collections::HashMap::new();
                for line in (&mut reader).lines() {
                    let line = line.unwrap();
                    if line.is_empty() {
                        break;
                    }
                    let (name, value) = line.split_once(':').unwrap();
                    headers.insert(name.to_ascii_lowercase(), value.trim().to_owned());
                }
                let n = headers
                    .get("content-length")
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(0);
                let mut data = vec![0; n];
                reader.read_exact(&mut data).unwrap();
                let (extra, response) = if expected.ends_with("/login") {
                    assert_eq!(
                        serde_json::from_slice::<Value>(&data).unwrap()["password"],
                        "合成账号测试"
                    );
                    ("Set-Cookie: fn_session=token123; HttpOnly\r\nSet-Cookie: fn_csrf=csrf456\r\n", "{}")
                } else {
                    assert!(headers["cookie"].contains("fn_session=token123"));
                    if expected.ends_with("/logout") {
                        assert_eq!(headers["x-csrf-token"], "csrf456");
                        ("", "{}")
                    } else {
                        ("", r#"{"items":[],"next_offset":null}"#)
                    }
                };
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{}Connection: close\r\n\r\n{}",response.len(),extra,response).unwrap();
            }
        });
        let session = Mutex::new(Session::default());
        send(
            LegacyOp::Login {
                username: "tester".into(),
                password: "合成账号测试".into(),
            },
            &base,
            &session,
        )
        .unwrap();
        let feed = send(
            LegacyOp::Feed {
                query: "tile".into(),
                offset: 20,
            },
            &base,
            &session,
        )
        .unwrap();
        assert_eq!(feed["items"], json!([]));
        send(LegacyOp::Logout, &base, &session).unwrap();
        assert!(session.lock().unwrap().token.is_empty());
        server.join().unwrap();
    }

    #[test]
    fn import_protocol_only_accepts_read_and_session_operations() {
        for op in ["setup", "import", "progress", "register_tool", "delete"] {
            assert!(serde_json::from_value::<LegacyOp>(json!({"op":op})).is_err());
        }
        let header =
            "Set-Cookie: fn_session=abc_-123; HttpOnly\r\nset-cookie: fn_csrf=hij-55; Path=/\r\n";
        assert_eq!(cookie(header, "fn_session"), Some("abc_-123"));
        assert_eq!(cookie(header, "fn_csrf"), Some("hij-55"));
        assert!(cookie("set-cookie: fn_session=unsafe value", "fn_session").is_none());
    }
}
