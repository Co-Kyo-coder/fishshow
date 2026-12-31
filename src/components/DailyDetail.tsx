import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  AudioLines,
  Captions,
  Bookmark,
  ChevronDown,
  Download,
  FilePenLine,
  Image as Picture,
  LoaderCircle,
  MessageSquareText,
  NotebookPen,
  Pin,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { desktop } from "../api";
import { readTranscript, readingError, type SavedReading } from "../reading";
import {
  clockTime,
  readableCount,
  type Materials,
  type Video,
} from "../daily/domain";
import { TranscriptDialog } from "./TranscriptDialog";
import {
  processVideo,
  readScreen,
  retryFrames,
  removeVideo,
  toggleSaved,
  transcribeVideo,
  activateTranscript,
  downloadVideo,
  snapshot,
} from "../daily/engine";
import { ensureVideo, partLabel, type VideoRow } from "../daily/videoIndex";
import { VideoNotes } from "./VideoNotes";
import { VideoTags, type TagRequest } from "./VideoTags";
import { TranscriptSource } from "./readings/TranscriptSource";
import { downloadReport } from "../daily/export";
import { readMaterials } from "../daily/storage";
import type { AISettings } from "./SubtitleAISettings";
import { MaterialForm } from "./DailyForms";
import { Modal } from "./common";
import { WebLink } from "./WebLink";
import { ScreenRecognition } from "./ScreenRecognition";
import { CopyText } from "./CopyText";
import { screenLinks, type ScreenAction } from "../daily/recognition";

export type Ask = (message: string) => Promise<boolean>;

function Comments({
  rows,
  pinned = false,
}: {
  rows: Materials["comments"];
  pinned?: boolean;
}) {
  if (!rows.length) return null;
  return (
    <section className={pinned ? "daily-pinned" : "daily-comments"}>
      <h3>
        {pinned ? (
          <>
            <Pin size={16} aria-hidden />
            置顶评论
          </>
        ) : (
          "评论"
        )}
        {rows.length > 1 && `（${rows.length}）`}
      </h3>
      {rows.map((c, i) => (
        <div key={i} className="daily-comment">
          <pre>{c.text}</pre>
          <div className="daily-row">
            <small>
              {c.manual ? "手动补充" : c.likes.toLocaleString() + " 赞"}
            </small>
            <CopyText text={c.text} label={pinned ? "复制置顶评论" : "复制"} />
          </div>
        </div>
      ))}
    </section>
  );
}

