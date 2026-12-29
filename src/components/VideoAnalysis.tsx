import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ChevronDown, Sparkles } from "lucide-react";
import type { AISettings } from "./SubtitleAISettings";
import {
  readTranscript,
  type ReadingItem,
  type SavedReading,
} from "../reading";
import "./VideoAnalysis.css";

type Evidence = { quote: string; time: string };
type Point = Evidence & { text: string };
type Tool = Evidence & ReadingItem["tools"][number];
type Result = { points: Point[]; tools: Tool[]; discarded: number };
type Draft<T> = T & { selected: boolean };
type Props = {
  entry: SavedReading;
  fallbackTranscript?: string;
  onSave: (item: ReadingItem) => Promise<void>;
};
const limit = 16_000;

function segments(text: string): string[] {
  const chars = Array.from(text);
  const parts: string[] = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(start + limit, chars.length);
    if (end < chars.length) {
      let next = end;
      while (next > start + limit - 1000 && chars[next - 1] !== "\n") next--;
      if (chars[next - 1] === "\n") end = next;
    }
    const part = chars.slice(start, end).join("");
    if (part.trim()) parts.push(part);
    start = end;
  }
  return parts;
}

function citation(item: Evidence) {
  return `${item.time ? `[${item.time}] ` : ""}「${item.quote}」`;
}

export function VideoAnalysis(props: Props) {
  return <AnalysisPanel key={props.entry.id} {...props} />;
}

