use super::*;

fn workspace() -> (tempfile::TempDir, tauri::App<tauri::test::MockRuntime>) {
    let dir = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_app();
    atomic_write(
        &dir.path().join(".fishshow/plans.md"),
        "# 计划\n\n| 计划 | 状态 | 任务文件 |\n| --- | --- | --- |\n",
    )
    .unwrap();
    app.manage(AppState(Mutex::new(Workspace {
        selected: Some(dir.path().to_path_buf()),
        watcher: None,
        settings: Settings::default(),
        config_path: dir.path().join("settings.json"),
    })));
    (dir, app)
}
fn plan() -> NewPlan {
    NewPlan {
        slug: "first-plan".into(),
        title: "保存文件".into(),
        purpose: "防止覆盖外部改动".into(),
        source: "用户指令".into(),
        code_read: "storage.rs".into(),
        modules: "core / CORE-001".into(),
        review: "同能力点诉求一致".into(),
        review_result: "clear".into(),
        tasks: vec!["验证保存".into()],
    }
}
#[test]
fn plan_creation_status_and_archive_preserve_history() {
    let (dir, app) = workspace();
    let root = dir.path().join(".fishshow");
    let index = read(&root.join("plans.md")).unwrap();
    let path = create_plan(plan(), index, app.state()).unwrap();
    let original = read(&root.join(&path)).unwrap();
    assert!(original.contains("- [ ] T1 验证保存"));
    let index = read(&root.join("plans.md")).unwrap();
    assert!(index.contains("[first-plan](plans/first-plan.md)"));
    change_plan(path.clone(), original, index, "paused".into(), app.state()).unwrap();
    let paused = read(&root.join(&path)).unwrap();
    assert!(paused.contains("status: paused"));
    let index = read(&root.join("plans.md")).unwrap();
    assert!(index.contains("| paused |"));
    change_plan(
        path.clone(),
        paused.clone(),
        index,
        "archive".into(),
        app.state(),
    )
    .unwrap();
    assert!(!root.join(path).exists());
    assert_eq!(
        read(&root.join("plans/archive/first-plan.md")).unwrap(),
        paused
    );
    assert!(!read(&root.join("plans.md")).unwrap().contains("first-plan"));
}
#[test]
fn unresolved_conflicts_and_stale_index_never_create_a_plan() {
    let (dir, app) = workspace();
    let root = dir.path().join(".fishshow");
    let index = read(&root.join("plans.md")).unwrap();
    let mut conflict = plan();
    conflict.review_result = "conflict".into();
    assert!(create_plan(conflict, index.clone(), app.state()).is_err());
    assert!(create_plan(plan(), "stale".into(), app.state()).is_err());
    assert!(!root.join("plans/first-plan.md").exists());
    assert_eq!(read(&root.join("plans.md")).unwrap(), index);
}

