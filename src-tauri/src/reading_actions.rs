use super::*;

fn field(s: &str, max: usize, label: &str) -> Result<String> {
    let text = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() || text.chars().count() > max || text.chars().any(char::is_control) {
        return Err(format!("{label}不能为空且最多 {max} 字"));
    }
    Ok(text)
}

fn web_url(s: &str) -> Result<String> {
    if s.trim().is_empty() {
        return Ok(String::new());
    }
    let url = tauri::Url::parse(s.trim()).map_err(|_| "请输入有效的 HTTP 或 HTTPS 地址")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("请输入不含账号密码的 HTTP 或 HTTPS 地址".into());
    }
    Ok(url.to_string())
}

#[derive(Deserialize)]
pub struct ToolInput {
    name: String,
    description: String,
    url: String,
}

#[derive(Serialize, Deserialize, PartialEq)]
pub struct Source {
    id: String,
    title: String,
    url: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mentions: Vec<String>,
}

#[derive(Serialize, Deserialize, PartialEq)]
pub struct CatalogTool {
    name: String,
    description: String,
    url: String,
    sources: Vec<Source>,
}

fn catalog_path(w: &Workspace) -> Result<PathBuf> {
    Ok(w.config_path
        .parent()
        .ok_or("配置目录缺失")?
        .join("reading-tools.json"))
}

fn catalog(path: &Path) -> Result<Vec<CatalogTool>> {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("无法读取工具登记册：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn reading_catalog(state: State<AppState>) -> Result<Vec<CatalogTool>> {
    let w = lock(&state)?;
    catalog(&catalog_path(&w)?)
}

fn normalize_tool(tool: ToolInput) -> Result<ToolInput> {
    let description = if tool.description.trim().is_empty() {
        String::new()
    } else {
        field(&tool.description, 32000, "工具说明")?
    };
    Ok(ToolInput {
        name: field(&tool.name, 512, "工具名称")?,
        description,
        url: web_url(&tool.url)?,
    })
}

fn merge_tool(tools: &mut Vec<CatalogTool>, tool: ToolInput, source: Source) -> Result<()> {
    let ToolInput {
        name,
        description,
        url,
    } = normalize_tool(tool)?;
    let source = Source {
        id: field(&source.id, 512, "阅读记录标识")?,
        title: field(&source.title, 4096, "视频标题")?,
        url: web_url(&source.url)?,
        mentions: source
            .mentions
            .iter()
            .map(|m| field(m, 4096, "原始工具线索"))
            .collect::<Result<_>>()?,
    };
    // Prefer a URL match. For a name-only mention, merge it with the known tool.
    let existing = tools
        .iter()
        .position(|t| {
            t.sources.iter().any(|s| {
                s.id == source.id && s.mentions.iter().any(|m| source.mentions.contains(m))
            })
        })
        .or_else(|| tools.iter().position(|t| !url.is_empty() && t.url == url))
        .or_else(|| {
            tools.iter().position(|t| {
                t.name.to_lowercase() == name.to_lowercase() && (t.url.is_empty() || url.is_empty())
            })
        });
    if let Some(index) = existing {
        let t = &mut tools[index];
        if t.url.is_empty() {
            t.url = url;
        }
        if t.description.is_empty() {
            t.description = description;
        }
        if let Some(s) = t.sources.iter_mut().find(|s| s.id == source.id) {
            for mention in source.mentions {
                if !s.mentions.contains(&mention) {
                    s.mentions.push(mention);
                }
            }
        } else {
            t.sources.push(source);
        }
    } else {
        tools.push(CatalogTool {
            name,
            description,
            url,
            sources: vec![source],
        });
    }
    Ok(())
}

fn edit_catalog(
    path: &Path,
    update: impl FnOnce(&mut Vec<CatalogTool>) -> Result<()>,
) -> Result<Vec<CatalogTool>> {
    // The catalog can also be opened by a second desktop instance.
    let parent = path.parent().ok_or("配置目录缺失")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let writer = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))
        .map_err(|e| e.to_string())?;
    writer.lock().map_err(|e| e.to_string())?;
    let mut tools = catalog(path)?;
    update(&mut tools)?;
    atomic_write(
        path,
        &serde_json::to_string_pretty(&tools).map_err(|e| e.to_string())?,
    )?;
    Ok(tools)
}

