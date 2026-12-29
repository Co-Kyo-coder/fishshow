use crate::{secrets, storage, video_ai};
use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::Path};
use tauri::{AppHandle, Manager};

const DEFAULT_ENDPOINT: &str = "http://127.0.0.1:11434/v1";

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
enum Slot {
    A,
    B,
}

impl Slot {
    fn name(self) -> &'static str {
        match self {
            Self::A => "subtitle-ai-a",
            Self::B => "subtitle-ai-b",
        }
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
    fn public(&self) -> PublicSettings {
        PublicSettings {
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
            return Err("字幕 AI 设置已在其他窗口修改，请重新读取设置。".into());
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
            serde_json::from_slice(&content).map_err(|_| "字幕 AI 配置文件损坏，无法读取".into())
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Stored {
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
    op: impl FnOnce(&Path, Stored) -> Result<T, String>,
) -> Result<T, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("subtitle-ai.lock"))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;
    let file = dir.join("subtitle-ai.json");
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
    with_settings(app, |_, stored| {
        stored.check_revision(expected_revision)?;
        if stored.slot.is_none() && is_deepseek(&stored.endpoint) {
            return Err("请在 AI 设置中添加 DeepSeek API 密钥。".into());
        }
        if stored.model.is_empty() {
            return Err("请先在字幕 AI 设置中保存接口和模型。".into());
        }
        let key = match stored.slot {
            None => String::new(),
            Some(slot) => {
                let raw = secrets::load_secret(app, slot.name())?
                    .ok_or("找不到已保存的 API 密钥，请更换或清空密钥")?;
                bound_key(&raw, &stored.endpoint)?
            }
        };
        Ok((stored.endpoint, stored.model, key))
    })
}

#[tauri::command]
pub(crate) async fn get_ai_settings(app: AppHandle) -> Result<PublicSettings, String> {
    tauri::async_runtime::spawn_blocking(move || with_settings(&app, |_, s| Ok(s.public())))
        .await
        .map_err(|_| "读取字幕 AI 设置失败".to_string())?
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
    tauri::async_runtime::spawn_blocking(move || {
        with_settings(&app, |path, old| {
            old.check_revision(expected_revision)?;
            let next = old.next(endpoint, model, &key_action)?;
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
                let staged = next.slot.ok_or("无法分配密钥存储位置")?.name();
                let value = serde_json::to_string(&credential).map_err(|_| "无法保存密钥")?;
                secrets::save_secret(&app, staged, &value)?;
                if let Err(error) = storage::atomic_write(path, &json) {
                    let _ = secrets::remove_secret(&app, staged);
                    return Err(error);
                }
            } else {
                storage::atomic_write(path, &json)?;
            }
            // Also remove any unused slot left by an interrupted previous save.
            for slot in [Slot::A, Slot::B] {
                if Some(slot) != next.slot {
                    secrets::remove_secret(&app, slot.name())
                        .map_err(|_| "设置已保存，旧密钥文件清理失败。请重新读取并保存设置。")?;
                }
            }
            Ok(next.public())
        })
    })
    .await
    .map_err(|_| "保存字幕 AI 设置失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_bound_to_the_complete_normalized_destination() {
        let current = Stored {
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
