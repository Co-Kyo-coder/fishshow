import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  BookText,
  ClipboardList,
  FileSearch,
  Plus,
  Search,
  SquarePen,
} from "lucide-react";
import { api } from "../api";
import { labels, type TaskStatus } from "../domain";
import {
  openTasks,
  planTasks,
  projectMatch,
  projectRecord,
  updateTask,
} from "../projectDesk";
import { Modal } from "./common";
import "./projectDesk.css";

type BaseProps = { busy: boolean; openFile: (path: string) => void };
type Match = NonNullable<ReturnType<typeof projectMatch>>;
const filters: Record<string, RegExp> = {
  全部: /\.md$/,
  记录: /^notes\//,
  需求: /^requirements\//,
  计划: /^plans\//,
};
export function ProjectRecords({
  paths,
  busy,
  openFile,
  create,
  close,
  ask,
  onDirty,
}: {
  onDirty: (v: boolean) => void;
  paths: string[];
  create: (path: string, text: string) => Promise<void>;
  close: () => void;
  ask: (q: string) => Promise<boolean>;
} & BaseProps) {
  const [write, setWrite] = useState(false);
  const [draft, setDraft] = useState("");
  const [kind, setKind] = useState("需求原话");
  const [source, setSource] = useState("");
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("全部");
  const [results, setResults] = useState<Match[]>([]);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dirty = write && !!(draft || source);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const recent = !query && scope === "全部";
  useEffect(() => {
    if (write) return;
    let live = true;
    async function lookup() {
      setPending(true);
      setNotice("");
      setResults([]);
      const files = paths
        .filter((p) => filters[recent ? "记录" : scope].test(p))
        .sort()
        .reverse();
      const visible = recent ? files.slice(0, 20) : files;
      const rows: Match[] = [];
      let cursor = 0;
      let missed = 0;
      async function worker() {
        while (live && cursor < visible.length) {
          const path = visible[cursor++];
          try {
            const body = await api.read(path);
            if (!live) return;
            const item = projectMatch(path, body, query);
            if (item) rows.push(item);
          } catch {
            missed++;
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, visible.length) }, worker),
      );
      if (!live) return;
      setResults(
        rows
          .sort((a, b) => b.score - a.score || b.path.localeCompare(a.path))
          .slice(0, 60),
      );
      setNotice(
        (recent
          ? "最近 20 条项目记录"
          : rows.length +
            " 个文件匹配" +
            (rows.length > 60 ? "，显示前 60 个" : "")) +
          (missed ? " · " + missed + " 个文件读取失败" : ""),
      );
      setPending(false);
    }
    void lookup();
    return () => {
      live = false;
    };
  }, [paths, scope, query, recent, write]);
  async function leave(back: boolean) {
    if (saving || busy) return;
    if (
      write &&
      (draft || source) &&
      !(await ask("放弃这条尚未保存的项目记录？"))
    )
      return;
    if (back) {
      setWrite(false);
      setDraft("");
      setSource("");
      setError("");
    } else close();
  }
  return (
    <Modal
      title={write ? "新建项目记录" : "项目记录与搜索"}
      close={() => void leave(false)}
    >
      {write ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || saving || !draft.trim()) return;
            setSaving(true);
            try {
              const now = new Date();
              const path =
                "notes/" +
                now.getTime() +
                "-" +
                crypto.randomUUID().slice(0, 8) +
                ".md";
              await create(path, projectRecord(kind, draft, source, now));
              setDraft("");
              setSource("");
              setTerm("");
              setQuery("");
              setScope("全部");
              setWrite(false);
            } catch (e) {
              setError(String(e));
            } finally {
              setSaving(false);
            }
          }}
        >
          <label>
            记录类型
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {["需求原话", "设计决策", "问题与阻塞", "验证结果", "随记"].map(
                (t) => (
                  <option key={t}>{t}</option>
                ),
              )}
            </select>
          </label>
          <label>
            记录原文
            <textarea
              required
              autoFocus
              rows={7}
              maxLength={60000}
              placeholder="保留原始表述、原因和约束，稍后再整理成计划"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <label>
            信息来源（选填）
            <input
              maxLength={600}
              placeholder="例如用户反馈、会议日期、文件路径"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          <p className="muted">
            保存在当前项目管理目录的 notes 文件夹中，可检索和编辑。
          </p>
          {error && (
            <p role="alert" className="notice error">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="button"
              type="button"
              onClick={() => void leave(true)}
            >
              返回
            </button>
            <button
              className="button primary"
              disabled={busy || saving || !draft.trim()}
            >
              保存记录
            </button>
          </div>
        </form>
      ) : (
        <div className="project-lookup">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(term.trim());
            }}
          >
            <input
              autoFocus
              type="search"
              aria-label="项目全文搜索"
              value={term}
              placeholder="搜索原话、需求、计划或任务正文"
              maxLength={120}
              onChange={(e) => {
                setTerm(e.target.value);
                if (!e.target.value) setQuery("");
              }}
            />
            <button className="button" type="submit">
              <Search size={14} />
              搜索
            </button>
            <button
              className="button primary"
              type="button"
              onClick={() => setWrite(true)}
            >
              <Plus size={14} />
              记一条
            </button>
          </form>
          <div className="plan-filters">
            {Object.keys(filters).map((name) => (
              <button
                key={name}
                className={scope === name ? "selected" : ""}
                aria-pressed={scope === name}
                onClick={() => {
                  setScope(name);
                  setQuery(term.trim());
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <small role="status">{pending ? "正在检索项目文件…" : notice}</small>
          {!pending && !results.length && (
            <div className="empty-panel">
              <FileSearch size={25} />
              <h3>{recent ? "还没有项目记录" : "没有匹配结果"}</h3>
              <p>
                {recent
                  ? "先记下需求原话或设计理由，也可以直接搜索项目文档。"
                  : "试试更短的关键词，或切换到全部。"}
              </p>
            </div>
          )}
          {results.map((r) => (
            <button
              className="record-row"
              key={r.path}
              disabled={busy}
              onClick={() => {
                close();
                openFile(r.path);
              }}
            >
              <BookText size={16} />
              <span>
                <strong>{r.title}</strong>
                {r.snippet && <span>{r.snippet}</span>}
                <small>
                  {r.path}
                  {r.line ? " · 第 " + r.line + " 行" : ""}
                </small>
              </span>
              <ArrowUpRight size={14} />
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
type Task = ReturnType<typeof openTasks>[number];
type TaskProps = BaseProps & {
  tasks: Task[];
  docs: Record<string, string>;
  saveTask: (path: string, expected: string, text: string) => Promise<void>;
};
const order: TaskStatus[] = ["blocked", "doing", "todo", "done", "cancelled"];
type PlanTask = ReturnType<typeof planTasks>[number];

// Keep one draft outside the list so a watcher update cannot silently drop
// an open note or apply it to a different task at the same line number.
export function useTaskControls({
  busy,
  docs,
  saveTask,
  promptOnBlock = false,
}: Pick<TaskProps, "busy" | "docs" | "saveTask"> & {
  promptOnBlock?: boolean;
}) {
  const [draft, setDraft] = useState<{
    task: PlanTask;
    before: string;
    status: TaskStatus;
    note: string;
  } | null>(null);
  function change(task: PlanTask, status: TaskStatus) {
    const before = docs[task.path];
    if (task.status === status || (promptOnBlock && status === "blocked")) {
      setDraft({ task, status, before, note: task.note });
      return;
    }
    void saveTask(task.path, before, updateTask(before, task.line, status));
  }

  const controls = (t: PlanTask) => (
    <>
      <button
        className="icon-button"
        aria-label={"备注 " + t.text}
        title="编辑任务备注"
        disabled={busy}
        onClick={() => change(t, t.status)}
      >
        <SquarePen size={15} />
      </button>
      <select
        value={t.status}
        disabled={busy}
        aria-label={t.text + " 状态"}
        onChange={(e) => change(t, e.target.value as TaskStatus)}
      >
        {order.map((s) => (
          <option key={s} value={s}>
            {labels[s]}
          </option>
        ))}
      </select>
    </>
  );
  const changed = draft !== null && docs[draft.task.path] !== draft.before;
  const dialog = draft && (
    <Modal
      title={draft.status !== draft.task.status ? "标记受阻" : "编辑任务备注"}
      close={() => setDraft(null)}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const { task, before, note, status } = draft;
          if (busy || changed) return;
          const next = updateTask(before, task.line, status, note);
          if (next !== before) await saveTask(task.path, before, next);
          setDraft(null);
        }}
      >
        <p>{draft.task.text}</p>
        <label>
          任务备注
          <input
            autoFocus
            value={draft.note}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            maxLength={500}
            placeholder="例如等待接口文档，周三再确认"
          />
        </label>
        {changed && (
          <p className="notice error">任务在编辑期间发生变化，请重新打开。</p>
        )}
        <div className="modal-actions">
          <button
            className="button"
            type="button"
            onClick={() => setDraft(null)}
          >
            取消
          </button>
          <button className="button primary" disabled={busy || changed}>
            保存任务
          </button>
        </div>
      </form>
    </Modal>
  );
  return { controls, dialog };
}

export function TaskBoard({
  tasks,
  docs,
  busy,
  saveTask,
  openFile,
}: TaskProps) {
  const [filter, setFilter] = useState<TaskStatus | "all">("all");
  const [query, setQuery] = useState("");
  const { controls, dialog } = useTaskControls({
    busy,
    docs,
    saveTask,
    promptOnBlock: true,
  });
  const visible = useMemo(
    () =>
      tasks
        .filter(
          (t) =>
            (filter === "all" || filter === t.status) &&
            [t.text, t.plan, t.note]
              .join(" ")
              .toLowerCase()
              .includes(query.toLowerCase().trim()),
        )
        .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)),
    [tasks, filter, query],
  );
  return (
    <section className="project-board" aria-label="项目任务清单">
      <label className="search-box">
        <Search size={15} />
        <input
          type="search"
          aria-label="搜索任务"
          placeholder="搜索任务、计划或备注"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="plan-filters">
        {(["all", ...order] as const).map((status) => (
          <button
            key={status}
            className={filter === status ? "selected" : ""}
            aria-pressed={filter === status}
            onClick={() => setFilter(status)}
          >
            {status === "all" ? "全部" : labels[status]} ·{" "}
            {
              tasks.filter((t) => status === "all" || t.status === status)
                .length
            }
          </button>
        ))}
      </div>
      {visible.map((t) => (
        <div key={t.path + ":" + t.line} className="board-row">
          <button disabled={busy} onClick={() => openFile(t.path)}>
            <strong>{t.text}</strong>
            <small>
              {t.plan}
              {t.paused ? " · 计划已暂停" : ""}
            </small>
            {t.note && <p>{t.note}</p>}
          </button>
          {controls(t)}
        </div>
      ))}
      {!visible.length && (
        <div className="empty-panel">
          <ClipboardList size={22} />
          <h3>没有匹配的任务</h3>
          <p>这里只展示进行中或暂停计划的任务。</p>
        </div>
      )}
      {dialog}
    </section>
  );
}