fn register(path: &Path, tool: ToolInput, source: Source) -> Result<Vec<CatalogTool>> {
    edit_catalog(path, |tools| merge_tool(tools, tool, source))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum CatalogChange {
    Update { tool: ToolInput },
    Remove,
}

fn change_entry(
    path: &Path,
    expected: &CatalogTool,
    change: CatalogChange,
) -> Result<Vec<CatalogTool>> {
    edit_catalog(path, |tools| {
        let index = tools
            .iter()
            .position(|row| row == expected)
            .ok_or("该工具已在其他窗口更改或移除，请重新打开最新记录。")?;
        match change {
            CatalogChange::Remove => {
                tools.remove(index);
            }
            CatalogChange::Update { tool } => {
                let tool = normalize_tool(tool)?;
                let collision = tools.iter().enumerate().any(|(i, row)| {
                    i != index
                        && ((!tool.url.is_empty() && row.url == tool.url)
                            || (row.name.to_lowercase() == tool.name.to_lowercase()
                                && (row.url.is_empty() || tool.url.is_empty())))
                });
                if collision {
                    return Err("工具名称或网址与已有登记重复，请核对后再保存。".into());
                }
                let row = &mut tools[index];
                // Older catalogs used the displayed fields to recognize a video mention.
                for source in &mut row.sources {
                    if source.mentions.is_empty() {
                        source.mentions.push(row.name.to_lowercase());
                        if !row.url.is_empty() {
                            source.mentions.push(row.url.clone());
                        }
                    }
                }
                row.name = tool.name;
                row.description = tool.description;
                row.url = tool.url;
            }
        }
        Ok(())
    })
}

#[tauri::command]
pub fn change_catalog_tool(
    expected: CatalogTool,
    change: CatalogChange,
    state: State<AppState>,
) -> Result<Vec<CatalogTool>> {
    let w = lock(&state)?;
    change_entry(&catalog_path(&w)?, &expected, change)
}

pub(super) fn legacy_catalog_size(path: &Path) -> Result<usize> {
    Ok(catalog(path)?.len())
}

pub(super) fn import_catalog(from: &Path, workspace: &Workspace) -> Result<()> {
    let previous = catalog(from)?;
    if previous.is_empty() {
        return Ok(());
    }
    edit_catalog(&catalog_path(workspace)?, |tools| {
        for item in previous {
            for source in item.sources {
                let input = ToolInput {
                    name: item.name.clone(),
                    description: item.description.clone(),
                    url: item.url.clone(),
                };
                merge_tool(tools, input, source)?;
            }
        }
        Ok(())
    })?;
    Ok(())
}

#[tauri::command]
pub fn register_reading_tool(
    tool: ToolInput,
    source: Source,
    state: State<AppState>,
) -> Result<Vec<CatalogTool>> {
    let w = lock(&state)?;
    register(&catalog_path(&w)?, tool, source)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(name: &str, url: &str) -> ToolInput {
        ToolInput {
            name: name.into(),
            description: "瓦片编辑器".into(),
            url: url.into(),
        }
    }
    fn source(id: &str) -> Source {
        Source {
            id: id.into(),
            title: "绘制地图".into(),
            url: String::new(),
            mentions: vec!["tiled editor".into()],
        }
    }
    #[test]
    fn catalog_retains_sources_and_rejects_invalid_writes() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("tools.json");
        register(&path, tool("Tiled", ""), source("one")).unwrap();
        register(&path, tool("Tiled", "https://example.org"), source("one")).unwrap();
        register(
            &path,
            tool("Tiled editor", "https://example.org/"),
            source("two"),
        )
        .unwrap();
        assert!(register(&path, tool("link", "file:///c:/foo"), source("two")).is_err());
        let tools = catalog(&path).unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].url, "https://example.org/");
        assert_eq!(tools[0].sources.len(), 2);
        atomic_write(&path, "{broken").unwrap();
        assert!(register(&path, tool("Tiled", ""), source("three")).is_err());
        assert_eq!(read(&path).unwrap(), "{broken");
    }

    #[test]
    fn catalog_edits_preserve_mentions_reject_stale_rows_and_remove_only_one_tool() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("reading-tools.json");
        let mut older = source("first");
        older.mentions.clear();
        register(&path, tool("Tiled", ""), older).unwrap();
        register(
            &path,
            tool("Editor", "https://editor.example"),
            source("second"),
        )
        .unwrap();
        let initial = catalog(&path).unwrap();
        let update = |name, url| CatalogChange::Update {
            tool: tool(name, url),
        };
        assert!(change_entry(
            &path,
            &initial[0],
            update("Tiled", "https://editor.example/")
        )
        .is_err());
        assert!(change_entry(&path, &initial[0], update("Tiled", "file:///tmp/tool")).is_err());
        let revised = change_entry(
            &path,
            &initial[0],
            update("地图工具", "https://MAP.example"),
        )
        .unwrap();
        assert_eq!(revised[0].sources[0].id, "first");
        assert_eq!(revised[0].sources[0].mentions, vec!["tiled"]);
        assert_eq!(revised[0].url, "https://map.example/");
        assert!(change_entry(&path, &initial[0], CatalogChange::Remove).is_err());
        register(
            &path,
            tool("地图工具", "https://map.example"),
            source("third"),
        )
        .unwrap();
        assert!(change_entry(&path, &revised[0], CatalogChange::Remove).is_err());
        let current = catalog(&path).unwrap();
        let remaining = change_entry(&path, &current[0], CatalogChange::Remove).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].name, "Editor");
    }
}
