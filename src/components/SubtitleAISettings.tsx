import { invoke, isTauri } from "@tauri-apps/api/core";
import { KeyRound, SlidersHorizontal } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { modelNames, type MediaStatus } from "../biliText";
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

function LocalMediaTools({ status }: { status?: MediaStatus }) {
  const [local, setLocal] = useState<MediaStatus>();
  const [error, setError] = useState("");
  const media = status ?? local;
  useEffect(() => {
    if (status || !isTauri()) return;
    let request = 0;
    async function check() {
      const token = ++request;
      try {
        const next = await invoke<MediaStatus>("video_media_status");
        if (request === token) {
          setLocal(next);
          setError("");
        }
      } catch (e) {
        if (request === token) setError(String(e));
      }
    }
    void check();
    window.addEventListener("focus", check);
    return () => {
      request++;
      window.removeEventListener("focus", check);
    };
  }, [status]);
  if (!isTauri()) return null;
  return (
    <section className="daily-tools card">
      <h2>本地截图和语音转录</h2>
      {media ? (
        <p>
          FFmpeg 与 ffprobe · {media.ffmpeg ? "已就绪" : "未检测到"}　 Whisper
          与模型 · {media.whisper ? "已就绪" : "未检测到"}
          {media.defaultModel && (
            <>
              <br />
              默认转录模型 · {modelNames[media.defaultModel]}
            </>
          )}
        </p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        <p role="status">正在检查本地工具…</p>
      )}
      <p>
        优先读取 B 站字幕。没有可用字幕时，使用 FFmpeg 和 whisper.cpp
        在本机转录。在视频详情的「原始资料」里可以选择转录语言和模型，也可转录本地音视频。
      </p>
      {media && (!media.ffmpeg || !media.whisper) && (
        <p>
          在 FishShow 源码目录运行{" "}
          <code>
            powershell.exe -NoProfile -File .\scripts\install-media.ps1
          </code>{" "}
          可安装到发布目录。也可在程序旁放置
          ffmpeg.exe、ffprobe.exe、whisper-cli.exe 及其依赖和 ggml-base.bin。
        </p>
      )}
    </section>
  );
}

export function SubtitleAISettings({
  onDirty,
  back,
  media,
}: {
  onDirty?: (dirty: boolean) => void;
  back?: ReactNode;
  media?: MediaStatus;
} = {}) {
  const [saved, setSaved] = useState<AISettings | null>(null);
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
    (endpoint !== saved.endpoint || model !== saved.model || action !== "keep");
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
    invoke<AISettings>("get_ai_settings")
      .then((value) => {
        if (!active) return;
        const previous = !value.model && legacyDraft();
        setSaved(value);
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
  }, [readAttempt]);

  function keyAction(next: KeyAction) {
    setAction(next);
    setKey("");
    setError("");
    setStatus("");
  }

  function editEndpoint(value: string) {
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
      const latest = await invoke<AISettings>("get_ai_settings");
      setSaved(latest);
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
      const result = await invoke<AISettings>("save_ai_settings", {
        endpoint: endpoint.trim(),
        model: model.trim(),
        keyAction: action,
        apiKey: action === "replace" ? key.trim() : null,
        expectedRevision: saved.revision,
      });
      setSaved(result);
      setEndpoint(result.endpoint);
      setModel(result.model);
      setKey("");
      setAction("keep");
      try {
        localStorage.removeItem(oldPrefs);
      } catch {
        /* Optional legacy cleanup. */
      }
      setStatus(
        !result.configured && result.model
          ? "已保存模型，请添加 API 密钥后再使用。"
          : "AI 设置已保存。",
      );
      window.dispatchEvent(new Event("fishshow-ai-settings-saved"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="subtitle-ai-settings">
      <header className="page-heading">
        <div>
          <h1>AI 设置</h1>
          <p>用于每日精选的长短总结和视频笔记的 AI 提取。</p>
        </div>
        {back}
      </header>
      <form className="card subtitle-settings-form" onSubmit={save}>
        <fieldset disabled={busy || !saved}>
          <section className="subtitle-settings-group">
            <h2>
              <SlidersHorizontal size={19} aria-hidden="true" /> 模型服务
            </h2>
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
            <label htmlFor="subtitle-ai-endpoint">接口地址</label>
            <input
              id="subtitle-ai-endpoint"
              type="url"
              maxLength={2048}
              required
              spellCheck={false}
              value={endpoint}
              onChange={(e) => editEndpoint(e.target.value)}
            />
            <p>
              支持 OpenAI Chat Completions 兼容接口。本机可使用
              HTTP，远程服务请使用 HTTPS。
            </p>
            <label htmlFor="subtitle-ai-model">模型名称</label>
            <input
              id="subtitle-ai-model"
              maxLength={180}
              required
              spellCheck={false}
              placeholder="填写服务提供的模型名称"
              value={model}
              onChange={(e) => {
                setModel(e.target.value);
                setStatus("");
              }}
            />
          </section>
          <section className="subtitle-settings-group subtitle-key-section">
            <h2>
              <KeyRound size={19} aria-hidden="true" /> API 密钥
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
                <label htmlFor="subtitle-ai-key">新 API 密钥</label>
                <input
                  id="subtitle-ai-key"
                  type="password"
                  autoComplete="new-password"
                  maxLength={4096}
                  required
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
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
            {!saved && !error && <span role="status">正在读取设置…</span>}
            <button
              className="button primary"
              disabled={
                !dirty ||
                !endpoint.trim() ||
                !model.trim() ||
                (action === "replace" && !key.trim())
              }
            >
              {busy ? "正在保存…" : "保存设置"}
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
      <LocalMediaTools status={media} />
    </section>
  );
}
