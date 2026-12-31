import { useId, useMemo, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Sparkles, X } from "lucide-react";
import { desktop } from "../api";
import { readingError } from "../reading";
import { dismissError, snapshot } from "../daily/engine";
import { cleanTag, filterId, tagOptions } from "../daily/tags";
import {
  applyTags,
  refreshPlatformTags,
  tagBatchSize,
  type TagEdit,
  type TagProgress,
} from "../daily/tagActions";
import type { VideoRow } from "../daily/videoIndex";
import type { AISettings } from "./SubtitleAISettings";
import { Modal } from "./common";

export type TagRequest = {
  rows: VideoRow[];
  mode: TagEdit["mode"];
  tag?: string;
};

export function TagFilter({
  rows,
  value,
  change,
}: {
  rows: VideoRow[];
  value: string;
  change: (value: string) => void;
}) {
  const custom = useMemo(() => tagOptions(rows, "customTags"), [rows]);
  const platform = useMemo(() => tagOptions(rows, "tags"), [rows]);
  return (
    <select
      className="tag-filter"
      data-active={!!value}
      aria-label="按标签筛选"
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      <option value="">全部标签</option>
      <option value="untagged">无标签</option>
      {value &&
        value !== "untagged" &&
        ![...custom, ...platform].some((item) => item.id === value) && (
          <option value={value}>
            {value.slice(value.indexOf(":") + 1)}（0）
          </option>
        )}
      {custom.length > 0 && (
        <optgroup label="自定义标签">
          {custom.map(({ id, tag, count }) => (
            <option key={id} value={id}>
              {tag}（{count}）
            </option>
          ))}
        </optgroup>
      )}
      {platform.length > 0 && (
        <optgroup label="B 站标签">
          {platform.map(({ id, tag, count }) => (
            <option key={id} value={id}>
              {tag}（{count}）
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

export function VideoTags({
  row,
  busy,
  filter,
  edit,
  selection,
}: {
  row: VideoRow;
  busy: boolean;
  filter: (id: string) => void;
  edit: (mode: TagRequest["mode"], tag?: string) => void;
  selection?: number;
}) {
  const { video } = row;
  return (
    <div className="video-tags">
      {video.tags?.length || (video.url && desktop) ? (
        <div className="tag-line" role="group" aria-label="B 站标签">
          <strong>B 站</strong>
          {video.tags?.map((tag) => (
            <button
              key={tag}
              className="platform-tag"
              title={"筛选 B 站标签「" + tag + "」"}
              onClick={() => filter(filterId("tags", tag))}
            >
              {tag}
            </button>
          ))}
          {video.url && desktop && (
            <button
              className="tag-action"
              disabled={busy}
              title="从 B 站更新标签"
              aria-label={
                video.tags?.length ? "更新 B 站标签" : "获取 B 站标签"
              }
              onClick={() => void refreshPlatformTags(row)}
            >
              <RefreshCw size={13} />
              {!video.tags?.length && "获取标签"}
            </button>
          )}
        </div>
      ) : null}
      <div className="tag-line" role="group" aria-label="自定义标签">
        <strong>自定义</strong>
        {video.customTags?.map((tag) => (
          <span key={tag} className="custom-tag">
            <button
              title={"筛选自定义标签「" + tag + "」"}
              onClick={() => filter(filterId("customTags", tag))}
            >
              {tag}
            </button>
            {selection === undefined && (
              <button
                aria-label={"移除标签 " + tag}
                disabled={busy}
                onClick={() => edit("remove", tag)}
              >
                <X size={13} />
              </button>
            )}
          </span>
        ))}
        {selection !== undefined && <span>已选 {selection} 条</span>}
        <button
          className="tag-action"
          disabled={busy || selection === 0}
          onClick={() => edit("add")}
        >
          <Plus size={14} />
          {selection === undefined ? "添加标签" : "给所选添加标签"}
        </button>
        <button
          className="tag-action"
          disabled={busy || !desktop || selection === 0}
          onClick={() => edit("ai")}
        >
          <Sparkles size={14} />
          {selection === undefined ? "AI 打标" : "AI 批量打标"}
        </button>
      </div>
    </div>
  );
}

export function TagDialog({
  request,
  library,
  ai,
  configure,
  close,
  done,
}: {
  request: TagRequest;
  library: VideoRow[];
  ai?: AISettings;
  configure: () => void;
  close: () => void;
  done: (message: string) => void;
}) {
  const { rows } = request;
  const [mode, setMode] = useState(request.mode);
  const [input, setInput] = useState(request.tag ?? "");
  const [rule, setRule] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState<AbortController>();
  const [progress, setProgress] = useState<TagProgress>({ message: "" });
  const suggestions = useId();
  const options = useMemo(() => tagOptions(library, "customTags"), [library]);
  const selectedTags = useMemo(() => tagOptions(rows, "customTags"), [rows]);
  const tag = cleanTag(input);
  const existing = selectedTags.find(
    (option) => option.id === filterId("customTags", tag),
  );
  const alreadyTagged = existing?.count ?? 0;
  const count = mode === "remove" ? alreadyTagged : rows.length - alreadyTagged;
  const configured = ai?.configured && ai.revision !== undefined;
  const canStop = mode === "ai" && !progress.saving && !running?.signal.aborted;
  function cancel() {
    if (!running) close();
    else if (canStop) {
      running.abort();
      setProgress({ message: "正在等待当前请求结束，本次不会写入标签。" });
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (running || !tag || !count) return;
    let edit: TagEdit;
    if (mode === "ai") {
      if (!ai?.configured || ai.revision === undefined || !rule.trim()) return;
      edit = { mode, tag, criteria: rule.trim(), revision: ai.revision };
    } else {
      edit = { mode, tag };
    }
    const task = new AbortController();
    setRunning(task);
    setProgress({ message: "正在核对所选视频" });
    setError("");
    try {
      const { ok, changed, skipped, unmatched } = await applyTags(
        rows,
        edit,
        task.signal,
        setProgress,
      );
      if (!ok) {
        const reason = snapshot().error;
        if (reason) dismissError();
        if (task.signal.aborted) return close();
        throw Error(reason || "请等待当前视频任务完成后重试。");
      }
      const action = mode === "remove" ? "移除" : "添加";
      done(
        (mode === "ai" ? "AI 打标完成。" : "") +
          `已为 ${changed} 条视频${action}「${tag}」` +
          (unmatched ? `，未命中 ${unmatched} 条` : "") +
          (skipped ? `，跳过 ${skipped} 条` : "") +
          "。",
      );
    } catch (reason) {
      setError("未更改标签。" + readingError(reason));
    } finally {
      setRunning(undefined);
    }
  }
  return (
    <Modal title={rows.length === 1 ? "视频标签" : "批量打标"} close={cancel}>
      <form className="tag-form" onSubmit={submit}>
        {rows.length === 1 ? (
          <p>已选《{rows[0].note?.item.title || rows[0].video.title}》</p>
        ) : (
          <details>
            <summary>已选 {rows.length} 条视频</summary>
            <ul className="video-delete-list">
              {rows.map(({ video, note }) => (
                <li key={video.id}>{note?.item.title || video.title}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="video-categories" role="group" aria-label="标签操作">
          {(["add", "ai", "remove"] as const).map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={mode === value}
              disabled={
                !!running ||
                (value === "ai" && !desktop) ||
                (value === "remove" && !selectedTags.length)
              }
              onClick={() => {
                setMode(value);
                setError("");
              }}
            >
              {{ add: "手动添加", ai: "AI 打标", remove: "移除标签" }[value]}
            </button>
          ))}
        </div>
        <label>
          自定义标签
          {mode === "remove" ? (
            <select
              value={existing?.tag ?? ""}
              disabled={!!running}
              onChange={(e) => setInput(e.target.value)}
            >
              <option value="">请选择要移除的标签</option>
              {selectedTags.map(({ tag, count }) => (
                <option key={tag} value={tag}>
                  {tag}（{count} 条）
                </option>
              ))}
            </select>
          ) : (
            <input
              list={suggestions}
              value={input}
              disabled={!!running}
              placeholder="例如，本地部署（最多 40 字）"
              required
              onChange={(e) => setInput(e.target.value)}
            />
          )}
        </label>
        <datalist id={suggestions}>
          {options.map(({ tag }) => (
            <option key={tag} value={tag} />
          ))}
        </datalist>
        {mode !== "remove" && existing && (
          <p>已有 {alreadyTagged} 条视频带有此标签，将自动跳过。</p>
        )}
        {mode === "ai" && (
          <>
            <label>
              筛选规则
              <textarea
                rows={3}
                required
                disabled={!!running}
                value={rule}
                placeholder="例如，只标记演示本地安装和运行步骤的视频，排除新闻与产品推广。"
                onChange={(e) => setRule(e.target.value)}
              />
            </label>
            {configured ? (
              <p className="tag-disclosure">
                将把标签、规则和 {count} 条视频的标题、作者、B
                站标签、简介和短总结发给 {ai.model}（{ai.endpoint}
                ）。无短总结时，使用已有字幕或转录的前 1500
                字，包括随笔记保存的原文。最多 {Math.ceil(count / tagBatchSize)}{" "}
                次请求，可能产生费用。只给符合规则的视频添加标签。
              </p>
            ) : (
              <p>
                请先
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    close();
                    configure();
                  }}
                >
                  设置 AI 模型
                </button>
                ，再按规则打标。
              </p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="danger-text">
            {error}
          </p>
        )}
        {running && <p role="status">{progress.message}</p>}
        <div className="modal-actions">
          <button
            type="button"
            className="button"
            disabled={!!running && !canStop}
            onClick={cancel}
          >
            {running && mode === "ai" ? "停止打标" : "取消"}
          </button>
          <button
            className="button primary"
            type="submit"
            disabled={
              !!running ||
              !tag ||
              !count ||
              (mode === "ai" && (!configured || !rule.trim()))
            }
          >
            {{ add: "确认添加", ai: "按规则打标", remove: "确认移除" }[mode]}
          </button>
        </div>
      </form>
    </Modal>
  );
}
