import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle } from "lucide-react";
import { desktop } from "../api";

import { readBiliText, type BiliSubtitle } from "../biliText";
export type { BiliSubtitle } from "../biliText";

export function BiliImport({
  onSave,
  onDirty,
  toLocal,
  initialUrl = "",
  onAccount,
}: {
  onSave: (result: BiliSubtitle) => Promise<void>;
  onDirty: (dirty: boolean) => void;
  toLocal: () => void;
  initialUrl?: string;
  onAccount: (url: string) => void;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [loggedIn, setLoggedIn] = useState(false);
  const [consent, setConsent] = useState(false);
  const [session, setSession] = useState("");
  const [recognizing, setRecognizing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    if (desktop) {
      invoke<{ loggedIn: boolean }>("bili_account_status")
        .then((account) => {
          if (active.current) setLoggedIn(account.loggedIn);
        })
        .catch(() => {});
    }
    return () => {
      active.current = false;
    };
  }, []);
  const dirty = Boolean(url !== initialUrl || session);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!url.trim() || !consent || busy || !desktop) return;
    setBusy(true);
    setError("");
    try {
      const result = await readBiliText(
        {
          url: url.trim(),
          rightsConfirmed: consent,
          sessdata: session.trim() || null,
        },
        undefined,
        async () => active.current,
        () => setRecognizing(true),
      );
      if (active.current) await onSave(result);
    } catch (cause) {
      if (active.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (active.current) {
        setBusy(false);
        setRecognizing(false);
        setSession("");
      }
    }
  }
  return (
    <form className="reading-form card" onSubmit={submit}>
      <label>
        视频链接或 BV 号
        <input
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setConsent(false);
          }}
          autoFocus
          required
          maxLength={4096}
          disabled={busy}
          placeholder="https://www.bilibili.com/video/BV…"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <div className="reading-account-line">
        <span>
          {loggedIn
            ? "读取时会使用已登录的 B 站账号。"
            : "部分字幕需要登录 B 站后读取。"}
        </span>
        <button
          type="button"
          className="text-link"
          disabled={busy || !desktop}
          onClick={() => onAccount(url)}
        >
          {loggedIn ? "管理 B 站账号" : "扫码登录"}
        </button>
      </div>
      <details className="reading-optional">
        <summary>临时使用其他会话</summary>
        <label>
          本次读取的 SESSDATA（选填）
          <input
            type="password"
            autoComplete="off"
            disabled={busy}
            value={session}
            onChange={(e) => setSession(e.target.value)}
            maxLength={8192}
          />
        </label>
        <p>仅发往 B 站官方接口，本次读取结束后清除。</p>
      </details>
      <label className="reading-permission">
        <input
          type="checkbox"
          checked={consent}
          disabled={busy}
          onChange={(e) => setConsent(e.target.checked)}
        />
        允许联网读取这个视频的字幕和标签，无字幕时临时获取音轨并在本机转录
      </label>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {!desktop && <p>请在 FishShow 桌面程序中读取 B 站字幕。</p>}
      <div className="reading-form-actions">
        <button
          className="text-link"
          type="button"
          onClick={toLocal}
          disabled={busy}
        >
          改用字幕文件
        </button>
        <button
          className="button primary"
          disabled={!desktop || busy || !url.trim() || !consent}
        >
          {busy && <LoaderCircle size={14} className="spin" />}
          {busy
            ? recognizing
              ? "无字幕，正在本地转录…"
              : "正在读取字幕…"
            : "读取并保存"}
        </button>
      </div>
    </form>
  );
}
