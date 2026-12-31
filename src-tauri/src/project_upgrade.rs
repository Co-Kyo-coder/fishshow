use super::project_skills::{with_optimizer_rule, BUILTINS, OPTIMIZER};
use super::{atomic_write, complete_files, read, safe_path, save_checked, storage, Result};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Serialize)]
pub(super) struct UpgradeResult {
    pub copied: usize,
    pub warning: Option<String>,
}

impl UpgradeResult {
    pub fn warn(&mut self, message: String) {
        self.warning.get_or_insert_default().push_str(&message);
    }
}

fn require_absent(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
        Ok(_) => Err(format!("{} 已存在，无法覆盖或合并。", path.display())),
    }
}

#[derive(PartialEq)]
struct Entry {
    directory: bool,
    size: u64,
    modified: SystemTime,
}

// Include empty directories and attachments that aren't shown by the Markdown browser.
// ShowU and external editors don't take FishShow's write lock. Check again before publishing.
fn inventory(source: &Path) -> Result<BTreeMap<PathBuf, Entry>> {
    let mut files = BTreeMap::new();
    let mut pending = vec![source.to_owned()];
    while let Some(path) = pending.pop() {
        let relative = path.strip_prefix(source).map_err(|e| e.to_string())?;
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("{}：{e}", path.display()))?;
        if storage::is_link(&meta) || !(meta.is_file() || meta.is_dir()) {
            return Err(format!("不能升级链接或特殊文件：{}", path.display()));
        }
        if meta.is_dir() {
            for item in fs::read_dir(&path).map_err(|e| format!("{}：{e}", path.display()))? {
                pending.push(item.map_err(|e| e.to_string())?.path());
            }
        } else if relative.as_os_str().is_empty() {
            return Err(".showu 不是文件夹。".into());
        }
        files.insert(
            relative.to_owned(),
            Entry {
                directory: meta.is_dir(),
                size: meta.len(),
                modified: meta.modified().map_err(|e| e.to_string())?,
            },
        );
    }
    Ok(files)
}

// Only repair references in instructions. User statements, plan history and notes
// can legitimately discuss ShowU and must be copied verbatim.
fn update_paths(text: &str) -> String {
    let mut updated = String::new();
    let mut start = 0;
    let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.');
    for (i, token) in text.match_indices(".showu") {
        let end = i + token.len();
        if text[..i].ends_with(part) || text[end..].starts_with(part) {
            continue;
        }
        updated.push_str(&text[start..i]);
        updated.push_str(".fishshow");
        start = end;
    }
    updated.push_str(&text[start..]);
    for slash in ["/", "\\"] {
        let base = format!(".fishshow{slash}skills{slash}");
        for (skill, _) in BUILTINS {
            updated = updated.replace(
                &format!("{base}showu-{skill}{slash}"),
                &format!("{base}fishshow-{skill}{slash}"),
            );
        }
    }
    updated
}

fn update_guides(dir: &Path) -> Result<()> {
    let skills = dir.join("skills");
    for (skill, _) in BUILTINS {
        let previous = skills.join(format!("showu-{skill}"));
        let current = skills.join(format!("fishshow-{skill}"));
        if previous.try_exists().map_err(|e| e.to_string())? {
            require_absent(&current)?;
            fs::rename(previous, &current).map_err(|e| format!("无法更新技能 {skill}：{e}"))?;
        }
        let guide = current.join("SKILL.md");
        if guide.is_file() {
            let old = read(&guide)?;
            // The optimizer intentionally documents both directory names.
            let mut text = if skill == OPTIMIZER.0 {
                old.clone()
            } else {
                update_paths(&old)
            };
            for (name, _) in BUILTINS {
                text = text.replace(&format!("showu-{name}"), &format!("fishshow-{name}"));
            }
            if text != old {
                atomic_write(&guide, &text)?;
            }
        }
    }
    let protocol = dir.join("protocol.md");
    if protocol.is_file() {
        let old = read(&protocol)?;
        let mut updated = update_paths(&old);
        if old
            .trim_start_matches('\u{feff}')
            .starts_with("# ShowU 文件协议")
        {
            // Keep local additions even when upgrading a copy of the old bundled protocol.
            updated = format!(
                "{}\n\n---\n\n> 以下保留原 ShowU 约定，旧版专属功能仅供历史参考。\n\n{updated}",
                include_str!("../../docs/protocol.md").trim_end()
            );
        }
        if updated != old {
            atomic_write(&protocol, &updated)?;
        }
    }
    Ok(())
}

