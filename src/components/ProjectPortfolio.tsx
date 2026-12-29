import { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  CircleDot,
  ClipboardList,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  Layers3,
  ListChecks,
  Pin,
  Plus,
  Search,
  X,
} from "lucide-react";
import { api, desktop } from "../api";
import { labels, parsePlans, projectName, type Plan } from "../domain";
import "./ProjectPortfolio.css";

const PINNED = "fishshow.project.pinned";
const RECENT = "fishshow.project.recent";
const compareNames = new Intl.Collator("zh-CN", { numeric: true }).compare;

function readPaths(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(stored))
      return [
        ...new Set(
          stored.filter((path): path is string => typeof path === "string"),
        ),
      ];
  } catch {
    // Project registration and plan files are independent of these preferences.
  }
  return [];
}

export function plainBrief(markdown: string) {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^#\s+.*$/m, "")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/^[#>\s-]+/gm, "")
    .replace(/[*_`]/g, "")
    .trim();
}

type Summary = { brief: string; plans: Plan[]; initialized: boolean };
type ProjectData = { summary: Summary } | { error: string };
type PortfolioProps = {
  projects: string[];
  busy: boolean;
  loading: boolean;
  open: (project: string, file?: string) => void;
  add: () => void;
};

export function ProjectPortfolio({
  projects,
  busy,
  loading,
  open,
  add,
}: PortfolioProps) {
  const [data, setData] = useState<Record<string, ProjectData>>({});
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [revision, setRevision] = useState(0);
  const [order, setOrder] = useState("recent");
  const [pins, setPins] = useState(() => readPaths(PINNED));
  const [recent, setRecent] = useState(() => readPaths(RECENT));
  const [pinWarning, setPinWarning] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (!event.key || event.key === RECENT) setRecent(readPaths(RECENT));
      if (!event.key || event.key === PINNED) setPins(readPaths(PINNED));
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const pinned = new Set(pins);
  function togglePin(path: string) {
    const next = projects.filter((p) =>
      p === path ? !pinned.has(p) : pinned.has(p),
    );
    setPins(next);
    try {
      localStorage.setItem(PINNED, JSON.stringify(next));
      setPinWarning(false);
    } catch {
      setPinWarning(true);
    }
  }
  useEffect(() => {
    if (!desktop) return;
    let current = true;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      const queue = [...projects];
      const results: Record<string, ProjectData> = {};
      // Bound disk and IPC work when a user registers many project directories.
      async function collect() {
        while (current && queue.length) {
          const path = queue.shift()!;
          try {
            const row = await api.summary(path);
            results[path] = {
              summary: {
                brief: plainBrief(row.brief || ""),
                plans: parsePlans(row.plans || ""),
                initialized: row.plans !== null,
              },
            };
          } catch (reason) {
            results[path] = { error: String(reason) };
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, queue.length) }, collect),
      );
      if (current) setData(results);
      pending = false;
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, [projects, revision]);

  const lastProject = recent.find((path) => projects.includes(path));
  const rank = new Map(recent.map((path, i) => [path, i]));
  const sorted = [...projects].sort((a, b) => {
    const pinOrder = Number(pinned.has(b)) - Number(pinned.has(a));
    if (pinOrder) return pinOrder;
    if (order === "name") return compareNames(projectName(a), projectName(b));
    if (order === "recent")
      return (rank.get(a) ?? recent.length) - (rank.get(b) ?? recent.length);
    return 0;
  });
  const plans = sorted.flatMap((path) => {
    const entry = data[path];
    return entry && "summary" in entry
      ? entry.summary.plans.map((plan) => ({ ...plan, project: path }))
      : [];
  });
  const active = plans.filter((plan) => plan.status === "active");
  const paused = plans.filter((plan) => plan.status === "paused");
  const term = query.trim().toLocaleLowerCase();
  const queue = term
    ? plans.filter(
        (plan) =>
          (status === "all" || plan.status === status) &&
          plan.title.toLocaleLowerCase().includes(term),
      )
    : status === "paused"
      ? paused
      : active;
  const queueTitle = term
    ? "匹配的计划"
    : status === "paused"
      ? "已暂停的计划"
      : "继续执行";
  const matched = term ? new Set(queue.map((plan) => plan.project)) : null;
  const visible = sorted.filter((path) => {
    if (matched?.has(path)) return true;
    const row = data[path];
    const summary = row && "summary" in row ? row.summary : null;
    if (status !== "all" && !summary?.plans.some((p) => p.status === status))
      return false;
    if (!term) return true;
    return [projectName(path), path, summary?.brief || ""]
      .join(" ")
      .toLocaleLowerCase()
      .includes(term);
  });
  const hasError = projects.some((path) => data[path] && "error" in data[path]);
  const loaded = projects.every((path) => data[path] !== undefined);

  return (
    <div className="portfolio">
      <header className="page-heading">
        <div>
          <h1>项目工作台</h1>
          {lastProject ? (
            <button
              className="portfolio-resume"
              onClick={() => open(lastProject)}
              disabled={busy}
              title={lastProject}
            >
              <History size={15} />
              上次打开
              <strong>{projectName(lastProject)}</strong>
              <span>
                继续 <ArrowRight size={14} />
              </span>
            </button>
          ) : (
            <p>
              {projects.length
                ? "查看项目进度，继续手头的计划。"
                : "选择本地项目，跟踪计划与任务进展。"}
            </p>
          )}
        </div>
        <button
          className="button primary"
          onClick={add}
          disabled={!desktop || busy}
        >
          <Plus size={17} />
          添加项目
        </button>
      </header>
      {loading ? (
        <p className="loading-state" role="status">
          正在读取项目列表…
        </p>
      ) : !projects.length ? (
        <div className="start-grid">
          <section className="start-card start-project">
            <div className="start-icon">
              <FolderOpen size={29} strokeWidth={1.65} />
            </div>
            <div>
              <h2>添加第一个项目</h2>
              <p>选择本地项目文件夹，在这里记录需求、安排计划和跟踪任务。</p>
            </div>
            <button
              className="button light"
              disabled={!desktop || busy}
              onClick={add}
            >
              <FolderPlus size={16} />
              选择项目文件夹
              <ArrowRight size={15} />
            </button>
          </section>
        </div>
      ) : (
        <>
          <div className="portfolio-metrics" role="group" aria-label="项目统计">
            {[
              {
                key: "all",
                label: "已登记项目",
                value: projects.length,
                icon: Folder,
              },
              {
                key: "active",
                label: "进行中的计划",
                value: active.length,
                icon: CircleDot,
              },
              {
                key: "paused",
                label: "已暂停的计划",
                value: paused.length,
                icon: ClipboardList,
              },
            ].map(({ key, label, value, icon: Icon }) => (
              <button
                key={key}
                className={status === key ? "metric selected" : "metric"}
                aria-pressed={status === key}
                onClick={() => {
                  setStatus(key);
                  setExpanded(false);
                }}
              >
                <small>{label}</small>
                <Icon size={24} aria-hidden="true" />
                <strong>{key === "all" || loaded ? value : "…"}</strong>
              </button>
            ))}
          </div>
          {hasError && (
            <div className="notice info">
              部分项目目录暂时无法读取，统计仅包含可访问的项目。
              <button
                className="text-link"
                onClick={() => setRevision((n) => n + 1)}
              >
                重新读取
              </button>
            </div>
          )}
          {pinWarning && (
            <div className="notice info" role="status">
              本机偏好无法保存，置顶仅在当前页面生效。
            </div>
          )}
          <div className="section-toolbar">
            <h2>
              {status === "all"
                ? "所有项目"
                : status === "active"
                  ? "有进行中计划的项目"
                  : "有暂停计划的项目"}{" "}
              <span className="section-count">{visible.length}</span>
            </h2>
            <div className="portfolio-tools">
              <label className="search-box">
                <Search size={16} />
                <input
                  aria-label="搜索项目"
                  placeholder="搜索项目、目录、简介或计划标题"
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setExpanded(false);
                  }}
                />
              </label>
              <select
                aria-label="项目排序"
                title="置顶项目始终优先"
                value={order}
                onChange={(e) => setOrder(e.target.value)}
              >
                <option value="recent">最近打开</option>
                <option value="name">项目名称</option>
                <option value="added">添加顺序</option>
              </select>
            </div>
          </div>
          <div
            className={
              term && queue.length
                ? "portfolio-layout plan-matches"
                : "portfolio-layout"
            }
          >
            <section aria-label="所有项目">
              <div className="project-grid">
                {visible.map((path) => {
                  const info = data[path];
                  const row = info && "summary" in info ? info.summary : null;
                  const pending =
                    row?.plans.filter(
                      (plan) =>
                        plan.status === "active" || plan.status === "paused",
                    ) || [];
                  const isPinned = pinned.has(path);
                  const action = isPinned ? "取消置顶" : "置顶项目";
                  return (
                    <article
                      key={path}
                      className="portfolio-entry"
                      aria-label={projectName(path)}
                    >
                      <button
                        className="project-card card"
                        disabled={busy}
                        onClick={() => open(path)}
                      >
                        <Folder size={24} aria-hidden="true" />
                        <h3>{projectName(path)}</h3>
                        <span className="project-location" title={path}>
                          {path}
                        </span>
                        <span className="project-brief">
                          {row
                            ? row.brief || "暂无项目简介"
                            : info
                              ? "暂时无法读取此目录"
                              : "正在读取项目…"}
                        </span>
                        {row && (
                          <span className="project-card-bottom">
                            <ListChecks size={15} />
                            {row.initialized
                              ? `未完成计划 · ${pending.length}`
                              : "待建立管理文件"}
                          </span>
                        )}
                      </button>
                      <button
                        className="icon-button portfolio-pin"
                        aria-label={action}
                        title={action}
                        aria-pressed={isPinned}
                        disabled={busy}
                        onClick={() => togglePin(path)}
                      >
                        <Pin
                          size={16}
                          fill={isPinned ? "currentColor" : "none"}
                        />
                      </button>
                    </article>
                  );
                })}
              </div>
              {!visible.length && !loaded && (
                <p className="loading-state" role="status">
                  正在读取项目…
                </p>
              )}
              {!visible.length && loaded && (
                <div className="empty-panel">
                  <Search size={23} />
                  <h3>没有匹配的项目</h3>
                  <button
                    className="text-link"
                    onClick={() => {
                      setQuery("");
                      setStatus("all");
                    }}
                  >
                    <X size={14} />
                    清除筛选
                  </button>
                </div>
              )}
            </section>
            <aside className="portfolio-queue" aria-label={queueTitle}>
              <header>
                <Layers3 size={24} aria-hidden="true" />
                <h2>
                  {queueTitle}{" "}
                  <span className="section-count">
                    {loaded ? queue.length : "…"}
                  </span>
                </h2>
              </header>
              {queue.length ? (
                <>
                  <ul>
                    {(expanded ? queue : queue.slice(0, 6)).map((plan) => (
                      <li key={plan.project + plan.path}>
                        <button
                          onClick={() => open(plan.project, plan.path)}
                          title={plan.project + " · " + plan.path}
                          disabled={busy}
                        >
                          <span>
                            <strong>{plan.title}</strong>
                            <small>
                              {projectName(plan.project)}
                              {term && " · " + labels[plan.status]}
                            </small>
                          </span>
                          <ArrowUpRight size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {queue.length > 6 && (
                    <button
                      className="text-link"
                      aria-expanded={expanded}
                      onClick={() => setExpanded(!expanded)}
                    >
                      {expanded ? "收起" : "查看全部 " + queue.length + " 项"}
                    </button>
                  )}
                </>
              ) : (
                <p>
                  {!loaded
                    ? "正在读取计划…"
                    : term
                      ? "没有匹配的计划标题。"
                      : status === "paused"
                        ? "当前没有已暂停的计划。"
                        : "当前没有进行中的计划。"}
                </p>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
