import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, LoaderCircle, Plus, Search, X } from "lucide-react";
import { desktop } from "../api";
import { displayedSource, type SavedReading } from "../reading";
import { localDay, type Video } from "../daily/domain";
import {
  cancelQueue,
  dismissBatchReport,
  dismissError,
  snapshot,
  subscribe,
} from "../daily/engine";
import { collectionStatus, type VideoRow } from "../daily/videoIndex";
import { useVideoRows } from "./useVideoRows";
import { DailyDetail, type Ask } from "./DailyDetail";
import { MaterialForm } from "./DailyForms";
import { VideoList, useVideoSelection } from "./VideoList";
import { TagDialog, TagFilter, type TagRequest } from "./VideoTags";
import { matchesTag } from "../daily/tags";
import { DailyModule } from "./DailyPage";
import type { AISettings } from "./SubtitleAISettings";
import "./daily.css";

const NewsStudio = lazy(() => import("../studio/NewsStudio"));

const scopes = {
  latest: "每日精选",
  all: "全部视频",
  saved: "本地收藏",
};
type Scope = keyof typeof scopes;
const categories = {
  all: { label: "全部", hint: "显示库里的所有视频", empty: "还没有视频" },
  digest: {
    label: "已总结",
    hint: "已生成 AI 总结的视频",
    empty: "还没有生成总结",
  },
  unsummarized: {
    label: "未总结",
    hint: "尚未生成 AI 总结的视频",
    empty: "暂无待总结的视频",
  },
  notes: {
    label: "有笔记",
    hint: "已保存笔记的视频，包括手写笔记",
    empty: "还没有视频笔记",
  },
};
type Category = keyof typeof categories;
const defaultFilters = {
  collection: "all",
  time: "seen",
  start: "",
  end: "",
  tag: "",
};
function matchesFilters(row: VideoRow, filters: typeof defaultFilters) {
  const { collection, time, start, end } = filters;
  if (
    collection !== "all" &&
    collectionStatus(row) !== (collection === "collected")
  )
    return false;
  if (!start && !end) return true;
  const timestamp =
    time === "published" ? row.video.publishedAt * 1000 : row.video.seen;
  if (!timestamp) return false;
  const day = localDay(new Date(timestamp));
  return (!start || day >= start) && (!end || day <= end);
}

function matches({ video: v, note }: VideoRow, terms: string[]) {
  if (!terms.length) return true;
  const item = note?.item;
  const content = [
    v.title,
    v.author,
    v.bvid,
    v.short,
    ...v.keywords,
    ...(v.tags ?? []),
    ...(v.customTags ?? []),
    item?.title,
    item?.summary,
    item?.sourceUrl,
    note && displayedSource(note.origin),
    ...(item?.points ?? []),
    ...(item?.tools ?? []).flatMap((t) => [t.name, t.description, t.url]),
  ]
    .join(" ")
    .toLowerCase();
  return terms.every((term) => content.includes(term));
}

export type VideoTarget =
  { tab: "notes"; noteId: string } | { tab: "transcript"; videoId: string };
function isTarget(row: VideoRow, target: VideoTarget) {
  return target.tab === "notes"
    ? row.note?.id === target.noteId
    : row.video.id === target.videoId;
}

