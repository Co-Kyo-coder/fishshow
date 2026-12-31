import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Bookmark,
  Clapperboard,
  ListChecks,
  RefreshCw,
  Sparkles,
  Tags,
  Trash2,
  Video as VideoIcon,
} from "lucide-react";
import { desktop } from "../api";
import { displayedSource } from "../reading";
import { readableCount, type Video } from "../daily/domain";
import { dismissError, snapshot } from "../daily/engine";
import { readMaterials } from "../daily/storage";
import {
  collectionStatus,
  batchTargets,
  processSelected,
  partLabel,
  removeVideos,
  type VideoRow,
} from "../daily/videoIndex";
import { Modal } from "./common";
import type { Ask } from "./DailyDetail";
import type { AISettings } from "./SubtitleAISettings";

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
  const collected = collectionStatus(row);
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
            collected === undefined
              ? "已添加"
              : collected
                ? "已采集"
                : "未采集",
            note ? "有笔记" : null,
            note?.item.tools.length ? note.item.tools.length + " 个工具" : null,
            ...v.keywords,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
        {!!(v.customTags?.length || v.tags?.length) && (
          <small className="video-list-tags">
            <Tags size={12} aria-hidden />
            {[...(v.customTags ?? []), ...(v.tags ?? [])].join(" · ")}
          </small>
        )}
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
        及其自定义标签、字幕、总结、截图和其他素材。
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

// Keep the originally selected records for the final revision check.
// Both the toolbar and the detail pane must target the same visible items.
export function useVideoSelection(rows: VideoRow[], filter: string | null) {
  const [selection, setSelection] = useState<Map<string, VideoRow> | null>(
    null,
  );
  useLayoutEffect(() => {
    setSelection((previous) =>
      previous && filter !== null ? new Map() : null,
    );
  }, [filter]);
  const chosen = selection
    ? rows.flatMap((row) => selection.get(row.video.id) ?? [])
    : [];
  return { selection, setSelection, chosen };
}

type ListProps = {
  rows: VideoRow[];
  currentId: string;
  ranked: boolean;
  multi: ReturnType<typeof useVideoSelection>;
  confirmBatch?: Ask;
  ai?: AISettings;
  configure: () => void;
  busy: boolean;
  select: (video: Video, button: HTMLButtonElement) => void;
  editTags: () => void;
  shoot: (rows: VideoRow[]) => void;
  onRemoved: (rows: VideoRow[]) => void;
};

export function VideoList({
  rows,
  currentId,
  ranked,
  multi,
  confirmBatch,
  ai,
  configure,
  busy,
  select,
  editTags,
  shoot,
  onRemoved,
}: ListProps) {
  const { selection, setSelection, chosen } = multi;
  const [review, setReview] = useState<VideoRow[]>();
  const all = chosen.length === rows.length;
  const targets = confirmBatch ? batchTargets(chosen, "collect").length : 0;
  const summaries = confirmBatch ? batchTargets(chosen, "summarize") : [];
  async function startCollection() {
    if (!targets || busy || !confirmBatch) return;
    const ok = await confirmBatch(
      `已选 ${chosen.length} 条，预计采集 ${targets} 条。将跳过已有素材、重复分 P 和没有可用 B 站链接的条目。请确认你有权读取这些视频。将依次获取标签、简介、评论、字幕和画面，缺字幕时尝试本地转录，不会调用 AI 总结。自动快速识别画面。若启用自动图片 AI，每条另有最多 13 次图片请求，可能产生费用。`,
    );
    if (!ok) return;
    setSelection(null);
    void processSelected(chosen, { kind: "collect" });
  }
  async function startSummary() {
    if (!summaries.length || busy || !confirmBatch) return;
    if (!ai?.configured || ai.revision === undefined) {
      if (
        await confirmBatch(
          "批量总结需要先设置 AI 模型。现在打开「AI 设置」吗？",
        )
      )
        configure();
      return;
    }
    const count = summaries.length;
    const fetchMissing = summaries.some(
      (row) => row.video.url && !collectionStatus(row),
    );
    const ok = await confirmBatch(
      `已选 ${chosen.length} 条，预计总结 ${count} 条。已有总结和重复分 P 会跳过。` +
        (fetchMissing
          ? "请确认你有权读取这些视频。缺少素材的 B 站视频会先采集，缺字幕时尝试本地转录。"
          : "") +
        `将把标题、字幕或转录、简介和评论发给 ${ai.model}（${ai.endpoint}）。` +
        "将补做快速识别，可能按字幕提示读取视频片段，请确认有权读取。若启用自动图片 AI，每条另有最多 13 次图片请求。文字总结" +
        `每条最多 7 次模型请求${count > 1 ? `，合计最多 ${count * 7} 次` : ""}，可能产生费用。继续吗？`,
    );
    if (!ok) return;
    setSelection(null);
    void processSelected(chosen, {
      kind: "summarize",
      revision: ai.revision,
      fetchMissing,
    });
  }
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
            <div className="video-list-actions">
              {confirmBatch && (
                <>
                  <button
                    className="button primary small"
                    disabled={!desktop || busy || !targets}
                    onClick={() => void startCollection()}
                  >
                    <RefreshCw size={15} />
                    批量采集
                  </button>
                  <button
                    className="button primary small"
                    disabled={!desktop || busy || !summaries.length}
                    onClick={() => void startSummary()}
                  >
                    <Sparkles size={15} />
                    批量总结
                  </button>
                  <button
                    className="button small shoot-video"
                    disabled={busy || !chosen.length || chosen.length > 12}
                    onClick={() => shoot(chosen)}
                  >
                    <Clapperboard size={15} />
                    拍视频
                  </button>
                </>
              )}
              <button
                className="button small"
                disabled={busy || !chosen.length}
                onClick={editTags}
                title="手动添加、AI 打标或移除标签"
              >
                <Tags size={15} />
                批量打标
              </button>
              <button
                className="button small danger-text"
                disabled={busy || !chosen.length}
                onClick={() => setReview(chosen)}
              >
                <Trash2 size={15} />
                删除所选
              </button>
            </div>
            {confirmBatch && chosen.length > 12 && (
              <small>一次拍摄最多选择 12 条视频。</small>
            )}
            {confirmBatch && chosen.length > 0 && !summaries.length && (
              <small>所选视频已有总结，或缺少素材和可用的 B 站链接。</small>
            )}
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
