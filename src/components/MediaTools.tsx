import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, LoaderCircle, RefreshCw } from "lucide-react";
import { desktop } from "../api";
import { modelNames, type MediaStatus } from "../biliText";
import { readingError } from "../reading";
import "./mediaTools.css";

type Tools = {
  media?: MediaStatus;
  installing: boolean;
  error: string;
};

// An installation outlives its dialog. Keep progress and results available
// when the user returns to a different transcription entry point.
let tools: Tools = { installing: false, error: "" };
let request = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function update(next: Tools) {
  tools = next;
  listeners.forEach((listener) => listener());
}
export async function checkMediaTools() {
  if (!desktop || tools.installing) return;
  const token = ++request;
  try {
    const media = await invoke<MediaStatus>("video_media_status");
    if (token === request) update({ media, installing: false, error: "" });
  } catch (error) {
    if (token === request)
      update({ installing: false, error: readingError(error) });
  }
}
async function install() {
  if (!desktop || tools.installing) return;
  request++;
  update({ ...tools, installing: true, error: "" });
  try {
    const media = await invoke<MediaStatus>("install_media_tools");
    update({ media, installing: false, error: "" });
  } catch (error) {
    update({ ...tools, installing: false, error: readingError(error) });
  }
}
export function useMediaTools() {
  const current = useSyncExternalStore(subscribe, () => tools);
  useEffect(() => {
    void checkMediaTools();
    window.addEventListener("focus", checkMediaTools);
    return () => window.removeEventListener("focus", checkMediaTools);
  }, []);
  return current;
}

export function MediaToolsPanel({ tools }: { tools: Tools }) {
  const { media, installing, error } = tools;
  if (!desktop) return <p>请在 FishShow 桌面版中检查本地转录组件。</p>;
  const ready = media?.ffmpeg && media.whisper;
  const cli = media?.whisperCli ?? media?.whisper;
  const model = !!media?.models?.length || !!media?.whisper;
  const override = media?.ffmpegOverride && !media.ffmpeg;
  const size = Math.round(
    (media?.ffmpeg ? 0 : 119.47) + (cli ? 0 : 9.17) + (model ? 0 : 147.95),
  );
  const components = [
    ["FFmpeg", "提取音轨", media?.encoder ?? media?.ffmpeg],
    ["ffprobe", "识别音视频轨道", media?.probe ?? media?.ffmpeg],
    ["Whisper", "识别语音", cli],
    [
      "转录模型",
      media?.defaultModel ? modelNames[media.defaultModel] : "Whisper Base",
      model,
    ],
  ] as const;
  return (
    <section className="media-tools" aria-label="本地转录组件">
      <strong>
        {ready
          ? "本地转录已就绪"
          : media
            ? "请补全本地转录组件"
            : error
              ? "无法检查本地转录组件"
              : "正在检查本地转录组件…"}
      </strong>
      {media && (
        <>
          <p>
            语音识别在这台电脑上运行，无需 API 密钥，音视频不会上传给模型服务。
          </p>
          <ul>
            {components.map(([name, description, found]) => (
              <li key={name}>
                <b>{name}</b>
                <span>{description}</span>
                <strong className={found ? "available" : "missing"}>
                  {found ? "已就绪" : "缺少"}
                </strong>
              </li>
            ))}
          </ul>
          {override ? (
            <p>
              请在 FISHSHOW_FFMPEG_DIR 指向的文件夹补齐 ffmpeg.exe 和
              ffprobe.exe，或取消该设置并重启 FishShow。
            </p>
          ) : (
            !ready && (
              <p>
                从 GitHub 或 Hugging Face 下载缺少的组件，校验后放到程序旁的{" "}
                <code>media-tools</code> 文件夹。已有文件会保留。
              </p>
            )
          )}
        </>
      )}
      {error && (
        <p className="danger-text" role="alert">
          {error}
        </p>
      )}
      {installing ? (
        <p role="status" className="media-progress">
          <LoaderCircle size={16} className="spin-daily" />
          正在下载并校验组件。可关闭此窗口，请保持 FishShow 运行。
        </p>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="button small"
            onClick={() => void checkMediaTools()}
          >
            <RefreshCw size={15} />
            重新检查
          </button>
          {media && !ready && !override && (
            <button
              type="button"
              className="button primary small"
              onClick={() => void install()}
            >
              <Download size={15} />
              下载并补全（约 {size} MB）
            </button>
          )}
        </div>
      )}
    </section>
  );
}
