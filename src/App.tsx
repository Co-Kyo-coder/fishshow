import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  NotebookPen,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clapperboard,
  FileText,
  Folder,
  FolderClosed,
  House,
  LayoutGrid,
  ListTree,
  Monitor,
  PanelTop,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { api, desktop, type ProjectListing } from "./api";
import { recordSnapshot } from "./editorHistory";
import { useBiliMonitor } from "./useBiliMonitor";
import { useSourceRead } from "./sourceReadQueue";
import { projectName, type Settings } from "./domain";
import {
  loadWorkspace,
  resolveDocumentLink,
  workspacePlans,
} from "./workspace";
import { Modal } from "./components/common";
import { Editor } from "./components/Editor";
import { PlanForm, ModuleForm } from "./components/PlanForms";
import {
  startDailyMonitor,
  snapshot as dailySnapshot,
  subscribe as observeDaily,
} from "./daily/engine";
import { VideoLibrary } from "./components/VideoLibrary";
import { ProjectPortfolio } from "./components/ProjectPortfolio";
import { ProjectRecords } from "./components/ProjectDesk";
import { ProjectOverview } from "./components/ProjectOverview";
import { DocumentSkill } from "./components/DocumentSkill";
import { LegacyWorkspaceImport } from "./components/LegacyWorkspaceImport";

type View = "home" | "overview" | "files" | "file" | "reading";
type Confirm = { message: string; resolve: (answer: boolean) => void };
const emptyListing: ProjectListing = { paths: [], legacy: false };

function ProjectFiles({
  paths,
  openFile,
  disabled,
  addModule,
  openRecords,
}: {
  paths: string[];
  openFile: (path: string) => void;
  disabled: boolean;
  addModule?: () => void;
  openRecords?: () => void;
}) {
  const [search, setSearch] = useState("");
  const visible = paths.filter((path) =>
    path.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const groups = new Map<string, string[]>();
  for (const path of visible) {
    const folder = path.slice(0, path.lastIndexOf("/") + 1) || "根目录";
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder)!.push(path);
  }
  return (
    <section>
      <header className="page-heading">
        <div>
          <h1>项目文件</h1>
          <p>项目简介、需求和执行计划保存在项目目录内。</p>
        </div>
        <div className="button-row">
          {openRecords && (
            <button
              className="button"
              disabled={disabled}
              onClick={openRecords}
            >
              <NotebookPen size={16} />
              记录与搜索
            </button>
          )}
          {addModule && (
            <button className="button" onClick={addModule}>
              <Plus size={15} />
              添加需求模块
            </button>
          )}
        </div>
      </header>
      <div className="section-toolbar">
        <h2>
          管理文件 <span className="section-count">{visible.length}</span>
        </h2>
        <label className="search-box">
          <Search size={15} />
          <input
            type="search"
            aria-label="筛选文件"
            placeholder="按名称或路径筛选"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      <div className="file-groups">
        {[...groups].map(([group, entries]) => (
          <details key={group} className="file-group card" open>
            <summary>
              <FolderClosed size={16} />
              {group}
              <small>{entries.length}</small>
            </summary>
            <div>
              {entries.map((path) => (
                <button
                  key={path}
                  title={path}
                  onClick={() => openFile(path)}
                  disabled={disabled}
                >
                  <FileText size={15} />
                  <span>{path.slice(path.lastIndexOf("/") + 1)}</span>
                  <ChevronRight size={14} />
                </button>
              ))}
            </div>
          </details>
        ))}
      </div>
      {!visible.length && (
        <div className="empty-panel">
          <ListTree size={24} />
          <h3>{search ? "没有匹配的文件" : "这个项目尚无管理文件"}</h3>
        </div>
      )}
    </section>
  );
}

