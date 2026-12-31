import { invoke, isTauri } from "@tauri-apps/api/core";
import { KeyRound, SlidersHorizontal } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { MediaToolsPanel, useMediaTools } from "./MediaTools";
import type { VisionMode } from "../daily/recognition";
import "./SubtitleAISettings.css";

export type AISettings = {
  endpoint: string;
  model: string;
  hasKey: boolean;
  configured: boolean;
  revision?: number;
};
type KeyAction = "keep" | "replace" | "clear";

const initialEndpoint = "http://127.0.0.1:11434/v1";
const oldPrefs = "fishshow.ai.preferences";

function legacyDraft() {
  try {
    const value = JSON.parse(localStorage.getItem(oldPrefs) || "null");
    if (
      value &&
      typeof value.endpoint === "string" &&
      typeof value.model === "string"
    )
      return { endpoint: value.endpoint, model: value.model };
  } catch {
    /* Old preferences are optional. */
  }
  return null;
}

export function SubtitleAISettings({
  onDirty,
  back,
}: {
  onDirty?: (dirty: boolean) => void;
  back?: ReactNode;
} = {}) {
  const tools = useMediaTools();
  const [textDirty, setTextDirty] = useState(false);
  const [visionDirty, setVisionDirty] = useState(false);
  const [mode, setMode] = useState<VisionMode>();
  const callback = useRef(onDirty);
  callback.current = onDirty;
  useEffect(() => {
    callback.current?.(textDirty || visionDirty);
  }, [textDirty, visionDirty]);
  useEffect(() => () => callback.current?.(false), []);
  return (
    <section className="subtitle-ai-settings">
      <header className="page-heading">
        <div>
          <h1>AI 设置</h1>
          <p>文字模型用于标题筛选、视频总结、笔记提取和拍视频剧本生成。图片识别可单独配置。</p>
        </div>
        {back}
      </header>
      <details className="vision-settings card">
        <summary>
          图片识别 AI ·{" "}
          {mode
            ? { local: "仅本机", manual: "手动确认", auto: "自动调用" }[mode]
            : "配置模型"}
        </summary>
        <ModelForm vision onDirty={setVisionDirty} onMode={setMode} />
      </details>
      <ModelForm onDirty={setTextDirty} />
      {isTauri() && (
        <section className="daily-tools card">
          <h2>本地截图和语音转录</h2>
          <MediaToolsPanel tools={tools} />
        </section>
      )}
    </section>
  );
}

