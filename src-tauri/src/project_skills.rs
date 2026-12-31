use super::{management_dir, read, safe_path, save_checked, storage, Result};
use serde::Serialize;
use std::path::Path;

pub const OPTIMIZER: (&str, &str) = (
    "optimize-docs",
    include_str!("../../skills/showu-optimize-docs/SKILL.md"),
);

pub const BUILTINS: [(&str, &str); 4] = [
    (
        "create-plan",
        include_str!("../../skills/showu-create-plan/SKILL.md"),
    ),
    (
        "record-requirements",
        include_str!("../../skills/showu-record-requirements/SKILL.md"),
    ),
    (
        "update-status",
        include_str!("../../skills/showu-update-status/SKILL.md"),
    ),
    OPTIMIZER,
];

fn prefix(dir: &Path) -> &'static str {
    if dir.ends_with(".showu") {
        "showu"
    } else {
        "fishshow"
    }
}

fn relative_path(dir: &Path, name: &str) -> String {
    format!("skills/{}-{name}/SKILL.md", prefix(dir))
}

pub fn add_missing(dir: &Path, (name, body): (&str, &str)) -> Result<Option<String>> {
    let path = relative_path(dir, name);
    let target = safe_path(dir, &path)?;
    let mut content = body.replace("showu-", &format!("{}-", prefix(dir)));
    // The portable optimizer describes which of the two directories to select.
    if name != OPTIMIZER.0 {
        content = content.replace(".showu", &format!(".{}", prefix(dir)));
    }
    let created = storage::create_missing(&target, &content)?;
    Ok(created.then(|| format!(".{}/{path}", prefix(dir))))
}

pub fn with_optimizer_rule(dir: &Path, original: &str) -> String {
    let skill = format!(".{}/{}", prefix(dir), relative_path(dir, OPTIMIZER.0));
    if original.lines().any(|line| {
        line.replace('\\', "/").contains(&skill)
            && line
                .replace(' ', "")
                .to_ascii_lowercase()
                .contains("优化showu文档结构")
    }) {
        return original.to_owned();
    }
    let newline = if original.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut updated = original.to_owned();
    if !updated.is_empty() {
        if !updated.ends_with('\n') {
            updated.push_str(newline);
        }
        updated.push_str(newline);
    }
    updated.push_str(&format!(
        "当用户说「优化 ShowU 文档结构」「优化showu文档结构」或要求检查、整理 FishShow 项目管理文档时，先读取 `{skill}` 并按技能指引执行。仅要求检查或建议时不改文件。{newline}"
    ));
    updated
}

#[derive(Serialize)]
pub struct Installed {
    pub created: bool,
    pub registered: bool,
}

pub fn install(project: &Path) -> Result<Installed> {
    let dir = management_dir(project);
    let config = safe_path(&dir, "config.json")?;
    if !config.is_file() || !safe_path(&dir, "plans.md")?.is_file() {
        return Err("请先初始化项目或补全管理文件。".into());
    }
    let _writer = storage::project_writer(&dir)?;
    storage::validate_config(&read(&config)?)?;
    let agents = safe_path(project, "AGENTS.md")?;
    let original = if agents.try_exists().map_err(|e| e.to_string())? {
        Some(read(&agents).map_err(|e| format!("无法读取 AGENTS.md：{e}"))?)
    } else {
        None
    };
    let updated = with_optimizer_rule(&dir, original.as_deref().unwrap_or_default());
    let created = add_missing(&dir, OPTIMIZER)?.is_some();
    let registered = original.as_ref() != Some(&updated);
    if registered {
        save_checked(&agents, &updated, original.as_deref())
            .map_err(|e| format!("技能文件已保留，AGENTS.md 未登记。请核对后重试。{e}"))?;
    }
    Ok(Installed {
        created,
        registered,
    })
}