function DailyActivity() {
  const daily = useSyncExternalStore(observeDaily, dailySnapshot);
  const progress = useSourceRead().progress || daily.progress;
  return progress ? (
    <span
      className="activity-dot"
      title={progress}
      aria-label={"正在处理视频 · " + progress}
    />
  ) : null;
}
export default function App() {
  useBiliMonitor();
  useEffect(startDailyMonitor, []);
  const [settings, setSettings] = useState<Settings>({ projects: [] });
  const [settingsLoading, setSettingsLoading] = useState(desktop);
  const [project, setProject] = useState("");
  const [{ paths, legacy }, setListing] = useState(emptyListing);
  const [docs, setDocs] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState<View>(() => {
    try {
      const last = localStorage.getItem("fishshow.last-area");
      if (last === "home" || last === "reading") return last;
    } catch {
      /* Optional preference. */
    }
    return "reading";
  });
  const [libraryKey, setLibraryKey] = useState(0);
  const [file, setFile] = useState("");
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [view, project, file]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [modal, setModal] = useState<
    "plan" | "module" | "records" | "skill" | null
  >(null);
  const selected = useRef("");
  const openedFile = useRef("");
  const generation = useRef(0);
  const dirtyRef = useRef(false);
  const working = useRef(false);
  dirtyRef.current = dirty;
  const ask = useCallback(
    (message: string) =>
      new Promise<boolean>((resolve) => {
        setConfirm((previous) => {
          previous?.resolve(false);
          return { message, resolve };
        });
      }),
    [],
  );
  const report = useCallback(
    (error: unknown) => setNotice({ error: true, text: String(error) }),
    [],
  );
  const refresh = useCallback(async () => {
    if (!selected.current) return;
    const token = ++generation.current;
    let listing: ProjectListing | undefined;
    try {
      listing = await api.files();
      const next = await loadWorkspace(
        listing.paths,
        api.read,
        openedFile.current,
      );
      if (token !== generation.current) return;
      setListing(listing);
      setDocs(next);
      setLoadError("");
    } catch (reason) {
      if (token !== generation.current) return;
      // Keep the file browser available so an inconsistent index can be repaired.
      if (listing) setListing(listing);
      setLoadError(String(reason));
      throw reason;
    }
  }, []);
  const run = async (operation: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await operation();
    } catch (reason) {
      report(reason);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!desktop) return;
    let current = true;
    api
      .settings()
      .then((row) => {
        if (current) setSettings(row);
      })
      .catch(report)
      .finally(() => {
        if (current) setSettingsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [report]);
  useEffect(() => {
    if (!desktop) return;
    let timeout: ReturnType<typeof setTimeout>;
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const install = (result: Promise<() => void>) => {
      void result
        .then((off) => {
          if (disposed) off();
          else unlisteners.push(off);
        })
        .catch(report);
    };
    install(
      listen<string>("fishshow-changed", (e) => {
        if (e.payload !== selected.current) return;
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          void refresh().catch((reason) => {
            // A write can trigger a second refresh with the same index warning.
            const text = String(reason);
            setNotice((current) =>
              current?.error && current.text.includes(text)
                ? current
                : { error: true, text },
            );
          });
        }, 300);
      }),
    );
    install(
      listen<string>("fishshow-watch-error", (e) =>
        report(`文件监听失败：${e.payload}`),
      ),
    );
    install(
      getCurrentWindow().onCloseRequested(async (event) => {
        const processing = !!dailySnapshot().progress;
        if (dirtyRef.current || processing) {
          event.preventDefault();
          if (
            await ask(
              (dirtyRef.current ? "有未保存的修改。" : "") +
                (processing
                  ? "视频任务仍在运行，退出会中断未完成的操作。"
                  : "") +
                "确定关闭？",
            )
          )
            await getCurrentWindow().destroy();
        }
      }),
    );
    return () => {
      disposed = true;
      clearTimeout(timeout);
      unlisteners.forEach((off) => off());
    };
  }, [ask, refresh, report]);
  const mayLeave = async () =>
    !dirtyRef.current || (await ask("有未保存的修改。确定放弃草稿并离开？"));
  const show = (next: View, path = "") => {
    openedFile.current = next === "file" ? path : "";
    setDirty(false);
    if (next === "reading" && view === "reading") setLibraryKey((n) => n + 1);
    try {
      localStorage.setItem(
        "fishshow.last-area",
        next === "reading" ? next : "home",
      );
    } catch {
      /* Optional preference. */
    }
    setView(next);
    setFile(path);
  };
  const openFile = async (path: string) => {
    const text = await api.read(path);
    // An older watcher refresh may have loaded only the previously open file.
    ++generation.current;
    setDocs((current) => ({ ...current, [path]: text }));
    show("file", path);
  };
  const navigate = async (next: View, path = "") => {
    if (
      working.current ||
      (next === view && path === file && next !== "reading") ||
      !(await mayLeave())
    )
      return;
    await run(async () => {
      if (next === "file") await openFile(path);
      else show(next);
    });
  };
  const select = async (path: string, targetFile?: string) => {
    if (working.current || !(await mayLeave())) return;
    await run(async () => {
      ++generation.current;
      const canonical = await api.select(path);
      selected.current = canonical;
      setProject(canonical);
      try {
        const key = "fishshow.project.recent";
        const recent: unknown = JSON.parse(localStorage.getItem(key) || "[]");
        const paths = Array.isArray(recent)
          ? recent.filter((p) => typeof p === "string" && p !== canonical)
          : [];
        localStorage.setItem(
          key,
          JSON.stringify([canonical, ...paths].slice(0, 50)),
        );
      } catch {
        /* Recent projects are optional. */
      }
      setListing(emptyListing);
      setDocs({});
      setLoadError("");
      show("overview");
      setSettings(await api.settings());
      await refresh();
      if (targetFile) await openFile(targetFile);
    });
  };
  const add = async () => {
    if (!desktop || working.current) return;
    try {
      const path = await open({
        directory: true,
        multiple: false,
        title: "选择项目根目录",
      });
      if (path) await select(path);
    } catch (reason) {
      report(reason);
    }
  };
  const complete = () =>
    run(async () => {
      const created = await api.initialize();
      await refresh();
      setNotice({
        error: false,
        text: created.length
          ? `已补全 ${created.length} 项管理文件。`
          : "管理文件已齐全。",
      });
    });
  const refreshAfterChange = async (text: string, warning?: string | null) => {
    const warnings = warning ? [warning] : [];
    await refresh().catch((reason) => warnings.push(`刷新失败，${reason}`));
    setNotice({
      error: warnings.length > 0,
      text: [text, ...warnings].join("\n"),
    });
  };
  const upgrade = () =>
    run(async () => {
      const confirmed = await ask(
        `升级项目「${projectName(project)}」？请先停止在旧版 ShowU 中编辑此项目。\n\n` +
          "将 .showu 复制到 .fishshow 并补全管理文件。原 .showu 会保留为备份。升级后只使用 .fishshow，两个目录不会同步。\n\n" +
          "更新根目录 AGENTS.md 和 CLAUDE.md 中的相关路径，并在 AGENTS.md 登记文档优化技能。改动前会把原文件备份到 .fishshow/upgrade-backup/。若缺少 AGENTS.md，将新建一份。",
      );
      if (!confirmed || selected.current !== project) return;
      const { copied, warning } = await api.upgrade(project);
      setListing(emptyListing);
      await refreshAfterChange(
        `已升级到 FishShow。已复制 ${copied} 个文件到 .fishshow，原 .showu 已保留。`,
        warning,
      );
    });
  // A broken index may be exactly why a project needs the optimizer.
  const canInstallSkill =
    paths.includes("plans.md") && paths.includes("config.json");
  const installDocumentSkill = () =>
    run(async () => {
      if (selected.current !== project || !canInstallSkill) return;
      const { created, registered } = await api.installDocumentSkill(project);
      const status = created ? "已安装文档优化技能。" : "文档优化技能已就绪。";
      await refreshAfterChange(
        status +
          (registered
            ? "已在 AGENTS.md 登记触发语。"
            : "AGENTS.md 已有触发语，无需重复登记。"),
      );
    });
  const remove = async () => {
    if (!(await ask("从 FishShow 项目列表移除此项目？磁盘上的文件会保留。")))
      return;
    await run(async () => {
      await api.remove(project);
      ++generation.current;
      selected.current = "";
      setProject("");
      show("home");
      setDocs({});
      setListing(emptyListing);
      setSettings(await api.settings());
    });
  };
  const finishNewFile = async (path: string) => {
    await refresh();
    await openFile(path);
    setModal(null);
  };
  const parsed = useMemo(() => {
    try {
      return { plans: workspacePlans(docs), error: "" };
    } catch (reason) {
      return { plans: [], error: String(reason) };
    }
  }, [docs]);
  const { plans } = parsed;
  const overviewError = loadError || parsed.error;
  const initialized = "plans.md" in docs && "config.json" in docs;
  const reading = view === "reading";
  const inProject = view === "overview" || view === "file" || view === "files";
  const answer = (value: boolean) => {
    confirm?.resolve(value);
    setConfirm(null);
  };
  return (
    <div className="studio">
      <header className="studio-header">
        <div className="studio-bar">
          <div className="studio-brand">
            <svg
              width="40"
              height="32"
              viewBox="0 0 40 32"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M0 4 10 14 22 2H26L40 16 26 30H22L10 18 0 28ZM25 11V16H30V11Z"
              />
            </svg>
            <strong>FishShow</strong>
          </div>
          <nav className="mode-nav" aria-label="主导航">
            <button
              aria-label="视频知识"
              aria-current={view === "reading" ? "page" : undefined}
              onClick={() => void navigate("reading")}
            >
              <Clapperboard size={17} />
              视频知识
              <DailyActivity />
            </button>
            <button
              aria-current={!reading ? "page" : undefined}
              onClick={() => void navigate("home")}
            >
              <LayoutGrid size={16} />
              项目管理
            </button>
          </nav>
          <span className={dirty ? "studio-state dirty" : "studio-state"}>
            {dirty ? (
              <>
                <CircleDot size={14} />
                未保存
              </>
            ) : (
              <>
                <Monitor size={14} />
                {desktop ? "本地工作区" : "浏览器预览"}
              </>
            )}
          </span>
        </div>
      </header>
      <div className={reading ? "studio-body reading-mode" : "studio-body"}>
        {!reading && (
          <aside className="workspace-sidebar">
            <div className="nav-heading">工作区</div>
            <nav aria-label="项目管理导航">
              <button
                className={
                  view === "home" ? "workspace-link current" : "workspace-link"
                }
                onClick={() => void navigate("home")}
              >
                <House size={16} />
                所有项目
                <span aria-hidden="true">{settings.projects.length}</span>
              </button>
            </nav>
            <div className="side-separator" />
            <label className="nav-heading" htmlFor="project-select">
              当前项目
            </label>
            <div className="project-switch">
              <Folder size={15} />
              <select
                id="project-select"
                aria-label="当前项目"
                value={project}
                disabled={busy || !settings.projects.length}
                onChange={(e) => void select(e.target.value)}
              >
                <option value="" disabled>
                  选择项目
                </option>
                {settings.projects.map((p) => (
                  <option key={p} value={p}>
                    {projectName(p)}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} />
            </div>
            {project && (
              <nav aria-label="当前项目页面">
                <button
                  className={
                    view === "overview"
                      ? "workspace-link current"
                      : "workspace-link"
                  }
                  onClick={() => void navigate("overview")}
                >
                  <PanelTop size={15} />
                  项目总览
                </button>
                <button
                  className={
                    view === "files" || view === "file"
                      ? "workspace-link current"
                      : "workspace-link"
                  }
                  onClick={() => void navigate("files")}
                >
                  <ListTree size={16} />
                  项目文件
                </button>
              </nav>
            )}
            {desktop && (
              <div className="legacy-import">
                <LegacyWorkspaceImport
                  onImported={async () => setSettings(await api.settings())}
                />
              </div>
            )}
          </aside>
        )}
        <main
          ref={main}
          className="studio-main"
          key={reading ? view : "projects"}
        >
          <div className="studio-page">
            {notice && (
              <div
                className={`notice ${notice.error ? "error" : "success"}`}
                role={notice.error ? "alert" : "status"}
              >
                {notice.text}
                <button
                  className="icon-button"
                  aria-label="关闭提示"
                  onClick={() => setNotice(null)}
                >
                  <X size={15} />
                </button>
              </div>
            )}
            {!desktop && !reading && (
              <div className="notice info">
                <Monitor size={17} />
                桌面版可打开本地项目。浏览器预览支持导入字幕和整理笔记。
              </div>
            )}
            {inProject && (
              <nav aria-label="当前位置" className="breadcrumbs">
                <button
                  aria-label="返回所有项目"
                  onClick={() => void navigate("home")}
                >
                  所有项目
                </button>
                <ChevronRight size={13} />
                {view === "overview" ? (
                  <span>{projectName(project)}</span>
                ) : (
                  <>
                    <button
                      aria-label="返回项目总览"
                      onClick={() => void navigate("overview")}
                    >
                      {projectName(project)}
                    </button>
                    <ChevronRight size={13} />
                    {view === "file" ? (
                      <>
                        <button
                          aria-label="返回项目文件"
                          onClick={() => void navigate("files")}
                        >
                          项目文件
                        </button>
                        <ChevronRight size={13} />
                        <span>{file}</span>
                      </>
                    ) : (
                      <span>项目文件</span>
                    )}
                  </>
                )}
              </nav>
            )}
            {view === "home" && (
              <ProjectPortfolio
                projects={settings.projects}
                loading={settingsLoading}
                busy={busy}
                open={select}
                add={add}
              />
            )}
            {view === "overview" && legacy && (
              <div className="notice button-row">
                <span>
                  此项目正在使用旧版 .showu 目录。升级后将保留原目录。
                </span>
                <button
                  className="button small"
                  onClick={upgrade}
                  disabled={busy}
                >
                  升级到 FishShow
                </button>
              </div>
            )}
            {view === "reading" && (
              <VideoLibrary key={libraryKey} onDirty={setDirty} ask={ask} />
            )}
            {view === "overview" &&
              (busy && !paths.length ? (
                <p className="loading-state" role="status">
                  正在读取项目…
                </p>
              ) : overviewError ? (
                <section className="empty-panel">
                  <h1>无法读取项目总览</h1>
                  <p>{overviewError}</p>
                  <div className="button-row">
                    <button
                      className="button"
                      onClick={() => void run(refresh)}
                    >
                      <RefreshCw size={15} />
                      重新读取
                    </button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => setModal("skill")}
                    >
                      文档优化技能
                    </button>
                    {paths.length > 0 && (
                      <button
                        className="button primary"
                        onClick={() => void navigate("files")}
                      >
                        查看项目文件
                      </button>
                    )}
                  </div>
                </section>
              ) : (
                <ProjectOverview
                  key={project}
                  openRecords={() => setModal("records")}
                  saveTask={(path, before, next) =>
                    run(async () => {
                      if (next === before) return;
                      await api.save(path, next, before);
                      setDocs((d) => ({ ...d, [path]: next }));
                      const warning = await recordSnapshot(
                        project,
                        path,
                        before,
                        "task",
                      );
                      if (warning) report(warning);
                      await refresh().catch(report);
                    })
                  }
                  project={project}
                  paths={paths}
                  docs={docs}
                  plans={plans}
                  busy={busy}
                  initialized={initialized}
                  openDocumentSkill={() => setModal("skill")}
                  openFile={(path) => void navigate("file", path)}
                  newPlan={() => setModal("plan")}
                  newModule={() => setModal("module")}
                  remove={remove}
                  refresh={() => void run(refresh)}
                  complete={complete}
                />
              ))}
            {view === "files" && (
              <ProjectFiles
                key={project}
                paths={paths}
                openFile={(path) => void navigate("file", path)}
                disabled={busy}
                openRecords={
                  initialized ? () => setModal("records") : undefined
                }
                addModule={initialized ? () => setModal("module") : undefined}
              />
            )}
            {view === "file" && (
              <Editor
                project={project}
                key={project + ":" + file}
                path={file}
                external={docs[file]}
                onDirty={setDirty}
                busy={busy}
                ask={ask}
                run={run}
                navigate={(path) => {
                  const resolved = resolveDocumentLink(file, path);
                  if (resolved && paths.includes(resolved))
                    void navigate("file", resolved);
                  else report("链接目标不在项目管理文件中。");
                }}
                save={async (content) => {
                  await api.save(file, content.text, content.expected);
                  setDocs((d) => ({ ...d, [file]: content.text }));
                  await refresh().catch(report);
                }}
                changePlan={async (status) => {
                  await api.changePlan(
                    file,
                    docs[file],
                    docs[
                      plans.find((p) => p.path === file)?.index || "plans.md"
                    ],
                    status,
                  );
                  if (status === "archive") show("overview");
                  await refresh();
                }}
              />
            )}
          </div>
        </main>
      </div>
      {modal === "skill" && (
        <DocumentSkill
          project={project}
          legacy={legacy}
          paths={paths}
          initialized={canInstallSkill}
          close={() => setModal(null)}
          install={installDocumentSkill}
          openFile={(path) => void navigate("file", path)}
        />
      )}
      {modal === "records" && (
        <ProjectRecords
          key={project}
          onDirty={setDirty}
          paths={paths}
          busy={busy}
          openFile={(path) => void navigate("file", path)}
          create={async (path, text) => {
            if (working.current || selected.current !== project)
              throw Error("当前项目已变化，请重新打开项目。");
            await api.save(path, text, null);
            await refresh().catch(report);
          }}
          ask={ask}
          close={() => setModal(null)}
        />
      )}
      {confirm && (
        <Modal title="确认操作" close={() => answer(false)}>
          <p className="confirm-copy">{confirm.message}</p>
          <div className="modal-actions">
            <button className="button" onClick={() => answer(false)}>
              取消
            </button>
            <button className="button primary" onClick={() => answer(true)}>
              确定
            </button>
          </div>
        </Modal>
      )}
      {modal === "plan" && (
        <PlanForm
          busy={busy}
          close={() => setModal(null)}
          submit={(plan) =>
            run(async () => {
              await finishNewFile(await api.createPlan(plan, docs["plans.md"]));
            })
          }
        />
      )}
      {modal === "module" && (
        <ModuleForm
          busy={busy}
          close={() => setModal(null)}
          submit={(slug, title) =>
            run(async () => {
              const path = `requirements/${slug}.md`;
              await api.save(
                path,
                `# ${title}\n\n<!-- 记录需求及其来源、状态与变更。 -->\n`,
                null,
              );
              await finishNewFile(path);
            })
          }
        />
      )}
    </div>
  );
}
