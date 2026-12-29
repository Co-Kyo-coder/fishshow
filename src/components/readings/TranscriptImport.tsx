import { useEffect, useState, type FormEvent } from "react";
import {
  decodeTranscript,
  fromTranscript,
  readingError,
  transcriptLimit,
  type ReadingItem,
} from "../../reading";

export function TranscriptImport({
  onSave,
  onDirty,
}: {
  onSave: (item: ReadingItem, transcript: string) => Promise<void>;
  onDirty: (value: boolean) => void;
}) {
  const [title, setTitle] = useState("");
  const [source, setSource] = useState("");
  const [transcript, setTranscript] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const dirty = Boolean(title || source || transcript);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await onSave(await fromTranscript(title, source, transcript), transcript);
    } catch (reason) {
      setError(readingError(reason));
    } finally {
      setPending(false);
    }
  }
  async function loadFile(file: File) {
    setError("");
    setPending(true);
    try {
      if (!/\.(?:srt|vtt|txt|md)$/i.test(file.name))
        throw new Error("请选择 SRT、VTT、TXT 或 Markdown 文件。");
      if (file.size > transcriptLimit)
        throw new Error("字幕文件超过 2 MB，请分段导入。");
      const content = decodeTranscript(await file.arrayBuffer());
      if (!content.trim()) throw new Error("文件没有字幕正文。");
      setTranscript(content);
      setTitle((prev) => prev || file.name.replace(/\.[^.]+$/, ""));
    } catch (reason) {
      setError(readingError(reason));
    } finally {
      setPending(false);
    }
  }
  return (
    <form className="reading-form card" onSubmit={submit}>
      <label>
        选择字幕文件
        <input
          type="file"
          accept=".srt,.vtt,.txt,.md"
          disabled={pending}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void loadFile(file);
          }}
        />
      </label>
      <div className="reading-form-row">
        <label>
          视频标题
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={300}
          />
        </label>
        <label>
          视频来源链接（选填）
          <input
            type="url"
            placeholder="https://"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            maxLength={2048}
          />
        </label>
      </div>
      <label>
        字幕或逐字稿
        <textarea
          rows={8}
          placeholder="粘贴字幕，或在上方选择 SRT、VTT、TXT、Markdown 文件。"
          required
          value={transcript}
          onChange={(e) => setTranscript(e.target.value)}
        />
      </label>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <div className="reading-form-actions">
        <button className="button primary" disabled={pending}>
          {pending ? "处理中…" : "提取并保存"}
        </button>
      </div>
    </form>
  );
}