type BrowserProps = {
  shelf: SavedReading[];
  loading: boolean;
  target?: VideoTarget;
  ask: Ask;
  onDirty: (dirty: boolean) => void;
  onStudioDirty: (dirty: boolean) => void;
  onSaved: (note: SavedReading) => void;
  onRemove: (note: SavedReading) => void;
  onRemoved: (rows: VideoRow[]) => void;
  visible: boolean;
  subscriptionDirty: boolean;
  onSubscriptionDirty: (value: boolean) => void;
  configure: () => void;
  inbox: () => void;
  importActions: (empty: boolean) => ReactNode;
  backToSources?: () => void;
};
export function VideoBrowser({
  shelf,
  loading,
  target,
  ask,
  onDirty,
  onStudioDirty,
  onSaved,
  onRemove,
  onRemoved,
  visible,
  subscriptionDirty,
  onSubscriptionDirty,
  configure,
  inbox,
  importActions,
  backToSources,
}: BrowserProps) {
  const {
    db,
    progress,
    active,
    queued,
    version,
    error,
    ready,
    batchReport: report,
  } = useSyncExternalStore(subscribe, snapshot);
  const busy = !!progress;
  const [ai, setAI] = useState<AISettings>();
  const [setupError, setSetupError] = useState("");
  const [adding, setAdding] = useState(false);
  const [scope, setScope] = useState<Scope>("latest");
  const [category, setCategory] = useState<Category>("all");
  const [selected, setSelected] = useState("");
  const [word, setWord] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(defaultFilters);
  const [tagEditor, setTagEditor] = useState<TagRequest>();
  const [shooting, setShooting] = useState<VideoRow[]>();
  const [tagResult, setTagResult] = useState("");
  const { collection, time, start, end, tag } = filters;
  const { list, checking, indexError } = useVideoRows(
    db.videos,
    shelf,
    collection !== "all",
  );
  const filtered = !!(
    search || word || tag || collection !== "all" || start || end
  );
  const invalidDates = !!(start && end && start > end);
  const firstDaily = scope === "latest" && !db.prefs.keywords.length;
  const empty =
    scope === "all" && category === "all" && !list.length && !loading && ready;
  useEffect(() => {
    let request = 0;
    function sync() {
      if (!desktop) return;
      const token = ++request;
      invoke<AISettings>("get_ai_settings")
        .then((settings) => {
          if (token === request) {
            setAI(settings);
            setSetupError("");
          }
        })
        .catch((reason) => {
          if (token === request) {
            setAI(undefined);
            setSetupError(String(reason));
          }
        });
    }
    sync();
    window.addEventListener("focus", sync);
    window.addEventListener("fishshow-ai-settings-saved", sync);
    return () => {
      request++;
      window.removeEventListener("focus", sync);
      window.removeEventListener("fishshow-ai-settings-saved", sync);
    };
  }, []);
  useEffect(() => {
    if (db.prefs.keywords.length) onSubscriptionDirty(false);
  }, [db.prefs.keywords.length, onSubscriptionDirty]);
  function clearFilters() {
    setWord("");
    setSearch("");
    setFilters(defaultFilters);
  }
  function reset(next: Scope, id = "") {
    clearFilters();
    setCategory("all");
    setSelected(id);
    setScope(next);
  }
  async function chooseScope(next: Scope) {
    if (next === scope) {
      if (scope === "all") setCategory("all");
      return;
    }
    if (firstDaily && subscriptionDirty) {
      if (!(await ask("放弃未保存的关键词订阅修改？"))) return;
      onSubscriptionDirty(false);
    }
    reset(next);
  }
  const candidates = useMemo(() => {
    const latest = new Set(db.latest);
    const terms = search.trim().toLowerCase().split(/\s+/u).filter(Boolean);
    const updated = ({ video, note }: VideoRow) =>
      Math.max(video.seen, note?.updated ?? 0);
    return list
      .filter((row) => {
        const { video: v, note } = row;
        if (
          scope === "latest" &&
          (!latest.has(v.id) || (word && !v.keywords.includes(word)))
        )
          return false;
        if (scope === "saved" && !v.saved) return false;
        if (scope === "all") {
          if (category === "digest" && !v.short) return false;
          if (category === "unsummarized" && v.short) return false;
          if (category === "notes" && !note) return false;
          if (!matchesFilters(row, filters)) return false;
        }
        return matches(row, terms);
      })
      .sort((a, b) =>
        scope === "latest"
          ? b.video.views - a.video.views
          : updated(b) - updated(a),
      );
  }, [db.latest, list, scope, category, word, search, filters]);
  const rows = useMemo(
    () => candidates.filter(({ video }) => matchesTag(video, tag)),
    [candidates, tag],
  );
  const current = rows.find((row) => row.video.id === selected) ?? rows[0];
  const multi = useVideoSelection(
    rows,
    visible && current && !checking
      ? JSON.stringify([scope, category, word, search, filters])
      : null,
  );
  function editTags(mode: TagRequest["mode"], tag?: string) {
    const targets = multi.selection ? multi.chosen : [current];
    if (!targets.length) return;
    setTagResult("");
    setTagEditor({ rows: targets, mode, tag });
  }
  const activeTitle =
    active && list.find((row) => row.video.id === active)?.video.title;
  useLayoutEffect(() => {
    if (!target) return;
    const row = list.find((entry) => isTarget(entry, target));
    if (row) reset("all", row.video.id);
  }, [target]);
  useEffect(() => {
    if (
      !loading &&
      !checking &&
      ready &&
      current &&
      selected !== current.video.id
    )
      setSelected(current.video.id);
  }, [current, loading, checking, ready, selected]);
  function select(video: Video, button: HTMLButtonElement) {
    setSelected(video.id);
    const pane = button.closest(".daily-columns")?.querySelector(".video-pane");
    if (!pane) return;
    const top = pane.getBoundingClientRect().top;
    if (window.innerWidth <= 740 || top < 56 || top > window.innerHeight * 0.3)
      pane.scrollIntoView({ block: "start" });
  }
  const refreshDaily = () => reset("latest");
  return (
    <div className="daily">
      {!desktop && (
        <p className="notice info">
          浏览器仅可管理本地材料。请在桌面版中联网采集、转录或使用 AI。
        </p>
      )}
      {(error || setupError) && (
        <div role="alert" className="notice error">
          {error || setupError}
          {error && !ready ? (
            <button
              className="button small"
              onClick={() => window.location.reload()}
            >
              重新加载视频库
            </button>
          ) : (
            error && (
              <button
                className="icon-button"
                aria-label="关闭错误"
                onClick={dismissError}
              >
                <X size={16} />
              </button>
            )
          )}
        </div>
      )}
      <div className="daily-toolbar">
        <div className="daily-tabs" role="group" aria-label="视频分类">
          {(Object.keys(scopes) as Scope[]).map((key) => (
            <button
              key={key}
              aria-pressed={scope === key}
              onClick={() => void chooseScope(key)}
            >
              {scopes[key]}
            </button>
          ))}
        </div>
        <button
          className="button small"
          disabled={busy || !ready}
          onClick={() => setAdding(true)}
        >
          <Plus size={16} />
          添加视频
        </button>
      </div>
      {scope === "all" && (
        <div className="video-filters" role="group" aria-label="筛选全部视频">
          <div
            className="video-categories"
            role="group"
            aria-label="全部视频子分类"
          >
            {(Object.keys(categories) as Category[]).map((key) => (
              <button
                key={key}
                aria-pressed={category === key}
                title={categories[key].hint}
                onClick={() => setCategory(key)}
              >
                {categories[key].label}
              </button>
            ))}
          </div>
          <select
            aria-label="采集状态"
            value={collection}
            onChange={(e) =>
              setFilters({ ...filters, collection: e.target.value })
            }
          >
            <option value="all">全部采集状态</option>
            <option value="collected">已采集</option>
            <option value="pending">未采集</option>
          </select>
          <select
            aria-label="时间类型"
            value={time}
            onChange={(e) => setFilters({ ...filters, time: e.target.value })}
          >
            <option value="seen">入库时间</option>
            <option value="published">发布时间</option>
          </select>
          <div className="video-date-range">
            <input
              type="date"
              aria-label="开始日期"
              value={start}
              max={end || undefined}
              onChange={(e) =>
                setFilters({ ...filters, start: e.target.value })
              }
            />
            至
            <input
              type="date"
              aria-label="结束日期"
              value={end}
              min={start || undefined}
              onChange={(e) => setFilters({ ...filters, end: e.target.value })}
            />
          </div>
          {filtered && (
            <button className="text-link" onClick={clearFilters}>
              清除筛选
            </button>
          )}
          {invalidDates && <span role="alert">开始日期不能晚于结束日期。</span>}
          {indexError && <span role="alert">{indexError}</span>}
        </div>
      )}
      <div className="reading-toolbar shelf-toolbar">
        <div className="reading-controls">
          <label className="reading-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索视频"
              placeholder="搜索标题、作者、标签、笔记或工具"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {(list.length > 0 || tag) && (
            <TagFilter
              rows={candidates}
              value={tag}
              change={(tag) => setFilters({ ...filters, tag })}
            />
          )}
        </div>
        {!empty && importActions(false)}
      </div>
      {backToSources && (
        <button className="text-link source-return" onClick={backToSources}>
          <ArrowLeft size={16} />
          返回视频来源
        </button>
      )}
      {adding && (
        <MaterialForm
          busy={busy}
          close={() => setAdding(false)}
          saved={(id) => {
            setAdding(false);
            reset("all", id);
          }}
        />
      )}
      {shooting && (
        <Suspense fallback={<p role="status">正在准备演播室…</p>}>
          <NewsStudio
            rows={shooting}
            visible={visible}
            ai={ai}
            configure={configure}
            onDirty={onStudioDirty}
            close={() => setShooting(undefined)}
          />
        </Suspense>
      )}
      {tagEditor && (
        <TagDialog
          request={tagEditor}
          library={list}
          ai={ai}
          configure={configure}
          close={() => setTagEditor(undefined)}
          done={(message) => {
            multi.setSelection(null);
            setTagEditor(undefined);
            setTagResult(message);
          }}
        />
      )}
      {tagResult && !progress && (
        <div className="collection-report">
          <div role="status">
            {tagResult}
            <button
              className="icon-button"
              aria-label="关闭标签结果"
              onClick={() => setTagResult("")}
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}
      {progress && (
        <div className="daily-working" role="status">
          <LoaderCircle size={16} className="spin-daily" />
          {progress}
          {activeTitle && " · " + activeTitle}
          {queued && (
            <button className="text-link" onClick={cancelQueue}>
              停止后续任务
            </button>
          )}
        </div>
      )}
      {report && !progress && scope !== "saved" && (
        <div className="collection-report">
          <div role="status">
            <strong>
              批量{report.action}
              {report.stopped ? "已停止" : "完成"}
            </strong>
            <span>
              已{report.action} {report.saved} 条，跳过 {report.skipped}{" "}
              条，失败 {report.failed} 条
              {report.remaining > 0 && `，未处理 ${report.remaining} 条`}。
              {report.stopped}
            </span>
            <button
              className="icon-button"
              aria-label={`关闭${report.action}结果`}
              onClick={dismissBatchReport}
            >
              <X size={16} />
            </button>
          </div>
          {report.details.length > 0 && (
            <details>
              <summary>
                查看{report.action}提示（{report.details.length}）
              </summary>
              <ul>
                {report.details.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {(scope === "latest" || subscriptionDirty) && ready && (
        <div hidden={scope !== "latest"}>
          <DailyModule
            ai={ai}
            configure={configure}
            inbox={inbox}
            onDirty={onSubscriptionDirty}
            word={word}
            onWord={setWord}
            reset={refreshDaily}
          />
        </div>
      )}
      {!ready || loading ? (
        !error && (
          <p role="status">
            正在准备视频知识库，首次打开会迁移旧笔记和精选素材…
          </p>
        )
      ) : checking ? (
        !indexError && <p role="status">正在核对本地素材…</p>
      ) : firstDaily ? null : empty ? (
        <div className="reading-first">
          <h2 className="flat-label highlight">还没有视频笔记</h2>
          {importActions(true)}
        </div>
      ) : current ? (
        <div className="daily-columns">
          <VideoList
            rows={rows}
            currentId={current.video.id}
            ranked={scope === "latest"}
            confirmBatch={scope === "saved" ? undefined : ask}
            ai={ai}
            configure={configure}
            multi={multi}
            busy={busy}
            select={select}
            editTags={() => editTags("add")}
            shoot={setShooting}
            onRemoved={onRemoved}
          />
          <div className="video-pane">
            <DailyDetail
              key={current.video.id}
              row={current}
              editTags={editTags}
              tagSelection={multi.selection ? multi.chosen.length : undefined}
              filterTag={(value) =>
                setFilters({ ...filters, tag: tag === value ? "" : value })
              }
              ai={ai}
              configure={configure}
              ask={ask}
              onSaved={onSaved}
              onRemove={onRemove}
              onDirty={onDirty}
              focus={target && isTarget(current, target) ? target : undefined}
              busy={busy}
              version={version}
              progress={active === current.video.id ? progress : ""}
            />
          </div>
        </div>
      ) : (
        !busy && (
          <div className="empty-panel card">
            <Search size={22} />
            <h3>
              {filtered
                ? "没有符合筛选条件的视频"
                : scope === "latest"
                  ? "暂无上榜视频"
                  : scope === "saved"
                    ? "还没有本地收藏"
                    : categories[category].empty}
            </h3>
            {filtered ? (
              scope !== "all" && (
                <button className="text-link" onClick={() => reset(scope)}>
                  清除筛选
                </button>
              )
            ) : scope === "latest" ? (
              <button className="text-link" onClick={inbox}>
                调整订阅
              </button>
            ) : (
              <button className="text-link" onClick={() => reset("all")}>
                查看全部视频
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
}
