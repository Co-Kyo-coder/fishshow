import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ClipboardPaste,
  Clock3,
  FileVideo,
  Images,
  Link2,
  QrCode,
  ScanText,
  Zap,
} from "lucide-react";
import { desktop } from "../api";
import { clockTime, type Materials, type Video } from "../daily/domain";
import {
  manualSeconds,
  screenLinks,
  type ScreenAction,
  type ScreenItem,
} from "../daily/recognition";
import { biliTimeLink, readingError } from "../reading";
import { Modal } from "./common";
import { CopyText } from "./CopyText";
import { WebLink } from "./WebLink";
import "./screenRecognition.css";

type Props = {
  video: Video;
  data: Materials;
  busy: boolean;
  ask: (message: string) => Promise<boolean>;
  onAction: (action: ScreenAction) => Promise<boolean>;
};

function TimePicker({
  remote,
  busy,
  submit,
}: {
  remote: boolean;
  busy: boolean;
  submit: (action: ScreenAction) => void;
}) {
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [allowed, setAllowed] = useState(false);
  async function choose() {
    try {
      const file = await open({
        multiple: false,
        filters: [
          {
            name: "本地视频",
            extensions: ["mp4", "m4v", "mov", "mkv", "webm", "avi", "flv"],
          },
        ],
      });
      if (file) {
        setPath(file);
        setAllowed(false);
        setError("");
      }
    } catch (reason) {
      setError(readingError(reason));
    }
  }
  return (
    <form
      className="speech-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setError("");
        try {
          const seconds = manualSeconds(
            String(form.get("start")),
            String(form.get("end")),
          );
          submit({ kind: "time", seconds, localPath: path || undefined });
        } catch (reason) {
          setError(readingError(reason));
        }
      }}
    >
      {remote && !path ? (
        <p>
          将从 B 站联网读取当前分 P 的指定片段。也可
          <button
            type="button"
            className="text-link"
            onClick={choose}
            disabled={busy}
          >
            改用本地视频
          </button>
          。
        </p>
      ) : (
        <div className="speech-file">
          <button
            type="button"
            className="button small"
            onClick={choose}
            disabled={busy}
          >
            <FileVideo size={15} />
            {path ? "重选视频" : "选择本地视频"}
          </button>
          {remote && (
            <button
              type="button"
              className="text-link"
              disabled={busy}
              onClick={() => {
                setPath("");
                setAllowed(false);
                setError("");
              }}
            >
              改用 B 站
            </button>
          )}
          <span>
            {path.split(/[\\/]/).pop() ||
              "请选择对应的原视频，文件路径不会保存。"}
          </span>
        </div>
      )}
      <p>
        可填秒数、分:秒或时:分:秒。只填开始时间识别一帧，填写范围则每 2
        秒取一帧，最长 30 秒。
      </p>
      <div className="speech-options">
        <label>
          开始时间
          <input name="start" disabled={busy} required placeholder="03:25" />
        </label>
        <label>
          结束时间（可选）
          <input name="end" disabled={busy} placeholder="03:35" />
        </label>
      </div>
      <label className="speech-permission">
        <input
          type="checkbox"
          disabled={busy}
          checked={allowed}
          onChange={(e) => setAllowed(e.target.checked)}
        />
        我有权提取此视频的画面
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button
          className="button primary"
          disabled={busy || !allowed || (!remote && !path)}
        >
          开始识别
        </button>
      </div>
    </form>
  );
}

const sourceName = {
  quick: "快速识别",
  frame: "已有截图",
  paste: "导入图片",
  time: "指定时间",
};

function ImagePreview({ src }: { src: string }) {
  const [actual, setActual] = useState(false);
  return (
    <div className="screen-image">
      <button
        type="button"
        aria-label={actual ? "适应窗口" : "按原始大小查看"}
        aria-pressed={actual}
        onClick={() => setActual(!actual)}
      >
        <img className="daily-zoom" src={src} alt="识别原图" />
      </button>
    </div>
  );
}

