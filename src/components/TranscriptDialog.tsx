import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { AudioLines, Captions, FileAudio } from "lucide-react";
import { modelNames, type MediaStatus, type SpeechOptions } from "../biliText";
import { readingError } from "../reading";
import { Modal } from "./common";

export function TranscriptDialog({
  remote,
  oldText,
  close,
  start,
}: {
  remote: boolean;
  oldText: boolean;
  close: () => void;
  start: (file: string | null, options: SpeechOptions) => void;
}) {
  const [media, setMedia] = useState<MediaStatus>();
  const [language, setLanguage] = useState("auto");
  const [model, setModel] = useState("auto");
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let live = true;
    invoke<MediaStatus>("video_media_status")
      .then((info) => {
        if (live) {
          setMedia(info);
          setModel(info.defaultModel || "auto");
        }
      })
      .catch((e) => {
        if (live) setError(readingError(e));
      });
    return () => {
      live = false;
    };
  }, []);
  async function choose() {
    setError("");
    try {
      const file = await open({
        multiple: false,
        filters: [
          {
            name: "本地视频或音频",
            extensions: [
              "mp4",
              "m4v",
              "mov",
              "mkv",
              "webm",
              "avi",
              "flv",
              "mp3",
              "m4a",
              "wav",
              "aac",
              "flac",
              "ogg",
              "opus",
            ],
          },
        ],
      });
      if (file) {
        setPath(file);
        setAllowed(false);
      }
    } catch (e) {
      setError(readingError(e));
    }
  }
  const ready = !!media?.ffmpeg && media.whisper;
  const ok = allowed && (remote || (!!path && !!media?.ffmpeg));
  return (
    <Modal
      title={remote ? (oldText ? "重新获取字幕" : "获取字幕") : "本地转录"}
      close={close}
    >
      <form
        className="speech-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) start(remote ? null : path, { model, language });
        }}
      >
        {remote ? (
          <p>
            {oldText &&
              "将跳过本机缓存。新字幕会设为当前版本，旧字幕可在「字幕版本」中恢复。笔记保留，文字变化后需重新生成总结。"}
            优先读取当前分 P 的 B
            站字幕。没有可用字幕时，临时获取媒体并在本机转录音轨。不会保留音视频，也不会发送给总结模型。
          </p>
        ) : (
          <>
            <div className="speech-file">
              <button
                type="button"
                className="button small"
                onClick={() => void choose()}
              >
                <FileAudio size={16} />
                选择本地文件
              </button>
              <span>
                {path.split(/[\\/]/).pop() || "选择视频或音频，最长 2 小时"}
              </span>
            </div>
            <p>
              先读取文件内嵌字幕，没有文字字幕时在本机转录。
              {oldText && "保留原文和笔记，文字变化后需重新总结。"}
            </p>
          </>
        )}
        {ready ? (
          <>
            <div className="speech-options">
              <label>
                转录语言
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                >
                  <option value="auto">自动识别</option>
                  <option value="zh">中文 · 简体</option>
                  <option value="en">英语</option>
                  <option value="ja">日语</option>
                </select>
              </label>
              <label>
                转录模型
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                >
                  {(media.models?.length ? media.models : ["auto"]).map((m) => (
                    <option key={m} value={m}>
                      {modelNames[m] || "默认 Whisper 模型"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </>
        ) : media ? (
          <p className="notice info">
            本地工具未就绪。
            {remote
              ? "仍可获取站内字幕。"
              : media.ffmpeg
                ? "仍可读取内嵌字幕。"
                : ""}
            请在「AI 设置」检查 FFmpeg 和 Whisper。
          </p>
        ) : (
          !error && <p role="status">正在检查本机工具…</p>
        )}
        {error && (
          <p role="alert" className="notice error">
            {error}
          </p>
        )}
        <label className="speech-permission">
          <input
            type="checkbox"
            checked={allowed}
            onChange={(e) => setAllowed(e.target.checked)}
          />
          {remote
            ? "我有权读取此视频的字幕，并在缺失时获取音轨转录"
            : "我有权在本机转录此文件"}
        </label>
        <div className="modal-actions">
          <button type="button" className="button" onClick={close}>
            取消
          </button>
          <button type="submit" className="button primary" disabled={!ok}>
            {remote ? <Captions size={16} /> : <AudioLines size={16} />}
            {remote ? "开始获取" : "开始转录"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
