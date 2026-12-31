import { useState } from "react";
import {
  ArrowUpRight,
  NotebookPen,
  ClipboardCopy,
  BookOpen,
  ChevronRight,
  FilePlus2,
  Files,
  FileText,
  FolderOpen,
  ListChecks,
  ListTodo,
  MoreHorizontal,
  Plus,
  RefreshCw,
  SquarePen,
} from "lucide-react";
import {
  labels,
  parseTasks,
  projectName,
  section,
  type Plan,
  type PlanStatus,
} from "../domain";
import { TaskBoard } from "./ProjectDesk";
import { handoff, openTasks } from "../projectDesk";
import { Badge, Modal } from "./common";
import { plainBrief } from "./ProjectPortfolio";

type Props = {
  project: string;
  openRecords: () => void;
  saveTask: (path: string, before: string, next: string) => Promise<void>;
  paths: string[];
  docs: Record<string, string>;
  plans: Plan[];
  busy: boolean;
  initialized: boolean;
  openDocumentSkill: () => void;
  openFile: (file: string) => void;
  newPlan: () => void;
  newModule: () => void;
  refresh: () => void;
  complete: () => void;
  remove: () => void;
};

export function ProjectOverview({
  project,
  openRecords,
  saveTask,
  paths,
  docs,
  plans,
  busy,
  initialized,
  openDocumentSkill,
  openFile,
  newPlan,
  newModule,
  refresh,
  complete,
  remove,
}: Props) {
  const [transfer, setTransfer] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const [board, setBoard] = useState(false);
  const [filter, setFilter] = useState<PlanStatus | "all">("all");
  const modules = paths.filter((path) =>
    /^requirements\/[^/]+\.md$/.test(path),
  );
  const statusOrder = { active: 0, paused: 1, done: 2, cancelled: 3 };
  const filtered = plans
    .filter((p) => filter === "all" || p.status === filter)
    .sort((a, b) => statusOrder[a.status] - statusOrder[b.status]);
  const tasks = openTasks(plans, docs);
  const attention = tasks
    .filter((t) => t.status === "blocked" || t.status === "doing")
    .sort(
      (a, b) => Number(b.status === "blocked") - Number(a.status === "blocked"),
    );
  const total = tasks.filter((t) => t.status !== "cancelled").length;
  const closed = tasks.filter((t) => t.status === "done").length;
  return (
    <div className="project-overview">
      <header className="page-heading">
        <div>
          <h1>{projectName(project)}</h1>
          <p className="project-path">
            <FolderOpen size={14} />
            {project}
          </p>
        </div>
        <div className="button-row">
          {initialized && (
            <button
              className="button"
              onClick={() => {
                setCopied("");
                setTransfer(handoff(project, plans, docs));
              }}
              disabled={busy}
            >
              <ClipboardCopy size={15} />
              交接摘要
            </button>
          )}
          {initialized && (
            <button className="button" onClick={openRecords} disabled={busy}>
              <NotebookPen size={15} />
              记录与搜索
            </button>
          )}
          <button
            className="button primary"
            disabled={!initialized || busy}
            onClick={newPlan}
          >
            <Plus size={16} />
            新建计划
          </button>
          <details
            className="project-menu"
            onKeyDown={(event) => {
              if (event.key === "Escape" && event.currentTarget.open) {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}
          >
            <summary
              className="icon-button"
              aria-label="项目操作"
              title="项目操作"
            >
              <MoreHorizontal size={20} />
              <span>项目操作</span>
            </summary>
            <div className="menu-list">
              <button onClick={refresh} disabled={busy}>
                <RefreshCw size={14} />
                刷新文件
              </button>
              <button onClick={complete} disabled={busy}>
                <FilePlus2 size={14} />
                补全管理文件
              </button>
              <button
                disabled={busy}
                onClick={(event) => {
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
                  openDocumentSkill();
                }}
              >
                <Files size={14} />
                文档优化技能
              </button>
              <button onClick={remove} className="danger-text" disabled={busy}>
                从列表移除
              </button>
            </div>
          </details>
        </div>
      </header>
      {transfer !== null && (
        <Modal title="项目交接摘要" close={() => setTransfer(null)}>
          <p className="muted">
            由本机整理当前简介、未结计划、任务备注和下一步。可先编辑再复制，修改只影响本次交接。
          </p>
          <label>
            交接内容
            <textarea
              value={transfer}
              rows={14}
              onChange={(e) => {
                setTransfer(e.target.value);
                setCopied("");
              }}
            />
          </label>
          <div className="modal-actions">
            <span role="status">{copied}</span>
            <button
              className="button primary"
              disabled={!transfer.trim()}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(transfer);
                  setCopied("已复制");
                } catch {
                  setCopied("请手动选中文字复制");
                }
              }}
            >
              复制交接摘要
            </button>
          </div>
        </Modal>
      )}
      {!initialized ? (
        <>
          <div className="init-card card">
            <span className="project-icon">
              <BookOpen size={22} />
            </span>
            <div>
              <h2>建立项目管理文件</h2>
              <p>在此目录中保存项目简介、计划和需求。</p>
            </div>
            <button
              className="button primary"
              disabled={busy}
              onClick={complete}
            >
              初始化项目
            </button>
          </div>
        </>
      ) : (
        <>
          <section className="overview-brief">
            <span className="project-icon">
              <BookOpen size={20} />
            </span>
            <div>
              <h2>项目简介</h2>
              <p>
                {plainBrief(docs["brief.md"] || "") ||
                  "添加项目目标、范围与约束。"}
              </p>
            </div>
            <button
              className="icon-button"
              title="查看项目简介"
              aria-label="查看项目简介"
              onClick={() => openFile("brief.md")}
            >
              <SquarePen size={16} />
            </button>
          </section>
          <div className="overview-layout">
            <section className="project-plans">
              <div className="section-toolbar">
                <div className="segmented" role="group" aria-label="计划与任务">
                  <button
                    aria-pressed={!board}
                    className={!board ? "active" : ""}
                    onClick={() => setBoard(false)}
                  >
                    执行计划 · {plans.length}
                  </button>
                  <button
                    aria-pressed={board}
                    className={board ? "active" : ""}
                    onClick={() => setBoard(true)}
                  >
                    任务清单 · {tasks.length}
                  </button>
                </div>
                <button
                  className="text-link"
                  onClick={() => openFile("plans.md")}
                >
                  计划登记表
                  <ArrowUpRight size={14} />
                </button>
              </div>
              {board ? (
                <TaskBoard
                  tasks={tasks}
                  docs={docs}
                  busy={busy}
                  openFile={openFile}
                  saveTask={saveTask}
                />
              ) : (
                <>
                  <div
                    className="plan-filters"
                    role="group"
                    aria-label="计划状态筛选"
                  >
                    {(
                      ["all", "active", "paused", "done", "cancelled"] as const
                    ).map((s) => (
                      <button
                        key={s}
                        className={s === filter ? "selected" : ""}
                        aria-pressed={s === filter}
                        onClick={() => setFilter(s)}
                      >
                        {s === "all" ? "全部" : labels[s]} ·{" "}
                        {s === "all"
                          ? plans.length
                          : plans.filter((p) => p.status === s).length}
                      </button>
                    ))}
                  </div>
                  <div className="plan-list">
                    {filtered.map((plan) => {
                      const body = docs[plan.path],
                        items = parseTasks(body || "").filter(
                          (t) => t.status !== "cancelled",
                        ),
                        done = items.filter((t) => t.status === "done").length;
                      const planned = body && section(body, "下一步");
                      const next =
                        planned && planned !== "从第一个未完成任务开始。"
                          ? planned
                          : items.find((t) => t.status === "doing")?.text ||
                            items.find((t) => t.status === "todo")?.text;
                      return (
                        <button
                          className="plan-card card"
                          key={plan.path}
                          title={plan.path}
                          disabled={busy}
                          onClick={() => openFile(plan.path)}
                        >
                          <span className="plan-top">
                            <Badge status={plan.status} />
                            <ArrowUpRight size={15} />
                          </span>
                          <h3>{plan.title}</h3>
                          {next && <span className="plan-next">{next}</span>}
                          <span className="plan-progress">
                            <ListTodo size={14} />
                            {!paths.includes(plan.path)
                              ? "任务文件缺失"
                              : body === undefined
                                ? "打开查看任务"
                                : `${done} / ${items.length} 项任务完成`}
                          </span>
                          {items.length > 0 && (
                            <progress
                              value={done}
                              max={items.length}
                              aria-label={plan.title + "的完成进度"}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {!filtered.length && (
                    <div className="empty-panel">
                      <ListChecks size={26} />
                      <h3>
                        {plans.length ? "该状态下暂无计划。" : "还没有执行计划"}
                      </h3>
                      {!plans.length && (
                        <p>新建计划后可在任务文件中更新进度。</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
            <aside className="overview-side">
              <section className="task-summary card">
                <div>
                  <h2>当前任务进度</h2>
                  <p>不计已取消任务</p>
                </div>
                <strong>
                  {closed}
                  <small> / {total}</small>
                </strong>
              </section>
              <section className="module-panel">
                <header>
                  <h2>待跟进任务</h2>
                </header>
                {!attention.length ? (
                  <p>暂无受阻或进行中的任务。</p>
                ) : (
                  attention.slice(0, 5).map((t) => (
                    <button
                      className="module-link task-attention"
                      key={t.path + t.line}
                      onClick={() => openFile(t.path)}
                      disabled={busy}
                    >
                      <Badge status={t.status} />
                      <span>
                        {t.text}
                        <small>
                          {t.plan}
                          {t.note ? " · " + t.note : ""}
                        </small>
                      </span>
                      <ChevronRight size={14} />
                    </button>
                  ))
                )}
                {!board && tasks.length > 0 && (
                  <button className="text-link" onClick={() => setBoard(true)}>
                    查看全部任务
                  </button>
                )}
              </section>
              <section className="module-panel">
                <header>
                  <h2>
                    需求模块{" "}
                    <span className="section-count">{modules.length}</span>
                  </h2>
                  <button
                    className="icon-button"
                    title="添加需求模块"
                    aria-label="添加需求模块"
                    onClick={newModule}
                    disabled={busy}
                  >
                    <Plus size={15} />
                  </button>
                </header>
                {!modules.length && <p>尚未登记模块需求。</p>}
                {modules.map((path) => (
                  <button
                    key={path}
                    className="module-link"
                    title={path}
                    onClick={() => openFile(path)}
                  >
                    <FileText size={14} />
                    <span>{path.slice(13, -3)}</span>
                    <ChevronRight size={14} />
                  </button>
                ))}
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
