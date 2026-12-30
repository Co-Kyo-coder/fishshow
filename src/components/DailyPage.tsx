import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  ChevronRight,
  Cpu,
  CirclePlay,
  Clock3,
  Inbox,
  RefreshCw,
} from "lucide-react";
import { desktop } from "../api";
import { titleReviewLabel } from "../daily/domain";
import { refreshNow, snapshot, subscribe } from "../daily/engine";
import type { AISettings } from "./SubtitleAISettings";
import { Subscriptions } from "./DailyForms";
import { Modal } from "./common";
import { checkMediaTools, MediaToolsPanel, useMediaTools } from "./MediaTools";
import { WebLink } from "./WebLink";

export function DailyModule({
  ai,
  configure,
  inbox,
  onDirty,
  word,
  onWord,
  reset,
}: {
  ai?: AISettings;
  configure: () => void;
  inbox: () => void;
  onDirty: (v: boolean) => void;
  word: string;
  onWord: (word: string) => void;
  reset: () => void;
}) {
  const { db, progress, ready } = useSyncExternalStore(subscribe, snapshot);
  const { prefs, refreshed } = db;
  const tools = useMediaTools();
  const [showTools, setShowTools] = useState(false);
  const [account, setAccount] = useState(false);
  useEffect(() => {
    let live = true;
    function sync() {
      if (!desktop) return;
      invoke<{ loggedIn: boolean }>("bili_account_status")
        .then((status) => {
          if (live) setAccount(status.loggedIn);
        })
        .catch(() => {
          if (live) setAccount(false);
        });
    }
    sync();
    window.addEventListener("fishshow-bili-account", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("fishshow-ai-settings-saved", sync);
    return () => {
      live = false;
      window.removeEventListener("fishshow-bili-account", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("fishshow-ai-settings-saved", sync);
    };
  }, []);

  const first = !prefs.keywords.length;
  const status = (
    <>
      <div className="daily-status">
        <button onClick={inbox}>
          <Inbox size={18} />
          {account ? "B 站已登录" : "B 站扫码登录"}
          <ArrowUpRight size={16} />
        </button>
        <button onClick={configure}>
          <Cpu size={18} />
          {ai?.configured ? ai.model : "未配置模型"}
          <ArrowUpRight size={16} />
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => {
            void checkMediaTools();
            setShowTools(true);
          }}
        >
          <CirclePlay size={18} />
          {tools.installing
            ? "正在补全转录组件"
            : tools.media?.ffmpeg && tools.media.whisper
              ? "本地转录已就绪"
              : "检查转录工具"}
          <ChevronRight size={16} />
        </button>
        {!first && (
          <span>
            <Clock3 size={14} />
            {prefs.daily
              ? "每天 " + String(prefs.hour).padStart(2, "0") + ":00 更新"
              : "手动刷新"}
            {prefs.daily && prefs.autoCount > 0
              ? " · 自动总结 " + prefs.autoCount + " 条"
              : ""}
          </span>
        )}
      </div>
      {showTools && (
        <Modal title="本地语音转录" close={() => setShowTools(false)}>
          <MediaToolsPanel tools={tools} />
        </Modal>
      )}
    </>
  );

  if (first)
    return (
      <Subscriptions
        status={status}
        prefs={prefs}
        ai={ai}
        onSaved={reset}
        onDirty={onDirty}
        busy={!!progress || !ready}
      />
    );
  return (
    <section className="daily-module" aria-label="每日精选榜单">
      <div className="daily-row">
        <div>
          <strong className="flat-label highlight">
            {new Date().toLocaleDateString("zh-CN", {
              month: "long",
              day: "numeric",
              weekday: "long",
            })}
          </strong>
          <span>近 {prefs.hours} 小时发布 · 按累计播放量排序</span>
          {prefs.titleFilter && <span>{titleReviewLabel(db.titleReview)}</span>}
        </div>
        <button
          className="button small"
          disabled={!!progress || !desktop}
          onClick={() => {
            reset();
            void refreshNow();
          }}
        >
          <RefreshCw size={16} />
          刷新榜单
        </button>
      </div>
      {status}
      {!!db.failures.length && (
        <div className="daily-warnings" role="alert">
          {db.failures.map((failure, i) => (
            <p key={i}>{failure}</p>
          ))}
          <p>
            未成功的来源不会计入新榜单。若需验证，请先在 B
            站完成验证或扫码登录，再手动刷新。也可以添加 BV 号或导入字幕。
          </p>
          <div className="button-row">
            {prefs.keywords.map((w) => (
              <WebLink
                key={w}
                url={
                  "https://search.bilibili.com/video?keyword=" +
                  encodeURIComponent(w) +
                  "&order=click"
                }
              >
                在 B 站查看「{w}」
              </WebLink>
            ))}
          </div>
        </div>
      )}

      <div className="daily-keywords">
        <button onClick={() => onWord("")} aria-pressed={!word}>
          全部关键词
        </button>
        {prefs.keywords.map((w) => (
          <button
            key={w}
            aria-pressed={word === w}
            onClick={() => onWord(word === w ? "" : w)}
          >
            {w}
          </button>
        ))}
        {!!refreshed && (
          <small>
            上次更新　
            {new Date(refreshed).toLocaleString("zh-CN", {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            })}
          </small>
        )}
      </div>
    </section>
  );
}
