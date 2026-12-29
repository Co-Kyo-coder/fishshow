import { lazy, Suspense, useEffect, useState } from "react";
import { Check, Circle, History, Save, Trash2 } from "lucide-react";
import { labels } from "../domain";
import { planTasks } from "../projectDesk";
import { useTaskControls } from "./ProjectDesk";
import {
  recordSnapshot,
  restoreRestriction,
  type Snapshot,
} from "../editorHistory";
import { EditorHistory } from "./EditorHistory";
const RenderMarkdown = lazy(() => import("./RenderMarkdown"));
type EditorProps = {
  project: string;
  path: string;
  external?: string;
  onDirty: (dirty: boolean) => void;
  busy: boolean;
  ask: (message: string) => Promise<boolean>;
  navigate: (path: string) => void;
  save: (value: { text: string; expected: string | null }) => Promise<void>;
  run: (operation: () => Promise<void>) => Promise<void>;
  changePlan: (status: string) => Promise<void>;
};
export function Editor({
  project,
  path,
  external,
  onDirty,
  busy,
  ask,
  navigate,
  save,
  run,
  changePlan,
}: EditorProps) {
  const [original, setOriginal] = useState(external);
  const [text, setText] = useState(external ?? "");
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyWarning, setHistoryWarning] = useState("");
  const dirty = text !== (original ?? "");
  const conflict = external !== original;
  const isPlan = /^plans\/[a-z0-9][a-z0-9-]*\.md$/.test(path);
  const tasks = isPlan ? planTasks(path, text) : [];
  useEffect(() => {
    if (external !== original && !dirty) {
      setOriginal(external);
      setText(external ?? "");
    }
  }, [external, original, dirty]);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  async function remember(kind: Snapshot["kind"]) {
    setHistoryOpen(false);
    if (original !== undefined)
      setHistoryWarning(await recordSnapshot(project, path, original, kind));
  }
  const doSave = (next = text, kind: Snapshot["kind"] = "edit") =>
    run(async () => {
      if (kind === "restore") {
        if (dirty || conflict || original === undefined) return;
        const reason = restoreRestriction(path, original, next);
        if (reason) throw new Error(reason);
        if (!(await ask(`确认用选中的历史版本替换 ${path} 当前内容？`))) return;
      }
      // Keep the version seen before confirmation, even if the watcher
      // reports another disk edit while the dialog is open.
      await save({ text: next, expected: original ?? null });
      setOriginal(next);
      setText(next);
      await remember(kind);
    });
  const { controls, dialog } = useTaskControls({
    busy: busy || dirty || conflict,
    docs: { [path]: text },
    saveTask: (_path, _before, next) => doSave(next, "task"),
  });
  return (
    <div className="editor-page">
      <div className="page-heading">
        <div>
          <h1>{path.split("/").pop()}</h1>
          <p>
            项目文件 / {path}
            {path === "brief.md" ? " · 由你维护，AI 只读" : ""}
          </p>
        </div>
        <div className="button-row">
          {path.endsWith(".md") && (
            <button
              className="button"
              aria-expanded={historyOpen}
              disabled={busy}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              <History size={16} />
              版本历史
            </button>
          )}
          <div className="segmented" role="group" aria-label="文件视图">
            <button
              aria-pressed={mode === "read"}
              className={mode === "read" ? "active" : ""}
              onClick={() => setMode("read")}
            >
              阅读
            </button>
            <button
              aria-pressed={mode === "edit"}
              className={mode === "edit" ? "active" : ""}
              onClick={() => setMode("edit")}
            >
              编辑
            </button>
          </div>
          <button
            className="button primary"
            disabled={busy || !dirty || conflict}
            onClick={() => doSave()}
          >
            <Save size={16} />
            保存
          </button>
        </div>
      </div>
      {historyWarning && (
        <p className="notice error" role="alert">
          {historyWarning}
        </p>
      )}
      {historyOpen && (
        <EditorHistory
          project={project}
          path={path}
          current={external}
          dirty={dirty || conflict}
          busy={busy}
          ask={ask}
          close={() => setHistoryOpen(false)}
          restore={(version) => doSave(version.text, "restore")}
        />
      )}
      {external === undefined && (
        <div className="notice error">
          文件不存在或已被删除。保留的草稿可以手动复制；刷新后确认磁盘状态。
        </div>
      )}
      {conflict && (
        <div className="notice error">
          <span>
            磁盘内容已变化。你的草稿已保留，请复制需要的内容，再重新加载。
          </span>
          <button
            className="button small"
            onClick={async () => {
              if (!dirty || (await ask("重新加载会放弃当前草稿，确定继续？"))) {
                setOriginal(external);
                setText(external ?? "");
              }
            }}
          >
            重新加载
          </button>
        </div>
      )}
      {path === "brief.md" && (
        <div className="notice info">
          这是用户维护的项目目的。你可以在这里修改；AI 应只读取。
        </div>
      )}
      {isPlan && (
        <div className="plan-controls">
          <span>计划状态</span>
          <select
            aria-label="计划状态"
            disabled={busy || dirty || conflict}
            value={
              text.match(/^status: (active|paused|done|cancelled)\r?$/m)?.[1] ||
              "active"
            }
            onChange={(e) => {
              const status = e.target.value;
              run(async () => {
                if (
                  status === "done" &&
                  tasks.some((t) => !["done", "cancelled"].includes(t.status))
                )
                  throw new Error("还有未完成任务，请先核对状态及完成证据。");
                await changePlan(status);
                await remember("plan");
              });
            }}
          >
            {["active", "paused", "done", "cancelled"].map((s) => (
              <option key={s} value={s}>
                {labels[s]}
              </option>
            ))}
          </select>
          <button
            className="text-link danger-text"
            disabled={busy || dirty || conflict}
            onClick={async () => {
              if (
                await ask(
                  "从登记表删除此计划并将任务文件归档？需求历史会保留。",
                )
              )
                await run(() => changePlan("archive"));
            }}
          >
            <Trash2 size={14} />
            删除计划
          </button>
        </div>
      )}
      {mode === "edit" ? (
        <textarea
          aria-label="文件内容"
          spellCheck={false}
          className="source-editor"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "s") {
              e.preventDefault();
              if (dirty && !conflict && !busy) doSave();
            }
          }}
        />
      ) : (
        <div className="card document">
          <Suspense fallback={<p role="status">正在打开文档…</p>}>
            <RenderMarkdown
              content={text || "*这个文件还没有内容，点击编辑开始填写。*"}
              navigate={navigate}
            />
          </Suspense>
        </div>
      )}
      {mode === "read" && tasks.length > 0 && (
        <section className="card task-panel">
          <div className="section-title">
            <h2>任务状态与备注</h2>
            <span className="muted">直接保存至任务文件</span>
          </div>
          {tasks.map((task) => (
            <div className="task-row" key={task.line}>
              {task.status === "done" ? (
                <Check size={16} className="accent" />
              ) : (
                <Circle size={15} />
              )}
              <span>
                {task.text}
                {task.note && <small>{task.note}</small>}
              </span>
              {controls(task)}
            </div>
          ))}
        </section>
      )}
      {dialog}
    </div>
  );
}
