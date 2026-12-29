import { useEffect, useMemo, useState } from "react";
import { History, RotateCcw, X } from "lucide-react";
import {
  clearSnapshots,
  listSnapshots,
  maxFileBytes,
  restoreRestriction,
  snapshotLabels,
  versionsPerFile,
  type Snapshot,
} from "../editorHistory";
import { lineChanges } from "../lineChanges";
import "./EditorHistory.css";

type Props = {
  project: string;
  path: string;
  current?: string;
  dirty: boolean;
  busy: boolean;
  close: () => void;
  ask: (message: string) => Promise<boolean>;
  restore: (version: Snapshot) => void;
};

function Diff({ current, selected }: { current: string; selected: string }) {
  const diff = useMemo(
    () => lineChanges(current, selected),
    [current, selected],
  );
  if (!diff.blocks.length)
    return (
      <p className="history-hint">
        {current === selected ? "与当前文件相同。" : "仅换行符不同。"}
      </p>
    );
  return (
    <>
      <p className="history-hint">
        恢复后将移除 {diff.removed} 行，加入 {diff.added} 行
      </p>
      <pre className="history-content" aria-label="版本差异" tabIndex={0}>
        {diff.blocks.map(({ mark, lines }, index) => (
          <span data-mark={mark} key={index}>
            {lines.map((s) => mark + " " + s).join("\n")}
          </span>
        ))}
      </pre>
    </>
  );
}

export function EditorHistory({
  project,
  path,
  current,
  dirty,
  busy,
  close,
  ask,
  restore,
}: Props) {
  const [rows, setRows] = useState<Snapshot[]>();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const [full, setFull] = useState(false);
  useEffect(() => {
    let active = true;
    listSnapshots(project, path).then(
      (versions) => {
        if (active) setRows(versions);
      },
      () => {
        if (active) setError("无法读取本机历史。关闭后可重新打开重试。");
      },
    );
    return () => {
      active = false;
    };
  }, [project, path]);

  async function clear() {
    if (
      !(await ask(
        "清除此文件在本机保存的全部历史版本？项目文件会保留，清除后无法撤销。",
      ))
    )
      return;
    try {
      await clearSnapshots(project, path);
      setRows([]);
      setError("");
    } catch {
      setError("清除历史失败，请稍后重试。");
    }
  }

  const version = rows?.[selected];
  const canCompare = current !== undefined && current.length <= maxFileBytes;
  const restriction = !version
    ? ""
    : current === undefined
      ? "文件已被删除，历史版本仅供查看。"
      : dirty
        ? "请先处理当前草稿，再恢复历史版本。"
        : !canCompare || new TextEncoder().encode(current).length > maxFileBytes
          ? "当前文件超过 512 KiB，无法保留恢复前的内容，历史版本仅供查看。"
          : restoreRestriction(path, current, version.text);
  return (
    <section aria-label="版本历史" className="card editor-history">
      <div className="history-toolbar">
        <h2>
          <History size={17} />
          版本历史
        </h2>
        {version && (
          <button
            type="button"
            className="text-link danger-text"
            disabled={busy}
            onClick={clear}
          >
            清除此文件历史
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label="关闭版本历史"
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {!rows && !error && <p role="status">正在加载历史…</p>}
      {rows?.length === 0 && <p>此文件还没有历史版本。</p>}
      {version && (
        <>
          <div className="history-toolbar">
            <select
              aria-label="选择历史版本"
              value={selected}
              disabled={busy}
              onChange={(event) => setSelected(Number(event.target.value))}
            >
              {rows.map((row, index) => (
                <option key={row.id} value={index}>
                  {new Date(row.time).toLocaleString("zh-CN", {
                    hour12: false,
                  })}{" "}
                  · {snapshotLabels[row.kind]} · #{row.id}
                </option>
              ))}
            </select>
            {canCompare && (
              <div className="segmented">
                <button
                  type="button"
                  aria-pressed={!full}
                  className={!full ? "active" : ""}
                  onClick={() => setFull(false)}
                >
                  差异
                </button>
                <button
                  type="button"
                  aria-pressed={full}
                  className={full ? "active" : ""}
                  onClick={() => setFull(true)}
                >
                  全文
                </button>
              </div>
            )}
            <button
              type="button"
              className="button small"
              disabled={busy || !!restriction || version.text === current}
              onClick={() => restore(version)}
            >
              <RotateCcw size={14} />
              恢复此版本
            </button>
          </div>
          {restriction && (
            <p className="history-hint" role="status">
              {restriction}
            </p>
          )}
          {full || !canCompare ? (
            <pre
              className="history-content"
              aria-label="历史版本全文"
              tabIndex={0}
            >
              {version.text || "（空文件）"}
            </pre>
          ) : (
            <Diff current={current} selected={version.text} />
          )}
        </>
      )}
      <p className="history-hint">
        本机记录应用内写入前的内容，每个文件最多 {versionsPerFile}{" "}
        版，每版不超过 512 KiB。空间达到上限时优先移除旧版本。
      </p>
    </section>
  );
}
