import { useCallback, useEffect, useRef, useState } from "react";
import { Captions, NotebookPen, Pencil, Trash2 } from "lucide-react";
import type { Video } from "../daily/domain";
import { saveManualNote } from "../daily/newNote";
import { openVideoNote } from "../daily/notes";
import {
  displayedSource,
  readingError,
  saveReading,
  type ReadingItem,
  type SavedReading,
} from "../reading";
import { Modal } from "./common";
import { NoteEditor } from "./readings/NoteEditor";
import { ReadingActions } from "./ReadingActions";
import { VideoAnalysis } from "./VideoAnalysis";

type Props = {
  video: Video;
  note?: SavedReading;
  transcript: string;
  ask: (msg: string) => Promise<boolean>;
  onSaved: (entry: SavedReading) => void;
  onRemove: (entry: SavedReading) => void;
  onDirty: (dirty: boolean) => void;
  busy: boolean;
};

type EditorTarget = { video: Video; base?: SavedReading };

export function VideoNotes({
  video,
  note,
  transcript,
  ask,
  onSaved,
  onRemove,
  onDirty,
  busy,
}: Props) {
  // Keep the revision the editor opened, even if a refresh updates the page.
  const [editing, setEditing] = useState<EditorTarget>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = useRef(false);
  const mounted = useRef(false);
  const notifyDirty = useRef(onDirty);
  notifyDirty.current = onDirty;
  const markDirty = useCallback((value: boolean) => {
    if (value === dirty.current) return;
    dirty.current = value;
    notifyDirty.current(value);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      markDirty(false);
    };
  }, [markDirty]);

  async function close() {
    if (saving) return;
    if (dirty.current && !(await ask("放弃尚未保存的笔记修改？"))) return;
    markDirty(false);
    setEditing(undefined);
  }

  async function save(item: ReadingItem, target: EditorTarget) {
    const { base } = target;
    if (target.video.id !== video.id || (base && item.id !== base.id))
      throw new Error("当前笔记已更改，请重新打开后编辑。");
    setSaving(true);
    try {
      const entry = base
        ? await saveReading(item, base.origin, {
            expectedRevision: base.revision,
          })
        : await saveManualNote(target.video, item);
      if (mounted.current) {
        markDirty(false);
        setEditing(undefined);
        onSaved(entry);
      }
      window.dispatchEvent(new Event("fishshow-readings-changed"));
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function extract() {
    setSaving(true);
    setError("");
    try {
      const entry = await openVideoNote(video);
      if (!entry) throw new Error("未找到可用字幕，请重新打开视频或补充字幕。");
      if (mounted.current) onSaved(entry);
    } catch (reason) {
      if (mounted.current) setError(readingError(reason));
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  const disabled = busy || saving;
  const hasText = !!transcript.trim();
  return (
    <section className="video-notes" aria-label="阅读笔记">
      {note ? (
        <>
          <section className="reading-detail">
            <div className="reading-toolbar">
              <span className="flat-label reading-type">
                <Captions size={15} />
                {note.origin === "local" && !hasText
                  ? "本地笔记"
                  : displayedSource(note.origin)}
              </span>
              <div className="reading-controls">
                <button
                  type="button"
                  className="button small"
                  disabled={disabled}
                  onClick={() => setEditing({ video, base: note })}
                >
                  <Pencil size={14} /> 编辑笔记
                </button>
                <button
                  type="button"
                  className="button small"
                  disabled={disabled}
                  title="移除笔记"
                  aria-label="移除笔记"
                  onClick={() => onRemove(note)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
            <p className="reading-summary">{note.item.summary}</p>
          </section>
          <VideoAnalysis
            key={note.id + ":" + note.revision}
            entry={note}
            fallbackTranscript={transcript}
            onSave={(item) => save(item, { video, base: note })}
          />
          <ReadingActions key={note.id} item={note.item} />
        </>
      ) : (
        <div className="video-notes-empty">
          <p>
            {hasText
              ? "将字幕原文、摘要和工具链接保存在本机。"
              : "还没有字幕，可以先手动写笔记。"}
          </p>
          {hasText && (
            <button
              type="button"
              className="button primary"
              disabled={disabled}
              onClick={() => void extract()}
            >
              <NotebookPen size={16} />
              {saving && !editing ? "正在保存…" : "保存为笔记"}
            </button>
          )}
          {(!hasText || error) && (
            <button
              type="button"
              className="button primary"
              disabled={disabled}
              onClick={() => setEditing({ video })}
            >
              <Pencil size={16} /> 新建笔记
            </button>
          )}
          {error && (
            <p role="alert" className="notice error">
              {error}
            </p>
          )}
        </div>
      )}
      {editing && (
        <Modal title="编辑笔记" close={() => void close()}>
          <NoteEditor
            entry={
              editing.base ?? {
                item: {
                  id: "",
                  title: editing.video.title,
                  sourceUrl: editing.video.url || editing.video.reference || "",
                  summary: "",
                  points: [],
                  tools: [],
                },
              }
            }
            onSave={(item) => save(item, editing)}
            onCancel={() => void close()}
            onDirty={markDirty}
          />
        </Modal>
      )}
    </section>
  );
}
