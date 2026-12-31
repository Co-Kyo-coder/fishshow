mod transport;
mod secrets;
mod storage;
mod project_skills;
mod project_upgrade;
mod legacy;
mod migration;
mod bili_reader;
mod bili_account;
mod bili_feed;
mod video_ai;
mod bili_discovery;
mod video_digest;
mod studio_voice;
mod studio_script;
mod title_filter;
mod video_media;
mod ai_settings;
mod screen_ocr;
mod vision;
mod reading_actions;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use storage::{atomic_write, read, safe_path, save_checked, valid_slug, Result};
use tauri::{Emitter, Manager, State};

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Settings {
    projects: Vec<String>,
}
struct Workspace {
    selected: Option<PathBuf>,
    watcher: Option<RecommendedWatcher>,
    settings: Settings,
    config_path: PathBuf,
}
struct AppState(Mutex<Workspace>);
fn lock<'a>(state: &'a State<'_, AppState>) -> Result<std::sync::MutexGuard<'a, Workspace>> {
    state.0.lock().map_err(|_| "工作区状态不可用".into())
}
fn project(w: &Workspace) -> Result<PathBuf> {
    w.selected.clone().ok_or("请先选择项目".into())
}
fn management_dir(project: &Path) -> PathBuf {
    let native = project.join(".fishshow");
    let previous = project.join(".showu");
    // An inaccessible directory or dangling link is not an absent native entry.
    if fs::symlink_metadata(&native).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        && previous.is_dir()
    {
        previous
    } else {
        native
    }
}
fn root(w: &Workspace) -> Result<PathBuf> {
    Ok(management_dir(&project(w)?))
}
fn settings_on_disk(path: &Path) -> Result<Settings> {
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).map_err(|_| "项目列表格式无效，请检查 settings.json".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(e.to_string()),
    }
}
fn update_projects(w: &mut Workspace, update: impl FnOnce(&mut Vec<String>)) -> Result<()> {
    fs::create_dir_all(w.config_path.parent().ok_or("缺少配置目录")?).map_err(|e| e.to_string())?;
    let writer = fs::OpenOptions::new().write(true).create(true).truncate(false)
        .open(w.config_path.with_extension("lock")).map_err(|e| e.to_string())?;
    writer.lock().map_err(|e| e.to_string())?;
    let mut settings = settings_on_disk(&w.config_path)?;
    let before = settings.projects.clone();
    update(&mut settings.projects);
    if settings.projects != before {
        atomic_write(&w.config_path, &serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?)?;
    }
    w.settings = settings;
    Ok(())
}