function ModelForm({
  vision = false,
  onDirty,
  onMode,
}: {
  vision?: boolean;
  onDirty: (value: boolean) => void;
  onMode?: (mode: VisionMode) => void;
}) {
  const getCommand = vision ? "get_vision_settings" : "get_ai_settings";
  const id = vision ? "vision-ai" : "subtitle-ai";
  const [mode, setMode] = useState<VisionMode>("local");
  const [consent, setConsent] = useState(false);
  const [saved, setSaved] = useState<
    (AISettings & { mode?: VisionMode }) | null
  >(null);
  const [endpoint, setEndpoint] = useState(initialEndpoint);
  const [model, setModel] = useState("");
  const [action, setAction] = useState<KeyAction>("keep");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const dirtyCallback = useRef(onDirty);
  dirtyCallback.current = onDirty;
  const dirty =
    !!saved &&
    (endpoint !== saved.endpoint ||
      model !== saved.model ||
      action !== "keep" ||
      (vision && mode !== (saved.mode ?? "local")));
  useEffect(() => {
    dirtyCallback.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => dirtyCallback.current?.(false), []);
  useEffect(() => {
    let active = true;
    if (!isTauri()) {
      setError("请在 FishShow 桌面版中配置模型。");
      return;
    }
    setError("");
    invoke<AISettings & { mode?: VisionMode }>(getCommand)
      .then((value) => {
        if (!active) return;
        const previous = !vision && !value.model && legacyDraft();
        setSaved(value);
        setMode(value.mode ?? "local");
        onMode?.(value.mode ?? "local");
        setEndpoint(previous ? previous.endpoint : value.endpoint);
        setModel(previous ? previous.model : value.model);
        if (previous) setStatus("已带入旧版的接口和模型，保存后即可使用。");
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [readAttempt, getCommand, vision, onMode]);

  function keyAction(next: KeyAction) {
    setConsent(false);
    setAction(next);
    setKey("");
    setError("");
    setStatus("");
  }

  function editEndpoint(value: string) {
    setConsent(false);
    setEndpoint(value);
    setKey("");
    setAction(
      saved?.hasKey && saved.endpoint.trim() !== value.trim()
        ? "clear"
        : "keep",
    );
    setStatus("");
  }

  async function refresh() {
    setBusy(true);
    try {
      const latest = await invoke<AISettings & { mode?: VisionMode }>(
        getCommand,
      );
      setSaved(latest);
      setConsent(false);
      onMode?.(latest.mode ?? "local");
      if (action === "keep" && latest.hasKey && latest.endpoint !== endpoint)
        setAction("clear");
      setStatus(
        `已读取其他窗口的设置（${latest.model || "未设置模型"} · ${latest.endpoint}）。当前草稿已保留，核对后即可保存。`,
      );
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!saved || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await invoke<AISettings & { mode?: VisionMode }>(
        vision ? "save_vision_settings" : "save_ai_settings",
        {
          ...(vision && { mode, autoConfirmed: mode === "auto" && consent }),
          endpoint: endpoint.trim(),
          model: model.trim(),
          keyAction: action,
          apiKey: action === "replace" ? key.trim() : null,
          expectedRevision: saved.revision,
        },
      );
      setSaved(result);
      onMode?.(result.mode ?? "local");
      setConsent(false);
      setEndpoint(result.endpoint);
      setModel(result.model);
      setKey("");
      setAction("keep");
      try {
        if (!vision) localStorage.removeItem(oldPrefs);
      } catch {
        /* Optional legacy cleanup. */
      }
      setStatus(
        !result.configured && result.model
          ? "已保存模型，请添加 API 密钥后再使用。"
          : vision
            ? "图片识别设置已保存。"
            : "AI 设置已保存。",
      );
      if (!vision)
        window.dispatchEvent(new Event("fishshow-ai-settings-saved"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card subtitle-settings-form" onSubmit={save}>
      <fieldset disabled={busy || !saved}>
        <section className="subtitle-settings-group">
          <h2>
            <SlidersHorizontal size={19} aria-hidden="true" />{" "}
            {vision ? "图片识别模型" : "模型服务"}
          </h2>
          {vision ? (
            <>
              <label htmlFor="vision-mode">图片识别方式</label>
              <select
                id="vision-mode"
                value={mode}
                onChange={(event) => {
                  setConsent(false);
                  setStatus("");
                  setMode(event.target.value as VisionMode);
                }}
              >
                <option value="local">仅本机 OCR 和二维码识别</option>
                <option value="manual">手动识别时确认调用图片 AI</option>
                <option value="auto">快速识别自动调用图片 AI</option>
              </select>
              <p>
                {mode === "local"
                  ? "默认不发送图片，已保存的图片模型和密钥保留。"
                  : mode === "manual"
                    ? "采集和总结只用本机识别。手动识别时，确认后才会向图片模型发送截图。"
                    : "采集、总结和批量、定时任务会自动发送截图。手动操作仍会逐次确认。每张截图请求一次，快速识别每条视频最多 13 次。"}
                二维码始终在本机解析。图片模型不可用时会尝试本机 OCR。
              </p>
            </>
          ) : (
            <div className="button-row">
              <button
                className="button small"
                type="button"
                onClick={() => {
                  editEndpoint("https://api.deepseek.com/chat/completions");
                  setModel("deepseek-flash");
                }}
              >
                使用 DeepSeek 预设
              </button>
              <span className="muted">填写后仍需保存设置</span>
            </div>
          )}
          <label htmlFor={id + "-endpoint"}>
            {vision ? "图片服务地址" : "接口地址"}
          </label>
          <input
            id={id + "-endpoint"}
            type="url"
            maxLength={2048}
            required
            spellCheck={false}
            value={endpoint}
            onChange={(e) => editEndpoint(e.target.value)}
          />
          <p>
            {vision
              ? "使用支持 image_url 图片输入的 Chat Completions 兼容接口。"
              : "支持 OpenAI Chat Completions 兼容接口。"}
            本机可使用 HTTP，远程服务请使用 HTTPS。
          </p>
          <label htmlFor={id + "-model"}>
            {vision ? "图片模型名" : "模型名称"}
          </label>
          <input
            id={id + "-model"}
            maxLength={180}
            required
            spellCheck={false}
            placeholder="填写服务提供的模型名称"
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setConsent(false);
              setStatus("");
            }}
          />
        </section>
        <section className="subtitle-settings-group subtitle-key-section">
          <h2>
            <KeyRound size={19} aria-hidden="true" />{" "}
            {vision ? "图片 API 密钥" : "API 密钥"}
          </h2>
          <p>
            {action === "clear"
              ? "保存后将清空原密钥。"
              : saved?.hasKey
                ? "已保存密钥，仅供原接口使用。"
                : /^https:\/\/api\.deepseek\.com(\/|$)/i.test(endpoint)
                  ? "DeepSeek 需要 API 密钥，请点击添加密钥。"
                  : "未保存密钥。免认证的本机服务可留空。"}
          </p>
          {action === "replace" ? (
            <>
              <label htmlFor={id + "-key"}>
                {vision ? "新图片 API 密钥" : "新 API 密钥"}
              </label>
              <input
                id={id + "-key"}
                type="password"
                autoComplete="new-password"
                maxLength={4096}
                required
                value={key}
                onChange={(e) => {
                  setConsent(false);
                  setKey(e.target.value);
                }}
              />
              <p>密钥由当前 Windows 用户加密保存。</p>
            </>
          ) : null}
          <div className="button-row">
            {action !== "replace" && (
              <button
                type="button"
                className="button small"
                onClick={() => keyAction("replace")}
              >
                {saved?.hasKey ? "更换密钥" : "添加密钥"}
              </button>
            )}
            {saved?.hasKey && action !== "clear" && (
              <button
                type="button"
                className="button small"
                onClick={() => keyAction("clear")}
              >
                清空密钥
              </button>
            )}
            {action === "replace" && (
              <button
                type="button"
                className="button small"
                onClick={() =>
                  keyAction(
                    saved?.hasKey && saved.endpoint !== endpoint
                      ? "clear"
                      : "keep",
                  )
                }
              >
                取消输入
              </button>
            )}
            {action === "clear" && saved?.endpoint === endpoint && (
              <button
                type="button"
                className="button small"
                onClick={() => keyAction("keep")}
              >
                保留原密钥
              </button>
            )}
          </div>
        </section>
        <div className="subtitle-settings-footer">
          {vision && mode === "auto" && dirty && (
            <label className="daily-checkbox">
              <input
                type="checkbox"
                required
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              我允许在采集、总结、批量和定时任务中自动向 {model || "图片模型"}（
              {endpoint}）发送视频截图，了解画面可能含隐私信息且请求可能收费。
            </label>
          )}
          {!saved && !error && <span role="status">正在读取设置…</span>}
          <button
            className="button primary"
            disabled={
              !dirty ||
              (vision && mode === "auto" && !consent) ||
              !endpoint.trim() ||
              !model.trim() ||
              (action === "replace" && !key.trim())
            }
          >
            {busy ? "正在保存…" : vision ? "保存图片识别设置" : "保存设置"}
          </button>
        </div>
      </fieldset>
      {status && (
        <p role="status" className="subtitle-settings-status">
          {status}
        </p>
      )}
      {error && (
        <div role="alert" className="notice error">
          {error}
          {isTauri() && (
            <button
              type="button"
              className="button small"
              disabled={busy}
              onClick={() =>
                saved ? void refresh() : setReadAttempt((n) => n + 1)
              }
            >
              {saved ? "重新读取并保留草稿" : "重新读取设置"}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