struct Instruction {
    name: &'static str,
    original: Option<String>,
    updated: String,
}

fn prepare_instructions(
    project: &Path,
    stage: &Path,
    result: &mut UpgradeResult,
) -> Result<Vec<Instruction>> {
    let mut changes = Vec::new();
    for name in ["AGENTS.md", "CLAUDE.md"] {
        let path = safe_path(project, name)?;
        let (original, updated) = if path.try_exists().map_err(|e| e.to_string())? {
            let old = read(&path).map_err(|e| format!("无法读取 {name}：{e}"))?;
            let mut updated = update_paths(&old);
            if name == "AGENTS.md" {
                updated = with_optimizer_rule(&stage.join(".fishshow"), &updated);
            }
            let normalized = updated.replace('\\', "/");
            if BUILTINS
                .iter()
                .any(|(skill, _)| normalized.contains(&format!("skills/showu-{skill}/")))
            {
                result.warn(format!(
                    "{name} 引用了管理目录外的 ShowU 技能，请核对这些技能中的旧路径。"
                ));
            }
            if updated == old {
                continue;
            }
            let backup = stage
                .join(".fishshow/upgrade-backup")
                .join(format!("{name}.bak"));
            require_absent(&backup)?;
            atomic_write(&backup, &old)?;
            (Some(old), updated)
        } else if name == "AGENTS.md" {
            (None, read(&stage.join(name))?)
        } else {
            continue;
        };
        changes.push(Instruction {
            name,
            original,
            updated,
        });
    }
    Ok(changes)
}