export function DailyDetail({
  row,
  editTags,
  tagSelection,
  filterTag,
  ask,
  ai,
  configure,
  onSaved,
  onRemove,
  onDirty,
  focus,
  version,
  busy: processing,
  progress,
}: {
  row: VideoRow;
  editTags: (mode: TagRequest["mode"], tag?: string) => void;
  tagSelection?: number;
  filterTag: (value: string) => void;
  ask: Ask;
  ai?: AISettings;
  configure: () => void;
  onSaved: (entry: SavedReading) => void;
  onRemove: (entry: SavedReading) => void;
  onDirty: (value: boolean) => void;
  focus?: { tab: "notes" | "transcript" };
  version: number;
  busy: boolean;
  progress: string;
}) {
  const { video, note, persisted } = row;
  const { id, url } = video;
  const [edit, setEdit] = useState<{ video: Video; data: Materials }>();
  const [data, setData] = useState<Materials>();
  const [original, setOriginal] = useState("");
  const [subtitleQuery, setSubtitleQuery] = useState("");
  const [speech, setSpeech] = useState<"local" | "remote">();
  const [selectedVersion, setSelectedVersion] = useState("current");
  const [downloaded, setDownloaded] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = processing || pending;
  const [zoom, setZoom] = useState(-1);
  const [tab, setTab] = useState<"digest" | "source">(
    focus?.tab === "transcript" ? "source" : "digest",
  );
  // Mount the editor on first use and preserve any extraction preview while
  // the reader checks the transcript or folds the notes.
  const [notes, setNotes] = useState<"unseen" | "open" | "closed">(
    focus?.tab === "notes" ? "open" : "unseen",
  );
  useEffect(() => {
    if (focus?.tab === "notes") {
      setTab("digest");
      setNotes("open");
    } else if (focus?.tab === "transcript") {
      setTab("source");
      currentText();
    }
  }, [focus]);
  useEffect(() => {
    let live = true;
    Promise.all([readMaterials(id), note ? readTranscript(note.id) : undefined])
      .then(([materials, saved]) => {
        if (live) {
          setData(materials);
          setOriginal(saved ?? "");
        }
      })
      .catch((reason) => {
        if (live) setError(readingError(reason));
      });
    return () => {
      live = false;
    };
  }, [id, version, note?.id, note?.revision, focus]);
  if (!data) return <p role="status">{error || "正在读取视频资料…"}</p>;
  const { digest, description, comments, frames } = data;
  const transcript = data.transcript.trim() ? data.transcript : original;
  const different =
    !!original && !!data.transcript.trim() && original !== data.transcript;
  const history = data.transcriptHistory ?? [];
  const alternative = history[Number(selectedVersion)];
  const text =
    alternative?.transcript ??
    (different && showOriginal ? original : transcript);
  const source = alternative
    ? alternative.source || "历史字幕"
    : (different && showOriginal) || (!data.transcript.trim() && original)
      ? "笔记原文"
      : data.source || "字幕或转录";
  const hasText = !!(
    transcript.trim() ||
    description.trim() ||
    comments.length
  );
  const hasSources = hasText || frames.length > 0 || data.warnings.length > 0;
  const title = note?.item.title || video.title;
  const reference = url || video.reference || note?.item.sourceUrl;
  // Viewing a note never copies data or contacts a service. Only user actions
  // that need an editable material record can create or complete that record.
  async function withVideo(action: (entry: Video) => Promise<unknown>) {
    if (busy) return;
    setPending(true);
    setError("");
    try {
      const entry =
        !row.persisted || (!data?.transcript.trim() && original.trim())
          ? await ensureVideo(row)
          : video;
      await action(entry);
    } catch (reason) {
      setError(readingError(reason));
    } finally {
      setPending(false);
    }
  }
  const observedLinks =
    tab === "digest"
      ? [...new Set(data.recognition?.items.flatMap(screenLinks))]
      : [];
  async function handleScreen(action: ScreenAction) {
    if (busy) return false;
    setPending(true);
    try {
      const entry =
        !row.persisted || (!data?.transcript.trim() && original.trim())
          ? await ensureVideo(row)
          : video;
      return await readScreen(entry, action, ask);
    } finally {
      setPending(false);
    }
  }
  async function download() {
    if (
      !(await ask(
        "请确认你有权下载此视频。选择保存位置后，将获取当前分 P 可用的音视频并封装为 MP4，最高 1080p。不会覆盖已有文件。",
      ))
    )
      return;
    setDownloaded("");
    setError("");
    const saved = await downloadVideo(video);
    if (saved) setDownloaded(saved);
    else if (snapshot().error) setError(snapshot().error);
  }
  function currentText() {
    setSelectedVersion("current");
    setShowOriginal(false);
    setSubtitleQuery("");
  }
  async function collect() {
    if (
      await ask(
        "请确认你有权读取该视频。将联网获取标签、公开简介、置顶评论、热门评论、可用字幕和画面，没有可用字幕时才会临时获取音轨并在本机转录。将快速识别画面。若启用自动图片 AI，最多发送 13 张截图，可能产生费用。资料文字或置顶状态变化后需要重新生成总结。",
      )
    ) {
      setTab("source");
      currentText();
      await withVideo(() => processVideo(id, { fetch: true }));
    }
  }
  async function analyze() {
    if (!ai?.configured || ai.revision === undefined) {
      configure();
      return;
    }
    const fetch = !hasSources && !!url;
    const scope = fetch
      ? "确认有权读取该视频后，将采集字幕、简介、置顶评论、热门评论和画面。无字幕时尝试本地转录，未取得正文时将仅根据可用文字生成。"
      : !transcript.trim()
        ? "没有字幕或转录，本次仅整理简介和评论。"
        : "";
    if (
      await ask(
        scope +
          "将补做快速识别，可能按字幕提示读取视频片段，请确认有权读取。图片 AI 遵循独立设置。将把视频标题、字幕或转录、简介和评论发送给 " +
          ai.model +
          "（" +
          ai.endpoint +
          "）。每条视频最多 7 次总结请求。若已启用自动图片 AI，另有最多 13 次图片请求，可能产生费用。继续吗？",
      )
    ) {
      setTab("digest");
      await withVideo(() => processVideo(id, { fetch, revision: ai.revision }));
    }
  }
  return (
    <article className="daily-detail card">
      <header>
        <div className="daily-meta">
          {video.keywords.map((w) => (
            <span className="daily-tag" key={w}>
              {w}
            </span>
          ))}
          {reference ? (
            <WebLink url={reference}>
              原视频 <ArrowUpRight size={13} />
            </WebLink>
          ) : (
            <span>本地资料</span>
          )}
          <div className="daily-icons">
            <button
              className="icon-button"
              aria-pressed={!!video.saved}
              title={video.saved ? "取消收藏" : "收藏视频"}
              aria-label={video.saved ? "取消收藏" : "收藏视频"}
              disabled={busy}
              onClick={() => void withVideo(() => toggleSaved(id))}
            >
              <Bookmark
                size={17}
                fill={video.saved ? "currentColor" : "none"}
              />
            </button>
            {digest && (
              <button
                className="icon-button"
                title="导出图文 HTML"
                aria-label="导出图文 HTML"
                onClick={() => downloadReport(video, data)}
              >
                <Download size={17} />
              </button>
            )}
            {persisted && (
              <button
                className="icon-button"
                title="移除视频"
                aria-label="移除视频"
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask(
                      "从本机移除《" +
                        video.title +
                        "》及其自定义标签、总结、截图和素材？笔记和原文件会保留，匹配订阅的视频以后可能再次出现在榜单中。",
                    )
                  )
                    void removeVideo(id);
                }}
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        </div>
        <h2>{title}</h2>
        <div className="daily-meta">
          {video.author && <span>{video.author}</span>}
          {!!video.publishedAt && (
            <>
              <span title={video.views + " 次播放"}>
                {readableCount(video.views)} 播放
              </span>
              <span>
                {new Date(video.publishedAt * 1000).toLocaleString("zh-CN", {
                  hour12: false,
                })}
              </span>
            </>
          )}
          {video.duration && <span>{video.duration}</span>}
        </div>
        <VideoTags
          row={row}
          busy={busy}
          edit={editTags}
          selection={tagSelection}
          filter={filterTag}
        />
      </header>
      <div
        className="daily-tabs detail-tabs"
        role="group"
        aria-label="视频内容"
      >
        <button
          aria-pressed={tab === "digest"}
          onClick={() => setTab("digest")}
        >
          总结
        </button>
        <button
          aria-pressed={tab === "source"}
          onClick={() => setTab("source")}
        >
          原始资料 · {comments.length} 条评论
        </button>
      </div>
      {progress ? (
        <p role="status" className="daily-working">
          <LoaderCircle className="spin-daily" size={16} />
          {progress}…
        </p>
      ) : (
        <div className="button-row daily-actions">
          {tab === "digest" && (hasText || (!hasSources && url)) && (
            <button
              className="button primary small"
              disabled={busy || !desktop}
              onClick={analyze}
            >
              <Sparkles size={15} />
              {!ai?.configured
                ? "设置总结模型"
                : digest
                  ? "重新总结"
                  : hasText
                    ? "生成长短总结"
                    : "采集并总结"}
            </button>
          )}
          {tab === "source" && url && (
            <button
              className={
                transcript.trim() ? "button small" : "button primary small"
              }
              disabled={busy || !desktop}
              onClick={() => setSpeech("remote")}
            >
              <Captions size={15} />
              {transcript.trim() ? "重新获取字幕" : "获取字幕"}
            </button>
          )}
          {tab === "source" && (
            <button
              className="button small"
              disabled={busy || !desktop}
              onClick={() => setSpeech("local")}
            >
              <AudioLines size={15} />
              转录本地文件
            </button>
          )}
          {url && (
            <button
              className="button small"
              disabled={busy || !desktop}
              onClick={collect}
            >
              <RefreshCw size={14} />
              {hasSources ? "重新采集" : "仅采集素材"}
            </button>
          )}
          <button
            className="button small"
            disabled={busy}
            onClick={() =>
              void withVideo(async (entry) =>
                setEdit({ video: entry, data: await readMaterials(id) }),
              )
            }
          >
            <FilePenLine size={15} />
            补充素材
          </button>
          {url && (
            <button
              className="button small"
              disabled={busy || !desktop}
              onClick={() => void download()}
            >
              <Download size={15} />
              下载视频
            </button>
          )}
        </div>
      )}
      {downloaded && (
        <p role="status" className="notice info">
          已保存视频 · {downloaded}
        </p>
      )}
      {speech && (
        <TranscriptDialog
          remote={speech === "remote"}
          oldText={!!transcript.trim()}
          close={() => setSpeech(undefined)}
          start={(file, options) => {
            setSpeech(undefined);
            void withVideo(async (entry) => {
              const refresh = file === null && !!transcript.trim();
              if (await transcribeVideo(entry, file, options, refresh))
                currentText();
              else if (snapshot().error) setError(snapshot().error);
            });
          }}
        />
      )}
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      {data.warnings.length > 0 && (
        <div className="daily-warnings">
          {data.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
          {url && persisted && !frames.length && (
            <div className="button-row">
              <button
                className="button small"
                disabled={busy || !desktop}
                onClick={async () => {
                  if (
                    await ask(
                      "确认有权读取该视频后，将联网补采最多三张画面。会快速识别画面，图片 AI 遵循独立设置。保留现有字幕、简介、评论、笔记和总结。",
                    )
                  ) {
                    setError("");
                    await retryFrames(video);
                  }
                }}
              >
                <Picture size={15} />
                仅补采画面
              </button>
            </div>
          )}
        </div>
      )}
      <div className="daily-notebook" hidden={tab !== "digest"}>
        <button
          className="notes-toggle"
          aria-label="笔记"
          aria-expanded={notes === "open"}
          onClick={() => setNotes(notes === "open" ? "closed" : "open")}
        >
          <NotebookPen size={17} />
          笔记
          <span>
            {notes === "open" ? "收起" : note ? "查看笔记" : "添加笔记"}
          </span>
          <ChevronDown size={16} />
        </button>
        {notes !== "unseen" && (
          <div hidden={notes !== "open"}>
            <VideoNotes
              video={video}
              note={note}
              transcript={transcript}
              ask={ask}
              onSaved={onSaved}
              onRemove={onRemove}
              onDirty={onDirty}
              busy={busy}
            />
          </div>
        )}
      </div>
      {tab === "source" && (
        <>
          <Comments rows={comments.filter((c) => c.pinned)} pinned />
          <ScreenRecognition
            video={video}
            data={
              data.transcript.trim() || !original
                ? data
                : { ...data, transcript: original }
            }
            busy={busy}
            ask={ask}
            onAction={handleScreen}
          />
          <section className="video-text" aria-label="字幕原文">
            <div className="daily-row">
              <h3>字幕</h3>
              {source !== "字幕" && <small>{source}</small>}
              {video.bvid && url && <small>{partLabel(video)}</small>}
              {text && <CopyText text={text} label="复制全文" />}
            </div>
            {history.length > 0 && (
              <div className="transcript-history">
                <label>
                  字幕版本
                  <select
                    value={alternative ? selectedVersion : "current"}
                    onChange={(e) => {
                      setSelectedVersion(e.target.value);
                      setShowOriginal(false);
                      setSubtitleQuery("");
                    }}
                  >
                    <option value="current">
                      当前 · {data.source || "字幕"}
                    </option>
                    {history.map((old, i) => (
                      <option key={i} value={String(i)}>
                        历史 {i + 1} · {old.source || "原文"}
                      </option>
                    ))}
                  </select>
                </label>
                {alternative && (
                  <button
                    className="text-link"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        !(await ask(
                          "将这个版本设为当前字幕？原版本仍会保留，已有总结需要重新生成。",
                        ))
                      )
                        return;
                      void withVideo(async (entry) => {
                        if (
                          await activateTranscript(
                            entry,
                            Number(selectedVersion),
                          )
                        )
                          currentText();
                      });
                    }}
                  >
                    设为当前字幕
                  </button>
                )}
              </div>
            )}
            {different &&
              !alternative &&
              !history.some((old) => old.transcript === original) && (
                <button
                  className="text-link"
                  onClick={() => setShowOriginal((v) => !v)}
                >
                  {showOriginal ? "查看当前素材字幕" : "查看笔记保存的原文"}
                </button>
              )}
            {text ? (
              <TranscriptSource
                key={source}
                text={text}
                search={subtitleQuery}
                onSearch={setSubtitleQuery}
                sourceUrl={reference ?? ""}
              />
            ) : (
              <p>
                还没有字幕。
                {url
                  ? "点「获取字幕」先读 B 站字幕，缺少时在本机转录。"
                  : "可转录本地文件，也可以在「补充素材」中导入逐字稿。"}
              </p>
            )}
          </section>
        </>
      )}
      {tab === "digest" && digest && (
        <div className="daily-short">
          <div className="daily-row">
            <h3>短总结</h3>
            <CopyText text={digest.short} label="复制短总结" />
          </div>
          <p>{digest.short}</p>
        </div>
      )}
      {tab === "digest" && data.recognition && (
        <section className="screen-summary" aria-label="画面中的链接">
          <div className="daily-row">
            <h3>
              画面识别
              {observedLinks.length
                ? " · " + observedLinks.length + " 条链接"
                : ""}
            </h3>
            <button className="text-link" onClick={() => setTab("source")}>
              查看截图与识别结果
            </button>
          </div>
          {observedLinks.slice(0, 5).map((link) => (
            <div className="daily-row daily-prompt" key={link}>
              <code>{link}</code>
              <CopyText text={link} label="复制画面链接" />
            </div>
          ))}
          <small>
            {observedLinks.length
              ? "识别结果可能有误，请对照截图核实。"
              : data.recognition.quick?.warnings.length
                ? "部分画面未能识别，可在原始资料中查看详情。"
                : "未发现可直接提取的网址，可查看识别文字和二维码。"}
          </small>
        </section>
      )}
      {frames.length > 0 && (
        <div className="daily-frames">
          {frames.map((frame, i) => (
            <button key={i} onClick={() => setZoom(i)}>
              <img alt={"视频截图 " + (i + 1)} src={frame.src} />
              <span>{clockTime(frame.seconds)}</span>
            </button>
          ))}
        </div>
      )}
      {tab === "digest" ? (
        digest ? (
          <section>
            <div className="daily-row">
              <h3>长总结</h3>
              <CopyText text={digest.long} label="复制长总结" />
            </div>
            <pre>{digest.long}</pre>
            {digest.prompts.map((p, i) => (
              <div className="daily-row daily-prompt" key={i}>
                <span>
                  原文 {i + 1} · {Array.from(p).length} 字
                </span>
                <CopyText text={p} label={"复制原文 " + (i + 1)} />
              </div>
            ))}
            {digest.links.map((url) => (
              <div key={url} className="daily-row daily-prompt">
                <WebLink url={/^www\./i.test(url) ? "https://" + url : url}>
                  {url}
                </WebLink>
                <CopyText text={url} label="复制链接" />
              </div>
            ))}
            <p className="daily-foot">
              {digest.model} ·{" "}
              {new Date(data.generatedAt || 0).toLocaleString("zh-CN")} ·
              请对照原始资料核对关键内容。画面识别结果单独展示，不发送给文字总结模型。
            </p>
          </section>
        ) : !hasSources && !progress ? (
          <div className="daily-hint">
            <MessageSquareText size={24} />
            <h3>还没有总结</h3>
            <p>
              {url
                ? "采集后可以查看字幕、简介、评论和画面。也可以先补充文字素材。"
                : "在「补充素材」中添加字幕、简介或评论后即可生成总结。"}
            </p>
          </div>
        ) : (
          <p className="daily-foot">
            {progress
              ? "请稍候，完成后会自动保存。"
              : hasText
                ? "已保存文字素材，可在上方生成总结。"
                : "暂无可用文字，请补充字幕或简介。"}
          </p>
        )
      ) : (
        <section className="daily-sources">
          <div className="daily-row">
            <h3>视频简介</h3>
            {description && <CopyText text={description} />}
          </div>
          <pre>{description || "暂无简介"}</pre>
          {url && comments.some((c) => !c.manual && c.pinned === undefined) && (
            <p className="daily-foot">
              旧版保存的评论没有置顶标记。点「重新采集」可更新评论和置顶状态。
            </p>
          )}
          <Comments rows={comments.filter((c) => !c.pinned)} />
          {!comments.length && !data.warnings.length && <p>暂无评论</p>}
        </section>
      )}
      {edit && (
        <MaterialForm
          video={edit.video}
          original={edit.data}
          busy={busy}
          saved={() => {
            setEdit(undefined);
            setTab("source");
            currentText();
          }}
          close={() => setEdit(undefined)}
        />
      )}
      {frames[zoom] && (
        <Modal
          title={"画面 · " + clockTime(frames[zoom].seconds)}
          close={() => setZoom(-1)}
        >
          <img className="daily-zoom" src={frames[zoom].src} alt="放大画面" />
          <div className="daily-row">
            <Picture size={15} />
            {url && (
              <WebLink
                url={
                  url +
                  (url.includes("?") ? "&" : "?") +
                  "t=" +
                  Math.floor(frames[zoom].seconds)
                }
              >
                跳到视频该时刻
              </WebLink>
            )}
          </div>
        </Modal>
      )}
    </article>
  );
}
