use crate::{secrets, storage, video_ai};
use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::Path};
use tauri::{AppHandle, Manager};

const DEFAULT_ENDPOINT: &str = "http://127.0.0.1:11434/v1";

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
enum Service {
    Subtitle,
    Vision,
}
impl Service {
    fn name(self) -> &'static str {
        match self {
            Self::Subtitle => "subtitle-ai",
            Self::Vision => "vision-ai",
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VisionMode {
    #[default]
    Local,
    Manual,
    Auto,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
enum Slot {
    A,
    B,
}

impl Slot {
    fn name(self, service: Service) -> String {
        format!(
            "{}-{}",
            service.name(),
            if self == Self::A { "a" } else { "b" }
        )
    }
    fn next(active: Option<Self>) -> Self {
        if active == Some(Self::A) {
            Self::B
        } else {
            Self::A
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    mode: VisionMode,
    endpoint: String,
    model: String,
    slot: Option<Slot>,
    revision: u32,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    destination: String,
    key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicSettings {
    mode: VisionMode,
    endpoint: String,
    model: String,
    has_key: bool,
    configured: bool,
    revision: u32,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum KeyAction {
    Keep,
    Replace,
    Clear,
}

fn is_deepseek(endpoint: &str) -> bool {
    video_ai::endpoint_url(endpoint).is_ok_and(|url| url.host_str() == Some("api.deepseek.com"))
}

impl Stored {
    fn authorize_image(&self, manual_confirmed: bool) -> Result<(), String> {
        match self.mode {
            VisionMode::Local => Err("图片识别仅限本机，未发送截图。".into()),
            VisionMode::Manual if !manual_confirmed => Err("未确认发送本次截图。".into()),
            _ => Ok(()),
        }
    }

    fn public(&self) -> PublicSettings {
        PublicSettings {
            mode: self.mode,
            endpoint: self.endpoint.clone(),
            model: self.model.clone(),
            has_key: self.slot.is_some(),
            configured: !self.model.is_empty()
                && (self.slot.is_some() || !is_deepseek(&self.endpoint)),
            revision: self.revision,
        }
    }

    fn check_revision(&self, expected: Option<u32>) -> Result<(), String> {
        if expected.is_some_and(|r| r != self.revision) {
            return Err("AI 设置已在其他窗口修改，请重新读取设置。".into());
        }
        Ok(())
    }

    fn next(&self, endpoint: String, model: String, action: &KeyAction) -> Result<Self, String> {
        let endpoint = endpoint.trim();
        let model = model.trim();
        let destination = video_ai::endpoint_url(endpoint)?;
        video_ai::validate_model(model)?;
        let slot = match action {
            KeyAction::Clear => None,
            KeyAction::Replace => Some(Slot::next(self.slot)),
            KeyAction::Keep => {
                if self.slot.is_some() && video_ai::endpoint_url(&self.endpoint)? != destination {
                    return Err("接口地址已更改，请选择清空旧密钥或为新接口填写密钥。".into());
                }
                self.slot
            }
        };
        Ok(Self {
            mode: self.mode,
            endpoint: endpoint.to_owned(),
            model: model.to_owned(),
            slot,
            revision: self.revision.checked_add(1).ok_or("设置版本号已用尽")?,
        })
    }
}

fn read_stored(path: &Path) -> Result<Stored, String> {
    match fs::read(path) {
        Ok(content) => {
            serde_json::from_slice(&content).map_err(|_| "AI 配置文件损坏，无法读取".into())
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Stored {
            mode: VisionMode::Local,
            endpoint: DEFAULT_ENDPOINT.into(),
            model: String::new(),
            slot: None,
            revision: 0,
        }),
        Err(e) => Err(e.to_string()),
    }
}

fn with_settings<T>(
    app: &AppHandle,
    service: Service,
    op: impl FnOnce(&Path, Stored) -> Result<T, String>,
) -> Result<T, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{}.lock", service.name())))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;
    let file = dir.join(format!("{}.json", service.name()));
    let stored = read_stored(&file)?;
    op(&file, stored)
}

fn bound_key(raw: &str, endpoint: &str) -> Result<String, String> {
    let credential: Credential =
        serde_json::from_str(raw).map_err(|_| "保存的 API 密钥无法读取，请更换或清空密钥")?;
    if credential.destination != video_ai::endpoint_url(endpoint)?.as_str()
        || credential.key.is_empty()
    {
        return Err("保存的 API 密钥与当前接口不匹配，请重新配置密钥".into());
    }
    video_ai::validate_key(&credential.key)?;
    Ok(credential.key)
}

pub(crate) fn for_analysis(
    app: &AppHandle,
    expected_revision: Option<u32>,
) -> Result<(String, String, String), String> {
    load_model(app, Service::Subtitle, expected_revision, false)
}

pub(crate) fn for_vision(
    app: &AppHandle,
    expected_revision: u32,
    manual_confirmed: bool,
) -> Result<(String, String, String), String> {
    load_model(
        app,
        Service::Vision,
        Some(expected_revision),
        manual_confirmed,
    )
}

fn load_model(
    app: &AppHandle,
    service: Service,
    expected_revision: Option<u32>,
    manual_confirmed: bool,
) -> Result<(String, String, String), String> {
    with_settings(app, service, |_, stored| {
        stored.check_revision(expected_revision)?;
        if service == Service::Vision {
            stored.authorize_image(manual_confirmed)?;
        }
        if stored.slot.is_none() && is_deepseek(&stored.endpoint) {
            return Err("请在 AI 设置中添加 DeepSeek API 密钥。".into());
        }
        if stored.model.is_empty() {
            return Err("请先在 AI 设置中保存接口和模型。".into());
        }
        let key = match stored.slot {
            None => String::new(),
            Some(slot) => {
                let raw = secrets::load_secret(app, &slot.name(service))?
                    .ok_or("找不到已保存的 API 密钥，请更换或清空密钥")?;
                bound_key(&raw, &stored.endpoint)?
            }
        };
        Ok((stored.endpoint, stored.model, key))
    })
}

#[tauri::command]
pub(crate) async fn get_ai_settings(app: AppHandle) -> Result<PublicSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_settings(&app, Service::Subtitle, |_, s| Ok(s.public()))
    })
    .await
    .map_err(|_| "读取 AI 设置失败".to_string())?
}

#[tauri::command]
pub(crate) async fn get_vision_settings(app: AppHandle) -> Result<PublicSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_settings(&app, Service::Vision, |_, s| Ok(s.public()))
    })
    .await
    .map_err(|_| "读取图片识别设置失败".to_string())?
}