function AnalysisPanel({ entry, fallbackTranscript = "", onSave }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [config, setConfig] = useState<AISettings | null>(null);
  const [configError, setConfigError] = useState("");
  const [settingsReload, setSettingsReload] = useState(0);
  const [chunks, setChunks] = useState<string[] | null>(null);
  const original = useRef("");
  const [sourceNotice, setSourceNotice] = useState("");
  const [chunk, setChunk] = useState(0);
  const [busy, setBusy] = useState<"request" | "save" | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [result, setResult] = useState<{
    model: string;
    part: number;
    discarded: number;
  } | null>(null);
  const [points, setPoints] = useState<Draft<Point>[]>([]);
  const [tools, setTools] = useState<Draft<Tool>[]>([]);
  useEffect(() => {
    if (!expanded || !isTauri()) return;
    let active = true;
    setConfig(null);
    setConfigError("");
    invoke<AISettings>("get_ai_settings")
      .then((value) => {
        if (active) setConfig(value);
      })
      .catch((reason) => {
        if (active) setConfigError(String(reason));
      });
    const reload = () => setSettingsReload((n) => n + 1);
    window.addEventListener("fishshow-ai-settings-saved", reload);
    return () => {
      active = false;
      window.removeEventListener("fishshow-ai-settings-saved", reload);
    };
  }, [expanded, settingsReload]);
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setChunks(null);
    readTranscript(entry.id)
      .then((text) => {
        if (!active) return;
        const saved = text?.trim() ? text : "";
        const source = saved || fallbackTranscript;
        if (original.current !== source) {
          original.current = source;
          setChunk(0);
          setResult(null);
          setError("");
          setStatus("");
        }
        setSourceNotice(
          !saved
            ? "使用视频素材中的字幕。"
            : fallbackTranscript.trim() && saved !== fallbackTranscript
              ? "使用笔记保存的字幕，与视频素材中的原文不同。"
              : "",
        );
        setChunks(segments(source));
      })
      .catch(() => {
        if (active) {
          original.current = "";
          setResult(null);
          setChunks([]);
          setError("读取字幕失败，请重新打开这份笔记。");
        }
      });
    return () => {
      active = false;
    };
  }, [entry.id, expanded, fallbackTranscript]);
  const current = chunks?.[chunk] || "";
  const selected =
    points.filter((p) => p.selected).length +
    tools.filter((t) => t.selected).length;

  async function analyze(event: FormEvent) {
    event.preventDefault();
    if (!current || busy || !config?.configured) return;
    setBusy("request");
    setError("");
    setStatus("");
    const source = original.current;
    try {
      const draft = await invoke<Result>("analyze_video", {
        title: entry.item.title,
        excerpts: [current],
        expectedRevision: config.revision,
      });
      if (original.current !== source) return;
      setResult({
        model: config.model.trim(),
        part: chunk + 1,
        discarded: draft.discarded,
      });
      setPoints(draft.points.map((item) => ({ ...item, selected: true })));
      setTools(draft.tools.map((item) => ({ ...item, selected: true })));
    } catch (reason) {
      if (original.current !== source) return;
      setError(String(reason));
      setSettingsReload((n) => n + 1);
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    if (busy || !selected) return;
    setError("");
    const chosenPoints = points.filter((item) => item.selected);
    const chosenTools = tools.filter((item) => item.selected);
    if (
      chosenPoints.some((item) => !item.text.trim()) ||
      chosenTools.some((item) => !item.name.trim())
    ) {
      setError("请补全已选内容和工具名称。");
      return;
    }
    let summary = entry.item.summary;
    for (const point of chosenPoints) {
      const line = `${point.text.trim()} · ${citation(point)}`;
      if (!summary.includes(line))
        summary = summary ? `${summary}\n\n${line}` : line;
    }
    const mergedTools = [...entry.item.tools];
    for (const tool of chosenTools) {
      const name = tool.name.trim();
      const description = [tool.description.trim(), citation(tool)]
        .filter(Boolean)
        .join(" · ");
      const index = mergedTools.findIndex(
        (t) =>
          (tool.url && t.url === tool.url) ||
          (t.name.trim().toLowerCase() === name.toLowerCase() &&
            (!t.url || !tool.url)),
      );
      if (index === -1) mergedTools.push({ name, description, url: tool.url });
      else {
        const original = mergedTools[index];
        const notes = original.description.includes(citation(tool))
          ? original.description
          : [original.description, description].filter(Boolean).join("\n");
        mergedTools[index] = {
          ...original,
          url: original.url || tool.url,
          description: notes,
        };
      }
    }
    setBusy("save");
    try {
      await onSave({
        ...entry.item,
        summary,
        tools: mergedTools,
      });
      setResult(null);
      setStatus("所选内容与原文引文已保存到笔记。");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="ai-panel card">
      <button
        className="ai-toggle"
        type="button"
        aria-expanded={expanded}
        disabled={!!busy}
        onClick={() => setExpanded((v) => !v)}
      >
        <Sparkles size={17} /> AI 提取 <ChevronDown size={16} />
      </button>
      {expanded && (
        <div className="ai-body">
          {chunks === null ? (
            <p role="status">正在读取字幕…</p>
          ) : !chunks.length ? (
            <p>这份笔记没有字幕原文。导入字幕后可以使用模型提取。</p>
          ) : (
            <form onSubmit={analyze}>
              <fieldset disabled={!!busy}>
                <div className="ai-settings-summary">
                  <p>
                    {config?.configured ? (
                      <>
                        <strong>{config.model}</strong>
                        <small>{config.endpoint}</small>
                      </>
                    ) : !isTauri() ? (
                      "请在桌面版中使用模型提取。"
                    ) : (
                      configError ||
                      (config
                        ? "先配置 AI 服务和模型，再发送选中的字幕。"
                        : "正在读取AI 设置…")
                    )}
                  </p>
                  <button
                    className="button small"
                    type="button"
                    onClick={() =>
                      window.dispatchEvent(
                        new Event("fishshow-open-ai-settings"),
                      )
                    }
                  >
                    配置分析模型
                  </button>
                  {configError && (
                    <button
                      type="button"
                      className="button small"
                      onClick={() => setSettingsReload((n) => n + 1)}
                    >
                      重新读取设置
                    </button>
                  )}
                </div>
                {chunks.length > 1 && (
                  <label>
                    字幕片段
                    <select
                      value={chunk}
                      onChange={(e) => {
                        setChunk(Number(e.target.value));
                        setError("");
                        setStatus("");
                      }}
                    >
                      {chunks.map((_, i) => (
                        <option key={i} value={i}>
                          第 {i + 1} 段 / 共 {chunks.length} 段
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {sourceNotice && <p className="muted">{sourceNotice}</p>}
                <details className="ai-source">
                  <summary>
                    查看发送内容 ·{" "}
                    {Array.from(current).length.toLocaleString("zh-CN")} 字字幕
                  </summary>
                  <strong>{entry.item.title}</strong>
                  <pre>{current}</pre>
                </details>
                <div className="ai-submit">
                  <p>
                    将视频标题和本段字幕发送至已保存的接口。在线模型按供应商规则计费。
                  </p>
                  <button
                    className="button primary"
                    disabled={!isTauri() || !config?.configured}
                  >
                    {busy === "request" ? "模型提取中…" : "发送并提取"}
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          {result && chunks?.length ? (
            <div className="ai-review">
              <h3>核对提取结果</h3>
              <p>
                {result.model} · 字幕片段 {result.part}
              </p>
              {!points.length && !tools.length && (
                <p>本段没有可与字幕原文核对的结果。</p>
              )}
              {points.map((point, i) => (
                <div className="ai-candidate" key={i}>
                  <input
                    type="checkbox"
                    checked={point.selected}
                    aria-label={`选择摘要内容 ${i + 1}`}
                    disabled={!!busy}
                    onChange={(e) =>
                      setPoints((rows) =>
                        rows.map((row, n) =>
                          n === i
                            ? { ...row, selected: e.target.checked }
                            : row,
                        ),
                      )
                    }
                  />
                  <div>
                    <label>
                      摘要内容 {i + 1}
                      <textarea
                        maxLength={700}
                        rows={2}
                        value={point.text}
                        disabled={!!busy}
                        onChange={(e) =>
                          setPoints((rows) =>
                            rows.map((row, n) =>
                              n === i ? { ...row, text: e.target.value } : row,
                            ),
                          )
                        }
                      />
                    </label>
                    <blockquote>{citation(point)}</blockquote>
                  </div>
                </div>
              ))}
              {tools.map((tool, i) => (
                <div className="ai-candidate" key={i}>
                  <input
                    type="checkbox"
                    checked={tool.selected}
                    aria-label={`选择工具 ${tool.name}`}
                    disabled={!!busy}
                    onChange={(e) =>
                      setTools((rows) =>
                        rows.map((row, n) =>
                          n === i
                            ? { ...row, selected: e.target.checked }
                            : row,
                        ),
                      )
                    }
                  />
                  <div>
                    <label>
                      工具名称
                      <input
                        maxLength={100}
                        value={tool.name}
                        disabled={!!busy}
                        onChange={(e) =>
                          setTools((rows) =>
                            rows.map((row, n) =>
                              n === i ? { ...row, name: e.target.value } : row,
                            ),
                          )
                        }
                      />
                    </label>
                    <label>
                      工具用途
                      <input
                        maxLength={700}
                        value={tool.description}
                        disabled={!!busy}
                        onChange={(e) =>
                          setTools((rows) =>
                            rows.map((row, n) =>
                              n === i
                                ? { ...row, description: e.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                    </label>
                    {tool.url && <small>{tool.url}</small>}
                    <blockquote>{citation(tool)}</blockquote>
                  </div>
                </div>
              ))}
              {result.discarded > 0 && (
                <p>
                  已略过 {result.discarded}{" "}
                  条重复、格式不符或缺少原文依据的结果。
                </p>
              )}
              {!!(points.length || tools.length) && (
                <button
                  className="button primary"
                  type="button"
                  onClick={apply}
                  disabled={!!busy || !selected}
                >
                  将所选内容加入笔记
                </button>
              )}
            </div>
          ) : null}
          {status && <p role="status">{status}</p>}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
