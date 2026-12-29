import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BookOpen, Inbox } from "lucide-react";
import { bookmarkVideos, snapshot, subscribe } from "../daily/engine";
import {
  startSourceRead,
  stopSourceRead,
  useSourceRead,
} from "../sourceReadQueue";
import { matchesReadScope, type ReadScope } from "../biliAutoRead";
import {
  folderLabels,
  favoriteSource,
  mentionSource,
  keywordSource,
  bookmarkSource,
  isFavorite,
  sourceVideos,
  type SourceVideo,
} from "../videoSources";
import type { SourcesProps, Feed } from "./BiliInbox";

type ChoicesProps = Pick<SourcesProps, "shelf" | "onOpen" | "onImport"> & {
  userId: string;
  feed: Feed | null;
  scope: ReadScope;
  changeScope: (patch: Partial<ReadScope>) => void;
  automatic: boolean;
  disabled: boolean;
  children: ReactNode;
};
const chunkSize = 30;
const dateTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function SourceChoices({
  userId,
  feed,
  scope,
  changeScope,
  automatic,
  shelf,
  onOpen,
  onImport,
  disabled,
  children,
}: ChoicesProps) {
  const { db, progress } = useSyncExternalStore(subscribe, snapshot);
  const rows = useMemo(
    () => sourceVideos(db, feed?.items ?? [], shelf),
    [db, feed, shelf],
  );
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [checkedOnly, setCheckedOnly] = useState(false);
  const [limit, setLimit] = useState(chunkSize);
  const [message, setMessage] = useState("");
  const task = useSourceRead();
  const ownTask = task.userId === userId;
  const active = ownTask ? task.active : "";
  const errors = ownTask ? task.errors : {};
  const openHere = useRef<typeof onOpen | null>(null);
  useLayoutEffect(() => {
    openHere.current = onOpen;
    return () => {
      openHere.current = null;
    };
  }, [onOpen]);
  const labels = folderLabels(feed?.folders ?? []);
  const legacy = Array.from(
    new Set(
      rows.flatMap((item) =>
        item.folderIds?.length
          ? []
          : item.sources.filter((s) => s !== favoriteSource && isFavorite(s)),
      ),
    ),
  ).sort();
  const options = [
    ...(userId
      ? [mentionSource, favoriteSource, ...labels.keys(), ...legacy]
      : []),
    keywordSource,
    bookmarkSource,
  ];
  const source = options.includes(filter) ? filter : "";
  const selected = new Set(scope.selectedBvids);
  const chosen = rows.filter((row) => selected.has(row.id));
  const pending = chosen.filter((row) => !row.note);
  const toBookmark = chosen.filter((row) => !row.daily?.saved);
  async function bookmark() {
    if (await bookmarkVideos(toBookmark))
      setMessage("已将 " + toBookmark.length + " 个视频加入「本地收藏」。");
  }
  const query = search.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      (!checkedOnly || selected.has(row.id)) &&
      (!source ||
        (source === favoriteSource
          ? row.sources.some(isFavorite)
          : labels.has(source)
            ? row.folderIds?.includes(source)
            : row.sources.includes(source))) &&
      (!query ||
        [row.title, row.id, ...row.sources, ...(row.daily?.keywords ?? [])]
          .join(" ")
          .toLowerCase()
          .includes(query)),
  );
  const selectedVisible = visible.filter((row) => selected.has(row.id)).length;
  const all = visible.length > 0 && visible.length === selectedVisible;
  const busy = !!task.active || disabled;
  const sources = {
    mentions: !!feed?.enabledMentions,
    favorites: !!feed?.enabledFavorites,
  };
  const inScope = (row: SourceVideo) => matchesReadScope(row, sources, scope);
  function choose(items: SourceVideo[], enabled: boolean) {
    const next = new Set(selected);
    for (const row of items)
      if (enabled) next.add(row.id);
      else next.delete(row.id);
    changeScope({ selectedBvids: [...next] });
    setMessage("");
  }
  async function read(queue: SourceVideo[], single = false) {
    setMessage("");
    const note = await startSourceRead(queue, userId);
    // A single read may open its result only in the page that launched it.
    if (single && note) openHere.current?.(note);
  }
  if (!userId && !rows.length && !active) return null;
  return (
    <section className="card bili-feed" aria-label="选择视频">
      <header>
        <h2>选择视频</h2>
        <span className="flat-label highlight">
          已选 {chosen.length} / {rows.length}
        </span>
      </header>
      {children}
      <div className="bili-feed-filter">
        <select
          aria-label="按来源筛选"
          value={source}
          onChange={(e) => {
            setFilter(e.target.value);
            setLimit(chunkSize);
          }}
        >
          <option value="">全部来源</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {labels.has(option) ? "收藏夹 · " + labels.get(option) : option}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="搜索视频"
          placeholder="搜索标题、BV 号或关键词"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setLimit(chunkSize);
          }}
        />
      </div>
      <div className="choice-actions">
        <label>
          <input
            type="checkbox"
            disabled={busy || !visible.length}
            checked={all}
            onChange={(e) => choose(visible, e.target.checked)}
          />
          全选筛选结果（{visible.length}）
        </label>
        <label>
          <input
            type="checkbox"
            checked={checkedOnly}
            onChange={(e) => {
              setCheckedOnly(e.target.checked);
              setLimit(chunkSize);
            }}
          />
          仅看已选
        </label>
        <button
          className="text-link"
          disabled={busy || !selected.size}
          onClick={() => {
            changeScope({ selectedBvids: [] });
            setMessage("");
          }}
        >
          清空选择
        </button>
      </div>
      <div className="source-batch">
        {active ? (
          <button
            className="button small"
            disabled={task.stopping}
            onClick={stopSourceRead}
          >
            停止读取
          </button>
        ) : (
          <button
            className="button small primary"
            disabled={busy || !pending.length}
            onClick={() => void read(pending)}
          >
            读取所选
          </button>
        )}
        <button
          className="button small"
          disabled={busy || !!progress || !toBookmark.length}
          title="在本机收藏这些视频，不修改 B 站收藏夹"
          onClick={() => void bookmark()}
        >
          加入本地收藏
        </button>
        <small>
          {chosen.length ? (
            <>
              待读 {pending.length} 条，待收藏 {toBookmark.length} 条。
              {chosen.length > selectedVisible && "包含筛选隐藏的已选项。"}
              已有笔记会跳过。缺字幕时会获取音轨并在本机转录。
            </>
          ) : (
            "优先用字幕生成笔记，缺少字幕时获取音轨并本地转录。加入本地收藏只保存链接。"
          )}
          不会发送给总结模型。
        </small>
      </div>
      {automatic && (
        <p className="bili-hint">
          自动读取{scope.selectedOnly ? "仅限勾选项" : "覆盖所有匹配项"}
          。范围内有 {
            rows.filter((row) => !row.note && inScope(row)).length
          }{" "}
          条未保存视频。筛选只改变列表显示。
        </p>
      )}
      {ownTask && (task.progress || task.message) && !message && (
        <p className="bili-hint" role="status">
          {[task.progress, task.message].filter(Boolean).join(" · ")}
          {active && !task.stopping && "。切换页面后会继续读取。"}
        </p>
      )}
      {message && (
        <p className="bili-hint" role="status">
          {message}
        </p>
      )}
      {visible.length ? (
        <ul className="bili-items">
          {visible.slice(0, limit).map((row) => (
            <li key={row.id}>
              <div>
                <label className="source-title">
                  <input
                    type="checkbox"
                    aria-label={"选择视频 " + row.title}
                    checked={selected.has(row.id)}
                    disabled={busy}
                    onChange={(e) => choose([row], e.target.checked)}
                  />
                  <strong>{row.title || row.bvid}</strong>
                </label>
                <p>
                  {row.folderIds?.length &&
                  row.folderIds.every((id) => labels.has(id))
                    ? [
                        ...row.sources.filter((s) => !isFavorite(s)),
                        ...row.folderIds.map(
                          (id) => "收藏夹 · " + labels.get(id),
                        ),
                      ].join("、")
                    : row.sources.join("、")}
                  {row.updatedAt > 0 && (
                    <time
                      dateTime={new Date(row.updatedAt * 1000).toISOString()}
                    >
                      {dateTime.format(row.updatedAt * 1000)}
                    </time>
                  )}
                </p>
                {automatic && !row.note && inScope(row) && (
                  <span className="flat-label">自动读取范围内</span>
                )}
                {errors[row.id] && !row.note && (
                  <p role="alert">
                    {errors[row.id]}{" "}
                    <button
                      className="text-link"
                      disabled={busy}
                      onClick={() => onImport(row.url)}
                    >
                      手动导入
                    </button>
                  </p>
                )}
              </div>
              <button
                className="button small"
                type="button"
                disabled={disabled || (busy && !row.note)}
                onClick={() =>
                  row.note ? onOpen(row.note) : void read([row], true)
                }
              >
                <BookOpen size={16} />
                {active === row.id
                  ? "正在读取…"
                  : row.note
                    ? "打开笔记"
                    : "阅读视频"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="bili-empty">
          <Inbox size={24} aria-hidden />
          <p>
            {source || query || checkedOnly
              ? "没有符合条件的视频。"
              : "暂无视频。刷新 B 站来源或搜索订阅关键词后，视频会显示在这里。"}
          </p>
        </div>
      )}
      {visible.length > limit && (
        <button
          className="button small"
          onClick={() => setLimit((n) => n + chunkSize)}
        >
          显示更多
        </button>
      )}
    </section>
  );
}