#[tauri::command]
pub(crate) async fn save_ai_settings(
    app: AppHandle,
    endpoint: String,
    model: String,
    key_action: KeyAction,
    api_key: Option<String>,
    expected_revision: Option<u32>,
) -> Result<PublicSettings, String> {
    save_settings(
        app,
        Service::Subtitle,
        endpoint,
        model,
        key_action,
        api_key,
        expected_revision,
        VisionMode::Local,
    )
    .await
}

#[tauri::command]
pub(crate) async fn save_vision_settings(
    app: AppHandle,
    endpoint: String,
    model: String,
    key_action: KeyAction,
    api_key: Option<String>,
    expected_revision: u32,
    mode: VisionMode,
    auto_confirmed: bool,
) -> Result<PublicSettings, String> {
    if mode == VisionMode::Auto && !auto_confirmed {
        return Err("请先确认允许自动发送截图。".into());
    }
    save_settings(
        app,
        Service::Vision,
        endpoint,
        model,
        key_action,
        api_key,
        Some(expected_revision),
        mode,
    )
    .await
}

async fn save_settings(
    app: AppHandle,
    service: Service,
    endpoint: String,
    model: String,
    key_action: KeyAction,
    api_key: Option<String>,
    expected_revision: Option<u32>,
    mode: VisionMode,
) -> Result<PublicSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_settings(&app, service, |path, old| {
            old.check_revision(expected_revision)?;
            let mut next = old.next(endpoint, model, &key_action)?;
            next.mode = mode;
            let json = serde_json::to_string(&next).map_err(|e| e.to_string())?;
            let key = api_key.as_deref().unwrap_or("").trim();
            if (key_action == KeyAction::Replace) == key.is_empty() {
                return Err("请在添加或更换密钥时填写新 API 密钥。".into());
            }
            if key_action == KeyAction::Replace {
                video_ai::validate_key(key)?;
                let credential = Credential {
                    destination: video_ai::endpoint_url(&next.endpoint)?.to_string(),
                    key: key.to_owned(),
                };
                // Stage a new encrypted slot before atomically switching the settings pointer.
                let staged = next.slot.ok_or("无法分配密钥存储位置")?.name(service);
                let value = serde_json::to_string(&credential).map_err(|_| "无法保存密钥")?;
                secrets::save_secret(&app, &staged, &value)?;
                if let Err(error) = storage::atomic_write(path, &json) {
                    let _ = secrets::remove_secret(&app, &staged);
                    return Err(error);
                }
            } else {
                storage::atomic_write(path, &json)?;
            }
            // Also remove any unused slot left by an interrupted previous save.
            for slot in [Slot::A, Slot::B] {
                if Some(slot) != next.slot {
                    secrets::remove_secret(&app, &slot.name(service))
                        .map_err(|_| "设置已保存，旧密钥文件清理失败。请重新读取并保存设置。")?;
                }
            }
            Ok(next.public())
        })
    })
    .await
    .map_err(|_| "保存 AI 设置失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vision_requires_opt_in_and_never_uses_the_subtitle_secret() {
        assert_eq!(Slot::A.name(Service::Subtitle), "subtitle-ai-a");
        assert_ne!(
            Slot::A.name(Service::Subtitle),
            Slot::A.name(Service::Vision)
        );
        let mut old: Stored = serde_json::from_str(
            r#"{"endpoint":"https://example.org","model":"old","slot":"A","revision":4}"#,
        )
        .unwrap();
        assert!(old.authorize_image(true).is_err());
        old.mode = VisionMode::Manual;
        assert!(old.authorize_image(false).is_err());
        assert!(old.authorize_image(true).is_ok());
        old.mode = VisionMode::Auto;
        assert!(old.authorize_image(false).is_ok());
        assert!(old.check_revision(Some(3)).is_err());
    }

    #[test]
    fn keys_are_bound_to_the_complete_normalized_destination() {
        let current = Stored {
            mode: VisionMode::Local,
            endpoint: "https://example.test/user1".into(),
            model: "test".into(),
            slot: Some(Slot::A),
            revision: 4,
        };
        let changed = "https://example.test/user2".to_string();
        assert!(current
            .next(changed.clone(), "new".into(), &KeyAction::Keep)
            .is_err());
        let next = current
            .next(changed.clone(), "new".into(), &KeyAction::Replace)
            .unwrap();
        assert_eq!(next.slot, Some(Slot::B));
        assert_eq!(next.revision, 5);
        assert!(next.check_revision(Some(4)).is_err());
        assert_eq!(
            current
                .next(changed, "new".into(), &KeyAction::Clear)
                .unwrap()
                .slot,
            None
        );
        let raw =
            r#"{"destination":"https://example.test/user1/chat/completions","key":"test-secret"}"#;
        assert_eq!(
            bound_key(raw, "https://example.test/user1/chat/completions/").unwrap(),
            "test-secret"
        );
        assert!(bound_key(raw, &next.endpoint).is_err());
        assert!(bound_key(raw, "https://other.test/user1").is_err());
        let public = serde_json::to_value(current.public()).unwrap();
        assert_eq!(public["hasKey"], true);
        assert!(public.get("key").is_none() && public.get("slot").is_none());
    }
}
