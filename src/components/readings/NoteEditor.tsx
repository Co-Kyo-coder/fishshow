import { useEffect, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import {
  readingError,
  webUrl,
  type ReadingItem,
  type SavedReading,
} from "../../reading";

export function NoteEditor({
  entry,
  onSave,
  onCancel,
  onDirty,
}: {
  entry: Pick<SavedReading, "item">;
  onSave: (item: ReadingItem) => Promise<void>;
  onCancel: () => void;
  onDirty: (value: boolean) => void;
}) {
  const [title, setTitle] = useState(entry.item.title);
  const [summary, setSummary] = useState(entry.item.summary);
  const [points, setPoints] = useState(entry.item.points.join("\n"));
  const [tools, setTools] = useState(entry.item.tools);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const dirty =
    title !== entry.item.title ||
    summary !== entry.item.summary ||
    points !== entry.item.points.join("\n") ||
    JSON.stringify(tools) !== JSON.stringify(entry.item.tools);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setError("");
    setPending(true);
    try {
      if (!title.trim()) throw new Error("请填写笔记标题。");
      const list =
        points === entry.item.points.join("\n")
          ? entry.item.points
          : points
              .split("\n")
              .map((p) => p.trim())
              .filter(Boolean);
      const candidates = tools.map((tool) => {
        const name = tool.name.trim(),
          url = webUrl(tool.url);
        if (!name) throw new Error("请填写工具名称，或移除该工具。");
        if (tool.url.trim() && !url)
          throw new Error("工具链接须使用 HTTP 或 HTTPS。");
        return { ...tool, name, url };
      });
      if (!summary.trim() && !list.length && !candidates.length)
        throw new Error("请填写摘要或添加工具。");
      await onSave({
        ...entry.item,
        title: title.trim(),
        summary: summary.trim(),
        points: list,
        tools: candidates,
      });
    } catch (reason) {
      setError(readingError(reason));
    } finally {
      setPending(false);
    }
  }
  function updateTool(
    index: number,
    key: "name" | "url" | "description",
    value: string,
  ) {
    setTools((current) =>
      current.map((tool, i) =>
        i === index ? { ...tool, [key]: value } : tool,
      ),
    );
  }
  return (
    <form className="reading-form card" onSubmit={submit} inert={pending}>
      <label>
        笔记标题
        <input
          value={title}
          required
          maxLength={300}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        摘要
        <textarea
          rows={3}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
      {entry.item.points.length > 0 && (
        <label>
          旧版摘录（每行一条）
          <textarea
            rows={4}
            value={points}
            onChange={(e) => setPoints(e.target.value)}
          />
        </label>
      )}
      <div className="reading-toolbar">
        <h3>提到的工具</h3>
        <button
          className="button small"
          type="button"
          onClick={() =>
            setTools([...tools, { name: "", url: "", description: "" }])
          }
        >
          <Plus size={14} />
          添加工具
        </button>
      </div>
      {tools.map((tool, index) => (
        <fieldset className="reading-tool-edit" key={index}>
          <legend>工具 {index + 1}</legend>
          <div className="reading-form-row">
            <label>
              工具名称
              <input
                required
                value={tool.name}
                onChange={(e) => updateTool(index, "name", e.target.value)}
              />
            </label>
            <label>
              工具链接（选填）
              <input
                type="url"
                value={tool.url}
                onChange={(e) => updateTool(index, "url", e.target.value)}
              />
            </label>
          </div>
          <label>
            用途（选填）
            <input
              value={tool.description}
              onChange={(e) => updateTool(index, "description", e.target.value)}
            />
          </label>
          <button
            className="text-link"
            type="button"
            onClick={() => setTools(tools.filter((_, i) => i !== index))}
          >
            <X size={13} />
            移除此工具
          </button>
        </fieldset>
      ))}
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <div className="reading-form-actions">
        <button
          className="button"
          disabled={pending}
          type="button"
          onClick={onCancel}
        >
          取消编辑
        </button>
        <button className="button primary" disabled={pending}>
          保存笔记
        </button>
      </div>
    </form>
  );
}
