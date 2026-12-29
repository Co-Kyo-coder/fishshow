import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Filter, LoaderCircle, Plus, Search, X } from "lucide-react";
import { desktop } from "../api";
import { displayedSource, type SavedReading } from "../reading";
import type { Video } from "../daily/domain";
import {
  cancelQueue,
  dismissError,
  snapshot,
  subscribe,
} from "../daily/engine";
import { videoRows, type VideoRow } from "../daily/videoIndex";
import { DailyDetail, type Ask } from "./DailyDetail";
import { MaterialForm } from "./DailyForms";
import { VideoList } from "./VideoList";
import { DailyModule } from "./DailyPage";
import type { AISettings } from "./SubtitleAISettings";
import "./daily.css";

const scopes = {
  all: "全部视频",
  latest: "每日精选",
  saved: "本地收藏",
  digest: "已总结",
  notes: "有笔记",
};
type Scope = keyof typeof scopes;
function matches({ video: v, note }: VideoRow, terms: string[]) {
  if (!terms.length) return true;
  const item = note?.item;
  const content = [
    v.title,
    v.author,
    v.bvid,
    v.short,
    ...v.keywords,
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
  const { db, progress, active, queued, version, error, ready } =
    useSyncExternalStore(subscribe, snapshot);
  const busy = !!progress;
  const [ai, setAI] = useState<AISettings>();
  const [setupError, setSetupError] = useState("");
  const [adding, setAdding] = useState(false);
  const [scope, setScope] = useState<Scope>("all");
  const [selected, setSelected] = useState("");
  const [word, setWord] = useState("");
  const [search, setSearch] = useState("");
  const [withTools, setWithTools] = useState(false);
  const list = useMemo(() => videoRows(db.videos, shelf), [db.videos, shelf]);
  const firstDaily = scope === "latest" && !db.prefs.keywords.length;
  const empty = scope === "all" && !list.length && !loading && ready;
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
  function reset(next: Scope, id = "") {
    setWord("");
    setSearch("");
    setWithTools(false);
    setSelected(id);
    setScope(next);
  }
  async function chooseScope(next: Scope) {
    if (next === scope) return;
    if (firstDaily && subscriptionDirty) {
      if (!(await ask("放弃未保存的关键词订阅修改？"))) return;
      onSubscriptionDirty(false);
    }
    reset(next);
  }
  const rows = useMemo(() => {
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
        if (scope === "digest" && !v.short) return false;
        if (scope === "saved" && !v.saved) return false;
        if (scope === "notes" && !note) return false;
        return (!withTools || !!note?.item.tools.length) && matches(row, terms);
      })
      .sort((a, b) =>
        scope === "latest"
          ? b.video.views - a.video.views
          : updated(b) - updated(a),
      );
  }, [db.latest, list, scope, word, search, withTools]);
  const current = rows.find((row) => row.video.id === selected) ?? rows[0];
  useLayoutEffect(() => {
    if (!target) return;
    const row = list.find((entry) => isTarget(entry, target));
    if (row) reset("all", row.video.id);
  }, [target]);
  useEffect(() => {
    if (!loading && ready && current && selected !== current.video.id)
      setSelected(current.video.id);
  }, [current, loading, ready, selected]);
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
      <div className="reading-toolbar shelf-toolbar">
        <div className="reading-controls">
          <label className="reading-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索视频"
              placeholder="搜索标题、作者、笔记或工具"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button
            className="reading-filter"
            aria-pressed={withTools}
            onClick={() => setWithTools(!withTools)}
          >
            <Filter size={16} />
            有工具线索
          </button>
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
      {progress && (
        <div className="daily-working" role="status">
          <LoaderCircle size={16} className="spin-daily" />
          {progress}
          {active
            ? " · " + (db.videos.find((v) => v.id === active)?.title ?? "")
            : ""}
          {queued && (
            <button className="text-link" onClick={cancelQueue}>
              停止后续任务
            </button>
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
            filter={visible ? JSON.stringify([scope, word, search, withTools]) : null}
            busy={busy}
            select={select}
            onRemoved={onRemoved}
          />
          <div className="video-pane">
            <DailyDetail
              key={current.video.id}
              row={current}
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
              {search || word || withTools
                ? "没有符合筛选条件的视频"
                : scope === "latest"
                  ? "暂无上榜视频"
                  : scope === "saved"
                    ? "还没有本地收藏"
                    : scope === "digest"
                      ? "还没有生成总结"
                      : "还没有视频笔记"}
            </h3>
            {search || word || withTools ? (
              <button className="text-link" onClick={() => reset(scope)}>
                清除筛选
              </button>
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
