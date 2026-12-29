import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bookmark, ListChecks, Trash2, Video as VideoIcon } from "lucide-react";
import { displayedSource } from "../reading";
import { readableCount, type Video } from "../daily/domain";
import { dismissError, snapshot } from "../daily/engine";
import { readMaterials } from "../daily/storage";
import { partLabel, removeVideos, type VideoRow } from "../daily/videoIndex";
import { Modal } from "./common";

function Cover({ video }: { video: Video }) {
  const host = useRef<HTMLSpanElement>(null);
  const [failed, setFailed] = useState("");
  const [stills, setStills] = useState<string[]>([]);
  const original = video.cover && video.cover !== failed ? video.cover : "";
  // Older entries already store the frames with the full materials. Only
  // read those for nearby rows, and never copy them into the catalog index.
  useEffect(() => {
    if (original || !host.current) return;
    let visible = false;
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries[entries.length - 1].isIntersecting;
        if (!visible) {
          setStills([]);
          return;
        }
        void readMaterials(video.id)
          .then(({ frames }) => {
            if (!visible || !frames.length) return;
            const middle = Math.floor(frames.length / 2);
            const ordered = [
              frames[middle],
              ...frames.filter((_, i) => i !== middle),
            ];
            setStills(
              ordered
                .map((frame) => frame.src)
                .filter((src) =>
                  /^data:image\/(jpeg|png|webp);base64,/i.test(src),
                ),
            );
          })
          .catch(() => {
            if (visible) setStills([]);
          });
      },
      { rootMargin: "160px" },
    );
    observer.observe(host.current);
    return () => {
      visible = false;
      observer.disconnect();
    };
  }, [video.id, original]);
  const src = original || stills[0];
  return (
    <span className="daily-cover" ref={host}>
      {src ? (
        <img
          className={original ? undefined : "frame-cover"}
          loading="lazy"
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => {
            if (original) setFailed(original);
            else setStills((items) => items.filter((item) => item !== src));
          }}
        />
      ) : (
        <VideoIcon size={23} />
      )}
      {video.duration && <span>{video.duration}</span>}
    </span>
  );
}