#[test]
fn concurrent_plan_creations_keep_the_index_and_files_together() {
    let (dir, _) = workspace();
    let project = dir.path();
    let root = project.join(".fishshow");
    let index = read(&root.join("plans.md")).unwrap();
    let ready = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let mut workers = Vec::new();
        for slug in ["first-plan", "second-plan"] {
            let ready = &ready;
            let index = index.clone();
            workers.push(scope.spawn(move || {
                let app = tauri::test::mock_app();
                app.manage(AppState(Mutex::new(Workspace {
                    selected: Some(project.to_owned()),
                    watcher: None,
                    settings: Settings::default(),
                    config_path: project.join("settings.json"),
                })));
                let mut input = plan();
                input.slug = slug.into();
                ready.wait();
                create_plan(input, index, app.state())
            }));
        }
        let created: Vec<_> = workers.into_iter().filter_map(|worker| worker.join().unwrap().ok()).collect();
        assert_eq!(created.len(), 1);
        assert_eq!(fs::read_dir(root.join("plans")).unwrap().count(), 1);
        assert!(root.join(&created[0]).is_file());
        assert!(read(&root.join("plans.md")).unwrap().contains(&created[0]));
    });
}
#[test]
fn stale_task_content_cannot_update_index_or_archive() {
    let (dir, app) = workspace();
    let root = dir.path().join(".fishshow");
    let path = create_plan(plan(), read(&root.join("plans.md")).unwrap(), app.state()).unwrap();
    let index = read(&root.join("plans.md")).unwrap();
    assert!(change_plan(
        path.clone(),
        "stale".into(),
        index.clone(),
        "archive".into(),
        app.state()
    )
    .is_err());
    assert!(root.join(path).exists());
    assert_eq!(read(&root.join("plans.md")).unwrap(), index);
}
#[test]
fn filesystem_watch_emits_changes_from_external_writers() {
    use tauri::Listener;
    let (dir, app) = workspace();
    let (send, recv) = std::sync::mpsc::channel();
    app.listen("fishshow-changed", move |event| {
        let _ = send.send(event.payload().to_string());
    });
    let state: State<AppState> = app.state();
    watch(&mut lock(&state).unwrap(), app.handle().clone()).unwrap();
    atomic_write(
        &dir.path().join(".fishshow/external.md"),
        "AI changed this file",
    )
    .unwrap();
    let payload = recv
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<String>(&payload).unwrap(),
        dir.path().to_string_lossy()
    );
}
#[test]
fn completion_preserves_existing_files_and_repairs_only_missing_ones() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let created = complete_files(root).unwrap();
    assert!(created.iter().any(|p| p == "AGENTS.md"));
    assert!(read(&root.join("AGENTS.md"))
        .unwrap()
        .contains(".fishshow/skills/fishshow-create-plan/SKILL.md"));
    assert!(root.join(".fishshow/skills/fishshow-create-plan/SKILL.md").is_file());
    fs::write(root.join("AGENTS.md"), "custom").unwrap();
    fs::write(root.join(".fishshow/brief.md"), "human").unwrap();
    fs::remove_file(root.join(".fishshow/config.json")).unwrap();
    assert_eq!(complete_files(root).unwrap(), vec![".fishshow/config.json"]);
    assert!(complete_files(root).unwrap().is_empty());
    assert_eq!(read(&root.join("AGENTS.md")).unwrap(), "custom");
    assert_eq!(read(&root.join(".fishshow/brief.md")).unwrap(), "human");
}

#[test]
fn historical_plan_reopen_updates_owning_index_and_preserves_main() {
    let (dir, app) = workspace();
    let root = dir.path().join(".fishshow");
    let main = "# Plans\n[2026](plans/indexes/2026.md)\n";
    let history = "| Old | done | [old](plans/old.md) |\n";
    let body = "# Old\nstatus: done\n- [x] T1 Done\n";
    atomic_write(&root.join("plans.md"), main).unwrap();
    atomic_write(&root.join("plans/indexes/2026.md"), history).unwrap();
    atomic_write(&root.join("plans/old.md"), body).unwrap();
    change_plan("plans/old.md".into(), body.into(), history.into(), "active".into(), app.state()).unwrap();
    assert_eq!(read(&root.join("plans.md")).unwrap(), main);
    assert!(read(&root.join("plans/indexes/2026.md")).unwrap().contains("| active |"));
    assert!(read(&root.join("plans/old.md")).unwrap().contains("status: active"));
    assert!(change_plan("plans/old.md".into(), body.into(), history.into(), "done".into(), app.state()).is_err());
}

#[test]
fn existing_projects_use_their_original_directory_and_templates() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join(".showu");
    fs::create_dir(&old).unwrap();
    fs::write(old.join("brief.md"), "已有项目简介").unwrap();
    complete_files(dir.path()).unwrap();
    assert_eq!(management_dir(dir.path()), old);
    assert_eq!(read(&old.join("brief.md")).unwrap(), "已有项目简介");
    assert!(!dir.path().join(".fishshow").exists());
    assert!(read(&old.join("protocol.md")).unwrap().contains("`.showu/`"));
    fs::create_dir(dir.path().join(".fishshow")).unwrap();
    assert_eq!(management_dir(dir.path()), dir.path().join(".fishshow"));
}

#[test]
fn separate_windows_merge_project_registrations() {
    let dir = tempfile::tempdir().unwrap();
    let workspace = || Workspace { selected: None, watcher: None, settings: Settings::default(),
        config_path: dir.path().join("settings.json") };
    let mut first = workspace();
    let mut second = workspace();
    update_projects(&mut first, |rows| rows.push("A".into())).unwrap();
    update_projects(&mut second, |rows| rows.push("B".into())).unwrap();
    update_projects(&mut first, |rows| rows.retain(|row| row != "A")).unwrap();
    assert_eq!(settings_on_disk(&first.config_path).unwrap().projects, ["B"]);
}