function ScreenResult({
  item,
  url,
  links,
  busy,
  inspect,
  remove,
}: {
  item: ScreenItem;
  url: string;
  links: string[];
  busy: boolean;
  inspect: () => void;
  remove: () => void;
}) {
  const time = item.seconds === undefined ? "" : clockTime(item.seconds);
  const replay = biliTimeLink(url, time);
  const values = new Set([...item.qr, ...links]);
  return (
    <li className="screen-result">
      <button
        className="screen-thumb"
        aria-label={"查看截图 " + time}
        onClick={inspect}
      >
        <img loading="lazy" src={item.src} alt="" />
      </button>
      <div>
        <div className="screen-row">
          {replay ? <WebLink url={replay}>{time} · 回看</WebLink> : time}
          <strong>{sourceName[item.source]}</strong>
          {item.model && <span>{item.model}</span>}
          {item.corrected && <span>已纠错</span>}
        </div>
        {[...values].map((value) => {
          const qr = item.qr.includes(value);
          return (
            <div className="screen-value" key={value}>
              {qr ? (
                <QrCode aria-label="二维码" size={16} />
              ) : (
                <Link2 aria-label="链接" size={16} />
              )}
              <code>{value}</code>
              <CopyText
                text={value}
                label={qr ? "复制二维码内容" : "复制链接"}
              />
            </div>
          );
        })}
        {item.text && !values.has(item.text.trim()) && (
          <p className="screen-preview">{item.text}</p>
        )}
        <div className="screen-row">
          {item.text && <CopyText text={item.text} label="复制文字" />}
          <button className="text-link" onClick={inspect}>
            纠错
          </button>
          <button className="text-link" disabled={busy} onClick={remove}>
            删除
          </button>
        </div>
      </div>
    </li>
  );
}

