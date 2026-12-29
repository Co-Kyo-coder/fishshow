use super::*;
use std::{sync::mpsc, time::Duration};

#[derive(Default)]
pub struct NotebookTransfer(Mutex<Option<mpsc::Sender<Result<String>>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationPreview {
    projects: usize,
    tools: usize,
    notebook: bool,
}

fn old_config(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app.path().config_dir().map_err(|e| e.to_string())?.join("com.showu.desktop"))
}

fn old_settings(dir: &Path) -> Result<Settings> {
    match fs::read_to_string(dir.join("settings.json")) {
        Ok(raw) => serde_json::from_str(&raw).map_err(|_| "旧版项目列表格式无法读取".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(e.to_string()),
    }
}

// Only the Tauri application origin's IndexedDB is needed for the previous notebook.
const STORE: &str = "http_tauri.localhost_0.indexeddb.leveldb";
fn find_store(base: &Path) -> Option<PathBuf> {
    ["EBWebView/Default/IndexedDB", "Default/IndexedDB", ""].iter()
        .map(|part| base.join(part)).find(|dir| dir.join(STORE).is_dir())
}
fn notebook_folder(app: &tauri::AppHandle) -> Result<Option<PathBuf>> {
    let base = app.path().local_data_dir().map_err(|e| e.to_string())?.join("com.showu.desktop");
    Ok(find_store(&base))
}

#[tauri::command]
pub fn legacy_preview(app: tauri::AppHandle) -> Result<MigrationPreview> {
    let dir = old_config(&app)?;
    Ok(MigrationPreview {
        projects: old_settings(&dir)?.projects.len(),
        tools: reading_actions::legacy_catalog_size(&dir.join("reading-tools.json"))?,
        notebook: notebook_folder(&app)?.is_some(),
    })
}

#[derive(Serialize)]
pub struct Imported { added: usize, unavailable: usize }

#[tauri::command]
pub fn import_legacy_workspace(app: tauri::AppHandle, state: State<AppState>) -> Result<Imported> {
    let dir = old_config(&app)?;
    let previous = old_settings(&dir)?;
    let mut w = lock(&state)?;
    let mut candidates = Vec::new();
    let mut unavailable = 0;
    for project in previous.projects {
        match dunce::canonicalize(&project) {
            Ok(root) if root.is_dir() => {
                let key = root.to_string_lossy().to_string();
                candidates.push(key);
            }
            _ => unavailable += 1,
        }
    }
    reading_actions::import_catalog(&dir.join("reading-tools.json"), &w)?;
    let mut added = 0;
    update_projects(&mut w, |projects| {
        for key in candidates {
            if !projects.contains(&key) { projects.push(key); added += 1; }
        }
    })?;
    Ok(Imported { added, unavailable })
}

fn copy_store(from: &Path, to: &Path, remaining: &mut u64) -> Result<()> {
    let meta = fs::symlink_metadata(from).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 { return Err("旧笔记目录包含重解析点".into()); }
    }
    if meta.file_type().is_symlink() { return Err("旧笔记目录包含符号链接".into()); }
    if meta.is_dir() {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(from).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_name() != "LOCK" {
                copy_store(&entry.path(), &to.join(entry.file_name()), remaining)?;
            }
        }
    } else if meta.is_file() {
        *remaining = remaining.checked_sub(meta.len()).ok_or("旧笔记超过可一次迁移的大小")?;
        fs::copy(from, to).map_err(|e| format!("无法复制笔记快照，请先关闭旧版应用。{e}"))?;
    }
    Ok(())
}

fn notebook_snapshot(dir: &Path) -> Result<tempfile::TempDir> {
    #[cfg(windows)]
    let _guard = {
        use std::os::windows::fs::OpenOptionsExt;
        let marker = dir.join(STORE).join("LOCK");
        if marker.is_file() {
            Some(fs::OpenOptions::new().read(true).share_mode(0).open(marker)
                .map_err(|_| "旧版还在使用笔记，请关闭旧版后重试")?)
        } else { None }
    };
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dest = tmp.path().join("EBWebView/Default/IndexedDB");
    let mut remaining = 256 * 1024 * 1024;
    for store in [STORE, "http_tauri.localhost_0.indexeddb.blob"] {
        if dir.join(store).exists() { copy_store(&dir.join(store), &dest.join(store), &mut remaining)?; }
    }
    Ok(tmp)
}

#[tauri::command]
pub async fn open_legacy_notebook(app: tauri::AppHandle, profile: Option<String>) -> Result<String> {
    let dir = match profile {
        Some(path) => find_store(Path::new(&path)),
        None => notebook_folder(&app)?,
    }.ok_or("所选位置没有旧桌面版的笔记数据，可选择旧版应用的数据目录或 IndexedDB 目录")?;
    let snapshot = tauri::async_runtime::spawn_blocking(move || notebook_snapshot(&dir))
        .await.map_err(|e| e.to_string())??;
    let transfer = app.state::<NotebookTransfer>();
    let (sender, receiver) = mpsc::channel();
    {
        let mut active = transfer.0.lock().map_err(|_| "笔记迁移状态不可用")?;
        if active.is_some() { return Err("已有笔记正在迁移，请稍候".into()); }
        *active = Some(sender);
    }
    let window = tauri::WebviewWindowBuilder::new(&app, "legacy-notebook",
        tauri::WebviewUrl::App("legacy-notebook.html".into()))
        .data_directory(snapshot.path().to_path_buf()).visible(false).build();
    let result = match window {
        Ok(window) => {
            let result = tauri::async_runtime::spawn_blocking(move ||
                receiver.recv_timeout(Duration::from_secs(60)).map_err(|_| "旧笔记读取超时，可重试".to_string()))
                .await.map_err(|e| e.to_string()).and_then(|v| v).and_then(|v| v);
            let _ = window.destroy();
            result
        }
        Err(error) => Err(error.to_string()),
    };
    transfer.0.lock().map_err(|_| "笔记迁移状态不可用")?.take();
    result
}

#[tauri::command]
pub fn save_notebook_export(window: tauri::WebviewWindow, transfer: State<NotebookTransfer>,
    backup: Option<String>, error: Option<String>) -> Result<()> {
    if window.label() != "legacy-notebook" { return Err("不是笔记迁移窗口".into()); }
    let data = match backup {
        Some(value) if value.len() <= 64 * 1024 * 1024 => Ok(value),
        Some(_) => Err("笔记备份超过 64 MB".into()),
        None => Err(error.unwrap_or_else(|| "无法读取笔记".into())),
    };
    let active = transfer.0.lock().map_err(|_| "笔记迁移状态不可用")?;
    active.as_ref().ok_or("没有进行中的迁移")?.send(data).map_err(|_| "迁移已结束".into())
}
