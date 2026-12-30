import {
  useCallback,
  useSyncExternalStore,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronUp,
  LockKeyhole,
  ScanQrCode,
  QrCode,
  RefreshCw,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { desktop } from "../api";
import { titleReviewLabel } from "../daily/domain";
import { readingError, type SavedReading } from "../reading";
import {
  readScope,
  saveReadScope,
  settingsEvent,
  autoReadEnabled,
  type ReadScope,
} from "../biliAutoRead";
import {
  cancelQueue,
  snapshot,
  subscribe,
  refreshNow,
  savePreferences,
} from "../daily/engine";
import { folderLabels, type FeedItem, type Folder } from "../videoSources";
import { Subscriptions } from "./DailyForms";
import type { AISettings } from "./SubtitleAISettings";
import { SourceChoices } from "./SourceChoices";
import "./daily.css";
import { BiliAutoReadOption } from "./BiliAutoReadOption";
import "./biliInbox.css";

type Account = { loggedIn: boolean; userId: string | null };
type Qr = { id: string; url: string; expiresIn: number };
type Poll = {
  status: "waiting" | "scanned" | "confirmed" | "expired";
  userId: string | null;
};
export type Feed = {
  folders?: Folder[];
  enabledMentions: boolean;
  enabledFavorites: boolean;
  items: FeedItem[];
  lastChecked: number | null;
  notices: string[];
  hasMore: boolean;
};
export type SourcesProps = {
  shelf: SavedReading[];
  back: ReactNode;
  ask: (msg: string) => Promise<boolean>;
  onDirty: (value: boolean) => void;
  onOpen: (entry: SavedReading) => void;
  onImport: (url: string) => void;
};
const loginMessages = {
  idle: "登录后可在这里阅读 @ 你的消息和收藏夹里的视频。",
  starting: "正在获取登录二维码…",
  waiting: "在手机上打开「扫一扫」，扫描二维码。",
  scanned: "已扫码，请在手机上确认登录。",
  expired: "二维码已过期，请重新获取。",
  failed: "无法获取登录二维码。",
};
const loginLabels = {
  idle: "未登录",
  starting: "正在获取",
  waiting: "等待扫码",
  scanned: "等待确认",
  expired: "已过期",
  failed: "获取失败",
};

function notifyAccount() {
  window.dispatchEvent(new Event("fishshow-bili-account"));
}

function cancelQr(id: string) {
  return invoke<void>("bili_qr_cancel", { id }).catch(() => {});
}

function Login() {
  const [qr, setQr] = useState<Qr | null>(null);
  const [phase, setPhase] = useState<keyof typeof loginMessages>("idle");
  const [hint, setHint] = useState("");
  const currentId = useRef<string | null>(null);
  const generation = useRef(0);

  const release = useCallback(() => {
    generation.current++;
    const id = currentId.current;
    currentId.current = null;
    if (id) void cancelQr(id);
  }, []);
  useEffect(() => release, [release]);

  async function start() {
    release();
    const attempt = generation.current;
    setHint("");
    setQr(null);
    setPhase("starting");
    try {
      const next = await invoke<Qr>("bili_qr_start");
      if (generation.current !== attempt) {
        void cancelQr(next.id);
        return;
      }
      currentId.current = next.id;
      setQr(next);
      setPhase("waiting");
    } catch (reason) {
      if (generation.current === attempt) {
        if (typeof reason === "string" || reason instanceof Error)
          setHint(readingError(reason));
        setPhase("failed");
      }
    }
  }

  useEffect(() => {
    if (!qr) return;
    const { id, expiresIn } = qr;
    let active = true;
    let timer: number;
    const current = () => active && currentId.current === id;
    function expire() {
      if (!current()) return;
      release();
      setPhase("expired");
      setQr(null);
      setHint("");
    }
    const deadline = window.setTimeout(expire, expiresIn * 1000);
    async function poll() {
      if (!current()) return;
      try {
        const result = await invoke<Poll>("bili_qr_poll", { id });
        if (result.status === "confirmed") {
          if (current()) {
            currentId.current = null;
            setQr(null);
            setPhase("idle");
          }
          notifyAccount();
          return;
        }
        if (!current()) return;
        if (result.status === "expired") {
          expire();
          return;
        }
        setPhase(result.status);
        setHint("");
      } catch {
        if (current()) setHint("暂时无法查询扫码状态，正在重试。");
      }
      if (current()) timer = window.setTimeout(poll, 3000);
    }
    timer = window.setTimeout(poll, 3000);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [qr, release]);

  const signingIn = phase === "starting" || Boolean(qr);
  return (
    <section className="card bili-login">
      <div className="bili-login-body">
        <span className="flat-label highlight">{loginLabels[phase]}</span>
        <h2>{signingIn ? "使用哔哩哔哩 App 扫码" : "连接 B 站账号"}</h2>
        <p role="status">{loginMessages[phase]}</p>
        {hint && (
          <p
            role={phase === "failed" ? "alert" : "status"}
            className="bili-hint"
          >
            {hint}
          </p>
        )}
        {desktop ? (
          signingIn ? (
            <button
              type="button"
              className="button"
              onClick={() => {
                release();
                setPhase("idle");
                setQr(null);
                setHint("");
              }}
            >
              取消扫码
            </button>
          ) : (
            <button type="button" className="button primary" onClick={start}>
              <QrCode size={16} />
              {phase === "idle" ? "扫码登录" : "重新获取二维码"}
            </button>
          )
        ) : (
          <p>请在 FishShow 桌面端连接 B 站账号。</p>
        )}
        {desktop && (
          <small>
            <LockKeyhole size={16} />
            登录凭证在本机加密保存。
          </small>
        )}
      </div>
      <div className="bili-qr" aria-busy={phase === "starting"}>
        {qr ? (
          <QRCodeSVG
            value={qr.url}
            size={224}
            level="M"
            marginSize={4}
            role="img"
            aria-label="B 站登录二维码"
          />
        ) : (
          <ScanQrCode size={144} strokeWidth={1.5} aria-hidden="true" />
        )}
      </div>
    </section>
  );
}

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
function formattedTime(seconds: number) {
  return dateTime.format(new Date(seconds * 1000));
}

function KeywordSettings({
  ask,
  onDirty,
}: Pick<SourcesProps, "ask" | "onDirty">) {
  const {
    db: { prefs, failures, titleReview },
    progress,
    queued,
    error,
    ready,
  } = useSyncExternalStore(subscribe, snapshot);
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  const [ai, setAI] = useState<AISettings>();
  useEffect(() => {
    if (!open || !desktop) return;
    let active = true;
    invoke<AISettings>("get_ai_settings")
      .then((value) => {
        if (active) setAI(value);
      })
      .catch(() => {
        if (active) setAI(undefined);
      });
    return () => {
      active = false;
    };
  }, [open]);
  const busy = !!progress || !ready;
  function mark(value: boolean) {
    setChanged(value);
    onDirty(value);
  }
  function done() {
    mark(false);
    setOpen(false);
  }
  async function toggle() {
    if (!open) {
      setOpen(true);
      return;
    }
    if (!changed || (await ask("放弃尚未保存的订阅修改？"))) done();
  }
  async function disable() {
    if (
      await ask(
        "清空关键词并停用榜单更新和自动总结？已保存的视频和笔记会保留。",
      )
    ) {
      if (
        await savePreferences({
          ...prefs,
          keywords: [],
          daily: false,
          autoCount: 0,
          titleFilter: undefined,
          aiRevision: undefined,
        })
      )
        done();
    }
  }
  return (
    <section className="card keyword-settings" aria-label="每日精选订阅">
      <header>
        <button
          type="button"
          className="text-link"
          onClick={toggle}
          aria-expanded={open}
          disabled={!ready}
        >
          {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}关键词订阅
        </button>
        <div>
          {prefs.keywords.length ? (
            <>
              {prefs.keywords.join("、")}
              <small>
                {prefs.daily
                  ? "每天 " + String(prefs.hour).padStart(2, "0") + ":00 更新"
                  : "手动更新"}
                {prefs.autoCount
                  ? " · 自动总结 " + prefs.autoCount + " 条"
                  : ""}
                {prefs.titleFilter && " · " + titleReviewLabel(titleReview)}
              </small>
            </>
          ) : (
            "设置榜单和更新时间"
          )}
        </div>
        {prefs.keywords.length > 0 && !open && (
          <button
            type="button"
            className="button small"
            disabled={!desktop || busy}
            onClick={() => void refreshNow()}
          >
            刷新榜单
          </button>
        )}
      </header>
      {open && (
        <>
          <Subscriptions
            prefs={prefs}
            busy={busy}
            ai={ai}
            onDirty={mark}
            close={() => void toggle()}
            onSaved={done}
          />
          {prefs.keywords.length > 0 && (
            <button
              className="text-link"
              type="button"
              disabled={busy}
              onClick={() => void disable()}
            >
              停用关键词订阅
            </button>
          )}
        </>
      )}
      {progress && (
        <p role="status">
          {progress}{" "}
          {queued && (
            <button className="text-link" onClick={cancelQueue}>
              停止后续任务
            </button>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      {!!failures.length && (
        <p className="bili-hint">部分关键词未能更新。{failures.join("、")}</p>
      )}
    </section>
  );
}

function SourcePanel({
  userId,
  shelf,
  onOpen,
  onImport,
}: Pick<SourcesProps, "shelf" | "onOpen" | "onImport"> & { userId: string }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [pending, setPending] = useState<"options" | "sync" | "logout" | null>(
    null,
  );
  const [error, setError] = useState("");
  const [monitorError, setMonitorError] = useState("");
  const [scope, setScope] = useState(() => readScope(userId));
  const [automatic, setAutomatic] = useState(false);
  useEffect(() => {
    if (!userId) return;
    const refresh = () => {
      setScope(readScope(userId));
      try {
        setAutomatic(autoReadEnabled(userId));
      } catch {
        setAutomatic(false);
      }
    };
    refresh();
    window.addEventListener(settingsEvent, refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(settingsEvent, refresh);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [userId]);
  function changeScope(patch: Partial<ReadScope>) {
    try {
      const next = { ...readScope(userId), ...patch };
      saveReadScope(userId, next);
      setScope(next);
      setError("");
    } catch (reason) {
      setError(readingError(reason));
    }
  }
  const revision = useRef(0);
  const mounted = useRef(false);
  const locked = useRef(false);

  const load = useCallback(async () => {
    const version = ++revision.current;
    try {
      const next = await invoke<Feed>("bili_feed_state", {
        expectedUserId: userId,
      });
      if (mounted.current && version === revision.current) {
        setFeed(next);
        setError("");
      }
    } catch (reason) {
      if (mounted.current && version === revision.current)
        setError(readingError(reason));
    }
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
    mounted.current = true;
    void load();
    const updated = () => {
      setMonitorError("");
      void load();
    };
    const failed = (event: Event) =>
      setMonitorError(String((event as CustomEvent).detail));
    window.addEventListener("fishshow-bili-inbox", updated);
    window.addEventListener("fishshow-bili-monitor-error", failed);
    return () => {
      mounted.current = false;
      revision.current++;
      window.removeEventListener("fishshow-bili-inbox", updated);
      window.removeEventListener("fishshow-bili-monitor-error", failed);
    };
  }, [load, userId]);

  async function update(
    action: "options" | "sync" | "logout",
    args?: { mentions: boolean; favorites: boolean },
  ) {
    if (locked.current) return;
    locked.current = true;
    setPending(action);
    setError("");
    try {
      if (action === "logout") {
        await invoke<void>("bili_logout", { expectedUserId: userId });
        notifyAccount();
      } else {
        const next =
          action === "options"
            ? await invoke<Feed>("bili_feed_options", {
                ...args,
                expectedUserId: userId,
              })
            : await invoke<Feed>("bili_feed_sync", {
                manual: true,
                expectedUserId: userId,
              });
        if (mounted.current) {
          revision.current++;
          setFeed(next);
          setMonitorError("");
        }
        window.dispatchEvent(new Event(settingsEvent));
      }
    } catch (reason) {
      if (mounted.current) setError(readingError(reason));
    } finally {
      locked.current = false;
      if (mounted.current) setPending(null);
    }
  }

  const folders = feed?.folders ?? [];
  const labels = folderLabels(folders);
  const allFolders = scope.folderIds === null;
  function setFolder(id: string, enabled: boolean) {
    const current = scope.folderIds ?? folders.map((folder) => folder.id);
    changeScope({
      folderIds: enabled
        ? [...current, id]
        : current.filter((value) => value !== id),
    });
  }
  return (
    <div className="bili-connected">
      {userId && (
        <section className="card bili-settings" aria-label="B 站账号和自动检查">
          <header>
            <div>
              <h2>B 站账号</h2>
              <small>UID {userId}</small>
            </div>
            <button
              className="text-link"
              type="button"
              disabled={!!pending}
              onClick={() => void update("logout")}
            >
              退出登录
            </button>
          </header>
          <div className="bili-sync">
            <button
              className="button small"
              disabled={!!pending}
              type="button"
              onClick={() => void update("sync")}
            >
              <RefreshCw
                size={16}
                className={pending === "sync" ? "spin" : undefined}
              />
              {pending === "sync" ? "正在刷新…" : "立即刷新"}
            </button>
            <small>
              {feed?.lastChecked
                ? "上次检查 " + formattedTime(feed.lastChecked)
                : "尚未检查"}
            </small>
            <p className="bili-hint">手动刷新会检查 @ 消息和收藏夹。</p>
          </div>
          {feed && (
            <>
              <fieldset className="bili-sources" disabled={!!pending}>
                <legend>自动检查</legend>
                <p className="bili-schedule">
                  运行期间每 10 分钟检查所选来源。
                </p>
                <label>
                  <input
                    type="checkbox"
                    aria-label="自动检查 @ 我的消息"
                    checked={feed.enabledMentions}
                    onChange={(e) =>
                      void update("options", {
                        mentions: e.target.checked,
                        favorites: feed.enabledFavorites,
                      })
                    }
                  />
                  @ 我的消息
                </label>
                <label>
                  <input
                    type="checkbox"
                    aria-label="自动检查收藏夹"
                    checked={feed.enabledFavorites}
                    onChange={(e) =>
                      void update("options", {
                        mentions: feed.enabledMentions,
                        favorites: e.target.checked,
                      })
                    }
                  />
                  收藏夹
                </label>
              </fieldset>
              <BiliAutoReadOption userId={userId} enabled={automatic}>
                <label>
                  <input
                    type="checkbox"
                    checked={scope.selectedOnly}
                    onChange={(e) =>
                      changeScope({ selectedOnly: e.target.checked })
                    }
                  />
                  仅自动读取勾选的视频
                </label>
                <p className="bili-hint">
                  {scope.selectedOnly
                    ? "所选视频还需匹配已开启的 @ 消息或收藏夹。"
                    : "开启后会自动读取所有匹配视频，勾选只用于手动操作。"}
                </p>
              </BiliAutoReadOption>
              {(feed.enabledFavorites || folders.length > 0) && (
                <fieldset className="bili-sources" disabled={!!pending}>
                  <legend>收藏夹读取范围</legend>
                  <label>
                    <input
                      type="checkbox"
                      checked={allFolders}
                      onChange={(e) =>
                        changeScope({ folderIds: e.target.checked ? null : [] })
                      }
                    />
                    全部收藏夹
                  </label>
                  <div className="folder-list">
                    {folders.map(({ id }) => (
                      <label key={id}>
                        <input
                          type="checkbox"
                          aria-label={"自动读取收藏夹 " + labels.get(id)}
                          checked={
                            allFolders || !!scope.folderIds?.includes(id)
                          }
                          onChange={(e) => setFolder(id, e.target.checked)}
                        />
                        {labels.get(id)}
                      </label>
                    ))}
                  </div>
                  <p className="bili-hint">
                    {!feed.enabledFavorites
                      ? "启用收藏夹自动检查后生效。"
                      : !folders.length
                        ? "刷新后可按收藏夹选择。"
                        : allFolders
                          ? "包括以后新建的收藏夹。"
                          : !scope.folderIds?.length
                            ? "暂不自动读取收藏夹视频。"
                            : "仅包含已勾选的收藏夹。"}
                  </p>
                </fieldset>
              )}
            </>
          )}
        </section>
      )}
      <SourceChoices
        userId={userId}
        feed={feed}
        scope={scope}
        changeScope={changeScope}
        automatic={automatic}
        shelf={shelf}
        onOpen={onOpen}
        onImport={onImport}
        disabled={pending === "logout"}
      >
        {(error || monitorError) && (
          <p role="alert" className="notice error">
            {error || monitorError}
          </p>
        )}
        {feed?.notices.map((notice, i) => (
          <p className="bili-hint" role="status" key={i}>
            {notice}
          </p>
        ))}
        {userId && !feed && !error && <p role="status">正在读取 B 站来源…</p>}
        {feed?.hasMore && (
          <p className="bili-hint">还有更多记录，稍后可再次刷新。</p>
        )}
      </SourceChoices>
    </div>
  );
}
export function VideoSources(props: SourcesProps) {
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!desktop) return;
    let request = 0;
    const load = async () => {
      const id = ++request;
      try {
        const next = await invoke<Account>("bili_account_status");
        if (id === request) {
          setAccount(next);
          setError("");
        }
      } catch {
        if (id === request) {
          setAccount(null);
          setError("无法读取 B 站账号状态。");
        }
      }
    };
    void load();
    window.addEventListener("fishshow-bili-account", load);
    window.addEventListener("focus", load);
    window.addEventListener("fishshow-bili-inbox", load);
    return () => {
      request++;
      window.removeEventListener("fishshow-bili-account", load);
      window.removeEventListener("focus", load);
      window.removeEventListener("fishshow-bili-inbox", load);
    };
  }, []);

  const uid = account?.loggedIn ? account.userId || "" : "";
  return (
    <section className="bili-inbox" aria-label="视频来源">
      <header className="page-heading">
        <h1>视频来源</h1>
        {props.back}
      </header>
      <KeywordSettings ask={props.ask} onDirty={props.onDirty} />
      {error && (
        <div role="alert" className="notice error">
          {error} 可以重新扫码登录，或
          <button type="button" className="text-link" onClick={notifyAccount}>
            重试
          </button>
          。
        </div>
      )}
      {!uid &&
        (account || error || !desktop ? (
          <Login />
        ) : (
          <p role="status">正在读取 B 站账号…</p>
        ))}
      {(account || !desktop) && (
        <SourcePanel key={uid} userId={uid} {...props} />
      )}
    </section>
  );
}