export function ScreenRecognition({ video, data, busy, ask, onAction }: Props) {
  const [dialog, setDialog] = useState<
    "frame" | "paste" | "time" | ScreenItem
  >();
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const { quick, items, warnings } = data.recognition ?? {};
  const results = useMemo(
    () =>
      (items ?? [])
        .map((item) => ({ item, links: screenLinks(item) }))
        .sort(
          (a, b) =>
            Number(!!(b.links.length || b.item.qr.length)) -
            Number(!!(a.links.length || a.item.qr.length)),
        ),
    [items],
  );
  const links = new Set(results.flatMap((row) => row.links));
  const qr = new Set(results.flatMap(({ item }) => item.qr));
  const disabled = busy || running;
  function show(next?: typeof dialog) {
    if (running) return;
    setError("");
    setDialog(next);
  }
  async function submit(action: ScreenAction) {
    if (disabled) return;
    setRunning(true);
    setError("");
    try {
      if (
        action.kind === "quick" &&
        video.url &&
        !(await ask(
          "请确认你有权读取此视频。将识别已有截图，并根据字幕提示联网获取当前分 P 的相关画面。",
        ))
      )
        return;
      if (
        action.kind === "remove" &&
        !(await ask(
          "确定删除这条识别结果及关联的画面副本？原视频和已采集的截图会保留。",
        ))
      )
        return;
      if (await onAction(action)) setDialog(undefined);
    } catch (reason) {
      setError(readingError(reason));
    } finally {
      setRunning(false);
    }
  }
  const notice = error && <p role="alert">{error}</p>;
  return (
    <section
      className="screen-recognition"
      aria-label="画面识别"
      onPaste={(e) => {
        if (dialog !== "paste" || disabled) return;
        e.preventDefault();
        const file = Array.from(e.clipboardData.files).find((f) =>
          f.type.startsWith("image/"),
        );
        if (file) void submit({ kind: "paste", file });
        else setError("剪贴板里未找到图片，请复制截图后再粘贴。");
      }}
    >
      <div className="daily-row">
        <h3>
          <ScanText size={18} />
          画面识别
        </h3>
        {quick && <span>快速识别已检查 {quick.count} 张画面</span>}
        <button disabled>深度扫描 · 待开放</button>
      </div>
      <div className="screen-row">
        <button
          className="button small"
          disabled={
            disabled ||
            !desktop ||
            !(data.frames.length || (video.url && data.transcript))
          }
          onClick={() => void submit({ kind: "quick" })}
        >
          <Zap size={15} />
          {quick ? "重新快速识别" : "快速识别"}
        </button>
        <button
          className="button small"
          disabled={disabled || !desktop || !data.frames.length}
          onClick={() => show("frame")}
        >
          <Images size={15} />
          选取截图
        </button>
        <button
          className="button small"
          disabled={disabled || !desktop}
          onClick={() => show("paste")}
        >
          <ClipboardPaste size={15} />
          粘贴截图
        </button>
        <button
          className="button small"
          disabled={disabled || !desktop}
          onClick={() => show("time")}
        >
          <Clock3 size={15} />
          指定时间
        </button>
      </div>
      <p>
        二维码在本机解析。文字默认用本机 OCR 识别，可在「AI 设置 → 图片识别
        AI」单独启用图片模型。
      </p>
      {[...new Set([...(quick?.warnings ?? []), ...(warnings ?? [])])].map(
        (warning) => (
          <p key={warning} className="danger-text">
            {warning}
          </p>
        ),
      )}
      {!dialog && notice}
      {results.length ? (
        <details open>
          <summary>
            {results.length} 条结果 · {links.size} 条链接 · {qr.size} 个二维码
          </summary>
          <p>点击截图可查看原图和完整文字，复制链接前请核对原图。</p>
          <ul className="screen-results">
            {results.map(({ item, links }) => (
              <ScreenResult
                key={item.id}
                item={item}
                url={video.url}
                links={links}
                busy={disabled}
                inspect={() => show(item)}
                remove={() => void submit({ kind: "remove", id: item.id })}
              />
            ))}
          </ul>
        </details>
      ) : quick && quick.count > 0 ? (
        <p>暂无识别结果，可指定时间或粘贴更清晰的截图。</p>
      ) : null}
      {dialog && (
        <Modal
          title={
            typeof dialog === "string"
              ? { frame: "选取截图", paste: "粘贴截图", time: "指定时间" }[
                  dialog
                ]
              : "查看截图与纠错"
          }
          close={() => show()}
        >
          {dialog === "frame" ? (
            <div className="daily-frames">
              {data.frames.map((frame, i) => (
                <button
                  key={i}
                  disabled={disabled}
                  onClick={() => void submit({ kind: "frame", frame })}
                >
                  <img src={frame.src} alt="识别截图" />
                  <span>{clockTime(frame.seconds)}</span>
                </button>
              ))}
            </div>
          ) : dialog === "paste" ? (
            <div className="screen-paste">
              <ClipboardPaste size={26} />
              <strong>按 Ctrl + V 粘贴截图</strong>
              <p>粘贴或选取图片后开始识别。支持 PNG、JPEG。</p>
              <label className="button small daily-file">
                选择图片
                <input
                  aria-label="选择图片"
                  type="file"
                  disabled={disabled}
                  accept="image/png,image/jpeg"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void submit({ kind: "paste", file });
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
          ) : dialog === "time" ? (
            <TimePicker remote={!!video.url} busy={disabled} submit={submit} />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit({
                  kind: "correct",
                  id: dialog.id,
                  text: String(new FormData(e.currentTarget).get("text")),
                });
              }}
            >
              <ImagePreview src={dialog.src} />
              <label>
                识别文字
                <textarea
                  rows={6}
                  name="text"
                  required
                  maxLength={65536}
                  defaultValue={dialog.text}
                  disabled={disabled}
                />
              </label>
              <div className="modal-actions">
                <button
                  type="button"
                  className="button"
                  disabled={running}
                  onClick={() => show()}
                >
                  取消
                </button>
                <button className="button primary" disabled={disabled}>
                  保存纠错
                </button>
              </div>
            </form>
          )}
          {running && <p role="status">正在处理，请稍候…</p>}
          {notice}
        </Modal>
      )}
    </section>
  );
}