fn watch<R: tauri::Runtime>(w: &mut Workspace, app: tauri::AppHandle<R>) -> Result<()> {
    w.watcher = None;
    let dir = root(w)?;
    if !dir.exists() {
        return Ok(());
    }
    safe_path(&dir, "config.json")?;
    let project_id = project(w)?.to_string_lossy().to_string();
    let mut watcher =
        notify::recommended_watcher(move |event: notify::Result<notify::Event>| match event {
            Ok(e) if !matches!(e.kind, notify::EventKind::Access(_)) => {
                let _ = app.emit("fishshow-changed", &project_id);
            }
            Err(e) => {
                let _ = app.emit("fishshow-watch-error", e.to_string());
            }
            _ => (),
        })
        .map_err(|e| e.to_string())?;
    watcher
        .watch(&dir, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    w.watcher = Some(watcher);
    Ok(())
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Result<Settings> {
    let mut w = lock(&state)?;
    w.settings = settings_on_disk(&w.config_path)?;
    Ok(w.settings.clone())
}
#[derive(Serialize)]
struct ProjectSummary {
    brief: Option<String>,
    plans: Option<String>,
}
#[tauri::command]
fn project_summary(path: String, state: State<AppState>) -> Result<ProjectSummary> {
    if !lock(&state)?.settings.projects.contains(&path) {
        return Err("项目未登记".into());
    }
    let project = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    let root = management_dir(&project);
    let optional = |name: &str| -> Result<Option<String>> {
        let target = safe_path(&root, name)?;
        match fs::read_to_string(target) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    };
    let plans = if safe_path(&root, "plans.md")?.try_exists().map_err(|e| e.to_string())? {
        Some(storage::plan_indexes(&root)?.into_iter().map(|(_, text)| text).collect::<Vec<_>>().join("\n"))
    } else { None };
    Ok(ProjectSummary { brief: optional("brief.md")?, plans })
}
#[tauri::command]
fn select_project(path: String, state: State<AppState>, app: tauri::AppHandle) -> Result<String> {
    let dir = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    if !dir.is_dir() {
        return Err("请选择项目文件夹".into());
    }
    let mut w = lock(&state)?;
    safe_path(&management_dir(&dir), "config.json")?;
    let key = dir.to_string_lossy().to_string();
    update_projects(&mut w, |projects| {
        if !projects.contains(&key) { projects.push(key.clone()); }
    })?;
    w.selected = Some(dir.clone());
    watch(&mut w, app)?;
    Ok(key)
}
#[tauri::command]
fn remove_project(path: String, state: State<AppState>) -> Result<()> {
    let mut w = lock(&state)?;
    update_projects(&mut w, |projects| projects.retain(|p| p != &path))?;
    if w.selected
        .as_ref()
        .is_some_and(|p| p.to_string_lossy() == path)
    {
        w.selected = None;
        w.watcher = None;
    }
    Ok(())
}
#[tauri::command]
fn initialize_project(state: State<AppState>, app: tauri::AppHandle) -> Result<Vec<String>> {
    let mut w = lock(&state)?;
    let created = complete_files(&project(&w)?)?;
    watch(&mut w, app)?;
    Ok(created)
}

fn selected_project(workspace: &Workspace, path: &str) -> Result<PathBuf> {
    let selected = project(workspace)?;
    if selected.to_string_lossy() != path {
        return Err("所选项目已变化，请重新打开目标项目。".into());
    }
    Ok(selected)
}

#[tauri::command]
fn install_document_skill(path: String, state: State<AppState>) -> Result<project_skills::Installed> {
    let w = lock(&state)?;
    project_skills::install(&selected_project(&w, &path)?)
}

fn complete_files(project: &Path) -> Result<Vec<String>> {
    let dir = management_dir(project);
    let _writer = storage::project_writer(&dir)?;
    let folder_name = dir.file_name().and_then(|part| part.to_str()).ok_or("无效管理目录")?;
    let skill_prefix = if folder_name == ".showu" { "showu-" } else { "fishshow-" };
    let mut created = Vec::new();
    let folders = if folder_name == ".showu" {
        &["plans", "requirements"][..]
    } else {
        &["plans", "requirements", "notes"][..]
    };
    for folder in folders {
        safe_path(&dir, &format!("{folder}/check.md"))?;
        fs::create_dir_all(dir.join(folder)).map_err(|e| e.to_string())?;
    }
    for skill in project_skills::BUILTINS {
        if let Some(label) = project_skills::add_missing(&dir, skill)? {
            created.push(label);
        }
    }
    for (name, content) in [
        ("protocol.md", include_str!("../../docs/protocol.md")),
        ("brief.md", ""),
        (
            "plans.md",
            "# 计划登记\n\n| 计划 | 状态 | 任务文件 |\n| --- | --- | --- |\n",
        ),
        ("config.json", "{\n  \"schemaVersion\": 1\n}\n"),
        ("AGENTS.md", "# 项目协作规范\n\n一次性查找、解释或核对信息，直接答复，不登记模块需求、计划或任务，也不更新完成状态。若用户随后明确要求修改项目或长期遵守某项约定，只对新增的项目要求执行相应流程。\n\n开始或恢复工作时先读 .showu/brief.md（由用户维护）、.showu/plans.md、当前计划和相关模块需求，再核对代码。创建计划先执行 .showu/skills/showu-record-requirements/SKILL.md 的冲突检查，再按 .showu/skills/showu-create-plan/SKILL.md 登记计划。完成工作按 .showu/skills/showu-update-status/SKILL.md 更新状态、设计理由、验证证据与下一步。规模维护见 .showu/protocol.md；检查年度计划索引中的 active/paused，按模块代码入口定位，历史正文按需读取。\n"),
    ] {
        let (path, label) = if name == "AGENTS.md" {
            (safe_path(project, name)?, name.to_string())
        } else {
            (safe_path(&dir, name)?, format!("{folder_name}/{name}"))
        };
        let mut content = content.replace(".showu", folder_name).replace(".fishshow", folder_name)
            .replace("showu-", skill_prefix);
        if name == "AGENTS.md" {
            content = project_skills::with_optimizer_rule(&dir, &content);
        }
        if storage::create_missing(&path, &content)? {
            created.push(label);
        }
    }
    Ok(created)
}

#[derive(Serialize)]
struct ProjectListing {
    paths: Vec<String>,
    legacy: bool,
}

#[tauri::command]
fn list_files(state: State<AppState>) -> Result<ProjectListing> {
    let w = lock(&state)?;
    let dir = root(&w)?;
    Ok(ProjectListing {
        paths: storage::list_files(&dir)?,
        legacy: dir.ends_with(".showu"),
    })
}

fn upgrade_selected<R: tauri::Runtime>(
    workspace: &mut Workspace,
    app: tauri::AppHandle<R>,
    path: &str,
) -> Result<project_upgrade::UpgradeResult> {
    let selected = selected_project(workspace, path)?;
    let mut result = project_upgrade::upgrade(&selected)?;
    if let Err(e) = watch(workspace, app) {
        result.warn(format!("文件监听未启动，请重新打开项目。{e}"));
    }
    Ok(result)
}

#[tauri::command]
async fn upgrade_project(
    path: String,
    app: tauri::AppHandle,
) -> Result<project_upgrade::UpgradeResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut w = lock(&state)?;
        upgrade_selected(&mut w, app.clone(), &path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn read_file(path: String, state: State<AppState>) -> Result<String> {
    let w = lock(&state)?;
    read(&safe_path(&root(&w)?, &path)?)
}
#[tauri::command]
fn save_file(
    path: String,
    content: String,
    expected: Option<String>,
    state: State<AppState>,
) -> Result<()> {
    let w = lock(&state)?;
    let dir = root(&w)?;
    let target = safe_path(&dir, &path)?;
    let _writer = storage::project_writer(&dir)?;
    if path == "config.json" {
        storage::validate_config(&content)?;
    }
    save_checked(&target, &content, expected.as_deref())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewPlan {
    slug: String,
    title: String,
    purpose: String,
    source: String,
    code_read: String,
    modules: String,
    review: String,
    review_result: String,
    tasks: Vec<String>,
}
fn single_line(s: &str) -> bool {
    !s.trim().is_empty() && !s.contains(['\n', '\r', '|', '[', ']'])
}
#[tauri::command]
fn create_plan(plan: NewPlan, expected_index: String, state: State<AppState>) -> Result<String> {
    let workspace = lock(&state)?;
    let dir = root(&workspace)?;
    let _writer = storage::project_writer(&dir)?;
    create_plan_at(&dir, plan, expected_index)
}

fn create_plan_at(dir: &Path, plan: NewPlan, expected_index: String) -> Result<String> {
    if !valid_slug(&plan.slug) || !single_line(&plan.title) {
        return Err("计划标识或标题无效".into());
    }
    if plan.review_result != "clear" {
        return Err("需求检查未通过，停止创建计划".into());
    }
    if [
        &plan.purpose,
        &plan.source,
        &plan.code_read,
        &plan.modules,
        &plan.review,
    ]
    .iter()
    .any(|s| s.trim().is_empty())
        || plan.tasks.is_empty()
        || plan.tasks.iter().any(|s| !single_line(s))
    {
        return Err("请完整填写目的、来源、代码、模块、检查依据与任务".into());
    }
    let relative = format!("plans/{}.md", plan.slug);
    let path = safe_path(dir, &relative)?;
    let index = safe_path(dir, "plans.md")?;
    if read(&index)? != expected_index {
        return Err("计划索引已变更，请刷新后重试".into());
    }
    if path.exists() {
        return Err("计划标识已存在".into());
    }
    let tasks = plan
        .tasks
        .iter()
        .enumerate()
        .map(|(i, t)| format!("- [ ] T{} {}", i + 1, t.trim()))
        .collect::<Vec<_>>()
        .join("\n");
    let content = format!("# {}\n\nstatus: active\n\n## 目的与来源\n\n{}\n\n来源：{}\n\n## 代码现状与冲突检查\n\n已读代码：{}\n\n涉及模块：{}\n\n结论：无冲突（创建者核对）\n\n依据：{}\n\n## 任务\n\n{}\n\n## 设计理由\n\n待记录实现决策与原因。\n\n## 验证与完成证据\n\n尚未执行。\n\n## 下一步\n\n从第一个未完成任务开始。\n", plan.title, plan.purpose, plan.source, plan.code_read, plan.modules, plan.review, tasks);
    save_checked(&path, &content, None)?;
    let updated = format!(
        "{}\n| {} | active | [{}]({}) |\n",
        expected_index.trim_end(),
        plan.title,
        plan.slug,
        relative
    );
    if let Err(e) = save_checked(&index, &updated, Some(&expected_index)) {
        let _ = fs::remove_file(path);
        return Err(e);
    }
    Ok(relative)
}

#[tauri::command]
fn change_plan(
    path: String,
    expected: String,
    expected_index: String,
    status: String,
    state: State<AppState>,
) -> Result<()> {
    if !["active", "paused", "done", "cancelled", "archive"].contains(&status.as_str()) {
        return Err("无效状态".into());
    }
    let slug = path
        .strip_prefix("plans/")
        .and_then(|s| s.strip_suffix(".md"))
        .ok_or("不是计划文件")?;
    if !valid_slug(slug) {
        return Err("不是有效计划".into());
    }
    let w = lock(&state)?;
    let dir = root(&w)?;
    let target = safe_path(&dir, &path)?;
    let _writer = storage::project_writer(&dir)?;
    let (owner, _) = storage::plan_index_owner(&dir, &path)?;
    let index = safe_path(&dir, &owner)?;
    if read(&target)? != expected || read(&index)? != expected_index {
        return Err("文件已变更，请刷新后重试".into());
    }
    let link = format!("]({path})");
    let mut found = 0;
    let updated_index = expected_index
        .lines()
        .filter_map(|line| {
            if !line.contains(&link) {
                return Some(line.to_string());
            }
            found += 1;
            if status == "archive" {
                return None;
            }
            let mut cells: Vec<_> = line.split('|').map(str::to_string).collect();
            if cells.len() == 5 {
                cells[2] = format!(" {status} ");
            }
            Some(cells.join("|"))
        })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    if found != 1 {
        return Err("索引链接缺失或重复，请先修复 plans.md".into());
    }
    if status == "archive" {
        let archive = safe_path(&dir, &format!("plans/archive/{slug}.md"))?;
        if archive.exists() {
            return Err("同名归档已存在，请先处理".into());
        }
        save_checked(&archive, &expected, None)?;
        if let Err(e) = save_checked(&index, &updated_index, Some(&expected_index)) {
            let _ = fs::remove_file(&archive);
            return Err(e);
        }
        if let Err(e) = fs::remove_file(&target) {
            let rollback = atomic_write(&index, &expected_index);
            let _ = fs::remove_file(&archive);
            return Err(format!("归档失败：{e}；索引回滚：{rollback:?}"));
        }
    } else {
        let mut replaced = false;
        let updated = expected
            .lines()
            .map(|line| {
                if !replaced && line.starts_with("status: ") {
                    replaced = true;
                    format!("status: {status}")
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        if !replaced {
            return Err("计划缺少 status 行".into());
        }
        save_checked(&target, &updated, Some(&expected))?;
        if let Err(e) = save_checked(&index, &updated_index, Some(&expected_index)) {
            let _ = atomic_write(&target, &expected);
            return Err(e);
        }
    }
    Ok(())
}

#[tauri::command]
fn open_web(url: String) -> Result<()> {
    let target = tauri::Url::parse(&url).map_err(|_| "无效的网址")?;
    if !matches!(target.scheme(), "https" | "http") || !target.has_host()
        || !target.username().is_empty() || target.password().is_some() {
        return Err("只支持 HTTP 或 HTTPS 网页地址".into());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let file: Vec<u16> = target.as_str().encode_utf16().chain(Some(0)).collect();
        let opened = unsafe {
            ShellExecuteW(std::ptr::null_mut(), std::ptr::null(), file.as_ptr(),
                std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
        } as isize;
        if opened <= 32 { return Err(format!("无法打开默认浏览器（{opened}）")); }
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        std::process::Command::new(opener).arg(target.as_str()).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn video_migration_only() -> bool {
    std::env::args_os().any(|arg| arg == "--migrate-video-library")
}

#[tauri::command]
fn finish_video_migration(window: tauri::WebviewWindow, counts: Option<[u64; 4]>) {
    if window.label() != "main" || !video_migration_only() {
        return;
    }
    if let Some([videos, materials, readings, transcripts]) = counts {
        println!("videos={videos} materials={materials} readings={readings} transcripts={transcripts}");
        window.app_handle().exit(0);
    } else {
        eprintln!("Video library upgrade failed. Open FishShow to retry.");
        window.app_handle().exit(1);
    }
}

pub fn run() {
    let mut context = tauri::generate_context!();
    if video_migration_only() {
        let main = &mut context.config_mut().app.windows[0];
        main.visible = false;
        main.url = tauri::WebviewUrl::App("video-migration.html".into());
    }
    tauri::Builder::default()
        .manage(migration::NotebookTransfer::default())
        .manage(video_media::studio::Studio::default())
        .on_window_event(video_media::studio::window_event)
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_path = app.path().app_config_dir()?.join("settings.json");
            let settings = settings_on_disk(&config_path).unwrap_or_default();
            app.manage(AppState(Mutex::new(Workspace {
                selected: None,
                watcher: None,
                settings,
                config_path,
            })));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            finish_video_migration,
            open_web,
            legacy::legacy_request,
            bili_reader::read_bili_subtitles,
            bili_account::bili_account_status,
            bili_account::bili_qr_start,
            bili_account::bili_qr_poll,
            bili_account::bili_qr_cancel,
            bili_account::bili_logout,
            bili_feed::bili_feed_state,
            bili_feed::bili_feed_options,
            bili_feed::bili_feed_sync,
            video_ai::analyze_video,
            bili_discovery::search_bili_videos,
            bili_discovery::read_bili_context,
            bili_discovery::read_bili_tags,
            video_digest::summarize_video,
            studio_voice::studio_voices,
            studio_voice::studio_speak,
            studio_script::studio_script,
            title_filter::filter_video_titles,
            title_filter::match_video_tags,
            video_media::video_media,
            screen_ocr::screen_ocr,
            video_media::capture_recognition_frames,
            vision::recognize_image,
            video_media::transcribe_video,
            video_media::export::download_video,
            video_media::studio::studio_begin,
            video_media::studio::studio_audio,
            video_media::studio::studio_frame,
            video_media::studio::studio_finish,
            video_media::studio::studio_cancel,
            video_media::video_media_status,
            video_media::install::install_media_tools,
            ai_settings::get_ai_settings,
            ai_settings::save_ai_settings,
            ai_settings::get_vision_settings,
            ai_settings::save_vision_settings,
            migration::legacy_preview,
            migration::import_legacy_workspace,
            migration::open_legacy_notebook,
            migration::save_notebook_export,
            reading_actions::reading_catalog,
            reading_actions::register_reading_tool,
            reading_actions::change_catalog_tool,
            get_settings,
            project_summary,
            select_project,
            remove_project,
            initialize_project,
            install_document_skill,
            upgrade_project,
            list_files,
            read_file,
            save_file,
            create_plan,
            change_plan,
        ])
        .run(context)
        .expect("无法启动 FishShow");
}

#[cfg(test)]
mod tests;