function VideoLabel({ row, rank }: { row: VideoRow; rank?: number }) {
  const { video: v, note } = row;
  return (
    <>
      <Cover key={v.revision} video={v} />
      <span className="daily-item">
        <strong>
          {rank !== undefined && <em>{String(rank).padStart(2, "0")}</em>}
          {note?.item.title || v.title}
        </strong>
        <small>
          {v.publishedAt
            ? readableCount(v.views) + " 播放 · " + v.author
            : (v.bvid && v.url.includes("?p=") ? partLabel(v) : v.bvid) ||
              (note ? displayedSource(note.origin) : "本地资料")}
        </small>
        <small>
          {v.saved && <Bookmark size={12} fill="currentColor" />}
          {[
            v.short ? "已总结" : null,
            note ? "有笔记" : v.hasData ? "已添加" : "待采集",
            note?.item.tools.length ? note.item.tools.length + " 个工具" : null,
            ...v.keywords,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </span>
    </>
  );
}

function DeleteDialog({
  rows,
  close,
  removed,
}: {
  rows: VideoRow[];
  close: () => void;
  removed: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const notes = rows.filter((row) => row.note).length;
  async function confirm() {
    if (pending) return;
    setPending(true);
    if (await removeVideos(rows)) removed();
    else {
      setPending(false);
      setError(snapshot().error || "还有视频任务正在进行，请稍后再试。");
      // The modal owns this error while it blocks interaction with the library.
      if (snapshot().error) dismissError();
    }
  }
  return (
    <Modal
      title="删除所选视频"
      close={() => {
        if (!pending) close();
      }}
    >
      <p>
        将从本机视频库删除 <strong>{rows.length} 条视频</strong>
        及其字幕、总结、截图和其他素材。
        {notes > 0 && <strong>同时删除 {notes} 份关联笔记及原文。</strong>}
        此操作无法撤销。
      </p>
      <ul className="video-delete-list">
        {rows.map(({ video, note }) => (
          <li key={video.id}>
            <strong>{note?.item.title || video.title}</strong>
            {(video.bvid || note) && (
              <small>
                {[video.bvid && partLabel(video), note && "含笔记"]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            )}
          </li>
        ))}
      </ul>
      <p className="help-text">
        电脑上的原文件、B
        站收藏夹和已登记工具会保留。符合订阅的视频以后可能重新上榜。
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="button" disabled={pending} onClick={close}>
          取消
        </button>
        <button
          className="button primary"
          disabled={pending}
          onClick={() => void confirm()}
        >
          {pending ? "正在删除…" : "确认删除"}
        </button>
      </div>
    </Modal>
  );
}

type ListProps = {
  rows: VideoRow[];
  currentId: string;
  ranked: boolean;
  filter: string | null;
  busy: boolean;
  select: (video: Video, button: HTMLButtonElement) => void;
  onRemoved: (rows: VideoRow[]) => void;
};

export function VideoList({
  rows,
  currentId,
  ranked,
  filter,
  busy,
  select,
  onRemoved,
}: ListProps) {
  const [selection, setSelection] = useState<Map<string, VideoRow> | null>(
    null,
  );
  const [review, setReview] = useState<VideoRow[]>();
  // Keep the originally selected records for the final revision check.
  // Filtering resets the selection so a hidden video can never be deleted.
  useLayoutEffect(() => {
    setSelection((previous) =>
      previous && filter !== null ? new Map() : null,
    );
  }, [filter]);
  const chosen = selection
    ? rows.flatMap((row) => selection.get(row.video.id) ?? [])
    : [];
  const all = chosen.length === rows.length;
  return (
    <div className="daily-index card" aria-label="视频列表">
      <div className="video-list-controls">
        {selection ? (
          <>
            <label>
              <input
                type="checkbox"
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = chosen.length > 0 && !all;
                }}
                aria-label={`全选筛选结果（${rows.length}）`}
                onChange={(e) =>
                  setSelection(
                    e.target.checked
                      ? new Map(rows.map((row) => [row.video.id, row]))
                      : new Map(),
                  )
                }
              />
              全选
            </label>
            <span>
              已选 {chosen.length} / {rows.length}
            </span>
            <button className="text-link" onClick={() => setSelection(null)}>
              取消多选
            </button>
            <button
              className="button small danger-text"
              disabled={busy || !chosen.length}
              onClick={() => setReview(chosen)}
            >
              <Trash2 size={15} />
              删除所选
            </button>
          </>
        ) : (
          <>
            <strong>{rows.length} 条视频</strong>
            <button
              className="text-link"
              onClick={() => setSelection(new Map())}
            >
              <ListChecks size={16} />
              多选
            </button>
          </>
        )}
      </div>
      {rows.map((row, index) => {
        const { video, note } = row;
        const label = (
          <VideoLabel row={row} rank={ranked ? index + 1 : undefined} />
        );
        return selection ? (
          <label key={video.id} className="video-choice">
            <input
              type="checkbox"
              checked={selection.has(video.id)}
              aria-label={"选择视频 " + (note?.item.title || video.title)}
              onChange={(e) => {
                const next = new Map(selection);
                if (e.target.checked) next.set(video.id, row);
                else next.delete(video.id);
                setSelection(next);
              }}
            />
            {label}
          </label>
        ) : (
          <button
            key={video.id}
            aria-pressed={currentId === video.id}
            onClick={(e) => select(video, e.currentTarget)}
          >
            {label}
          </button>
        );
      })}
      {review && (
        <DeleteDialog
          rows={review}
          close={() => setReview(undefined)}
          removed={() => {
            setReview(undefined);
            setSelection(null);
            onRemoved(review);
          }}
        />
      )}
    </div>
  );
}