pub(super) fn upgrade(project: &Path) -> Result<UpgradeResult> {
    let source = project.join(".showu");
    let destination = project.join(".fishshow");
    require_absent(&destination)?;
    safe_path(&source, "config.json")?;
    if !source.is_dir() {
        return Err("项目中没有可升级的 .showu 目录。".into());
    }
    // Serialize even the first write from another FishShow window. Only clean up
    // the lock file if we created it, and only after the writer has been dropped.
    let lock = Path::new("write.lock");
    let _temporary_lock = match tempfile::Builder::new()
        .prefix(lock)
        .rand_bytes(0)
        .tempfile_in(&source)
    {
        Ok(file) => Some(file),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => None,
        Err(e) => return Err(format!("无法锁定 .showu：{e}")),
    };
    let _writer = storage::project_writer(&source)?;
    let before = inventory(&source)?;

    let stage = tempfile::Builder::new()
        .prefix(".fishshow-upgrade-")
        .tempdir_in(project)
        .map_err(|e| e.to_string())?;
    let dir = stage.path().join(".fishshow");
    let mut result = UpgradeResult {
        copied: 0,
        warning: None,
    };
    for (relative, entry) in &before {
        let target = dir.join(relative);
        if entry.directory {
            fs::create_dir(&target).map_err(|e| format!("{}：{e}", relative.display()))?;
        } else if relative != lock {
            let size = fs::copy(source.join(relative), &target)
                .map_err(|e| format!("无法复制 {}：{e}", relative.display()))?;
            if size != entry.size {
                return Err(format!("复制时文件发生变化：{}", relative.display()));
            }
            result.copied += 1;
            if relative.parent() == Some(Path::new("tool-inbox"))
                && relative.extension().is_some_and(|x| x == "md")
            {
                let old = read(&target)?;
                let updated = update_paths(&old);
                if updated != old {
                    atomic_write(&target, &updated)?;
                }
            }
        }
    }

    update_guides(&dir)?;
    complete_files(stage.path())?;
    storage::validate_config(&read(&dir.join("config.json"))?)?;
    storage::plan_indexes(&dir).map_err(|e| format!("请先检查 .showu 计划索引：{e}"))?;
    let instructions = prepare_instructions(project, stage.path(), &mut result)?;
    if inventory(&source)? != before {
        return Err("升级期间 .showu 已变化。请停止其他编辑，刷新项目后重试。".into());
    }
    require_absent(&destination)?;
    fs::rename(&dir, &destination).map_err(|e| format!("无法启用 .fishshow：{e}"))?;

    // After the directory switch, never report a failed migration or roll back over
    // new edits. A concurrently edited root instruction must be reconciled by hand.
    for change in instructions {
        let saved = safe_path(project, change.name)
            .and_then(|path| save_checked(&path, &change.updated, change.original.as_deref()));
        if let Err(e) = saved {
            result.warn(format!("请手动检查 {} 中的管理路径。{e} ", change.name));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instruction_paths_and_skill_links_change_without_overwriting_local_rules() {
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path();
        let old = project.join(".showu");
        let native = project.join(".fishshow");
        fs::create_dir(&old).unwrap();
        complete_files(project).unwrap();
        let original = read(&project.join("AGENTS.md")).unwrap();
        let extra = r"查 .showu\skills\showu-update-status\SKILL.md。保留 .showu-backups、com.showu.desktop、skills/showu-create-plan/SKILL.md。";
        atomic_write(&project.join("AGENTS.md"), &format!("{original}{extra}")).unwrap();
        atomic_write(
            &old.join("protocol.md"),
            "# ShowU 文件协议 v1\n本地约定 .showu/plans.md",
        )
        .unwrap();
        atomic_write(
            &old.join("tool-inbox/id.md"),
            "写入 .showu/tool-results/id.md",
        )
        .unwrap();
        atomic_write(&old.join("write.lock"), "old lock").unwrap();
        let before = inventory(&old).unwrap();
        let result = upgrade(project).unwrap();
        assert!(result.warning.unwrap().contains("管理目录外"));
        assert!(inventory(&old).unwrap() == before);
        assert_eq!(read(&native.join("write.lock")).unwrap(), "");
        assert!(native.join("notes").is_dir());
        assert_eq!(
            read(&native.join("upgrade-backup/AGENTS.md.bak")).unwrap(),
            format!("{original}{extra}")
        );
        let agents = read(&project.join("AGENTS.md")).unwrap();
        assert!(agents.contains(r".fishshow\skills\fishshow-update-status\SKILL.md"));
        assert!(
            agents.contains(".showu-backups、com.showu.desktop、skills/showu-create-plan/SKILL.md")
        );
        let protocol = read(&native.join("protocol.md")).unwrap();
        assert!(protocol.contains("本地约定 .fishshow/plans.md"));
        assert!(protocol.contains("notes/"));
        assert_eq!(
            read(&native.join("tool-inbox/id.md")).unwrap(),
            "写入 .fishshow/tool-results/id.md"
        );
        for (name, _) in BUILTINS {
            let relative = format!("skills/fishshow-{name}/SKILL.md");
            let text = read(&native.join(&relative)).unwrap();
            assert!(agents.contains(&relative));
            assert!(text.contains(&format!("name: fishshow-{name}")));
            if name == OPTIMIZER.0 {
                assert!(text.contains(".showu/") && text.contains(".fishshow/"));
                assert_eq!(agents.matches(&relative).count(), 1);
            } else {
                assert!(!text.contains(".showu"));
            }
            assert!(!text.contains("showu-"));
        }
    }

    #[test]
    fn malformed_inputs_and_collisions_leave_no_partial_project() {
        for (file, value) in [
            ("config.json", "invalid"),
            ("config.json", r#"{"schemaVersion":2}"#),
            ("plans.md", "[旧索引](plans/indexes/2020.md)"),
            ("skills/fishshow-create-plan/SKILL.md", "新旧技能重名"),
            ("upgrade-backup/AGENTS.md.bak", "旧备份"),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let project = tmp.path();
            let old = project.join(".showu");
            atomic_write(&old.join("skills/showu-create-plan/SKILL.md"), "旧技能").unwrap();
            atomic_write(&old.join(file), value).unwrap();
            atomic_write(&project.join("AGENTS.md"), "见 .showu/").unwrap();
            assert!(upgrade(project).is_err(), "{file}");
            assert_eq!(read(&old.join(file)).unwrap(), value);
            assert_eq!(read(&project.join("AGENTS.md")).unwrap(), "见 .showu/");
            assert!(!old.join("write.lock").exists());
            assert_eq!(fs::read_dir(project).unwrap().count(), 2);
        }
    }

    #[test]
    fn refuses_to_follow_directory_links() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir as link;

        let tmp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let old = tmp.path().join(".showu");
        fs::create_dir(&old).unwrap();
        let linked = link(outside.path(), old.join("requirements"));
        #[cfg(windows)]
        if linked
            .as_ref()
            .is_err_and(|e| e.raw_os_error() == Some(1314))
        {
            // Windows may require Developer Mode to create the test fixture.
            return;
        }
        linked.unwrap();
        assert!(upgrade(tmp.path()).err().unwrap().contains("链接"));
        assert!(!tmp.path().join(".fishshow").exists());
    }
}
