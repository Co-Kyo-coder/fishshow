import { invoke } from "@tauri-apps/api/core";
import { readingError } from "../reading";
import { videoTarget, type Frame, type Materials, type Video } from "./domain";
import {
  cueSeconds,
  editRecognition,
  mergeRecognition,
  type ScreenAction,
  type ScreenItem,
  type Recognition,
  type VisionSettings,
} from "./recognition";

type Shot = Pick<ScreenItem, "src" | "seconds">;
type Progress = (message: string) => void;
type Confirm = (message: string) => Promise<boolean>;
const isImage = (src: string) => /^data:image\/(?:png|jpeg);base64,/i.test(src);

// Re-encode the pixels of user-supplied images to strip metadata such as GPS.
// This copy is the only version saved locally or sent to an opted-in model.
async function importImage(file: File) {
  if (
    !["image/jpeg", "image/png"].includes(file.type) ||
    file.size > 20 * 1024 * 1024
  )
    throw Error("请选择 20 MB 以内的 PNG 或 JPEG 截图。");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error("无法读取这张图片，请换一张 PNG 或 JPEG 截图。");
  });
  try {
    const canvas = document.createElement("canvas");
    const ratio = Math.min(
      1,
      4096 / Math.max(bitmap.width, bitmap.height),
      Math.sqrt((4096 * 2304) / (bitmap.width * bitmap.height)),
    );
    canvas.width = Math.max(1, Math.floor(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.floor(bitmap.height * ratio));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("无法处理截图。");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.97, 0.87, 0.72]) {
      const src = canvas.toDataURL("image/jpeg", quality);
      if (isImage(src) && src.length < 5_590_000) return src;
    }
    throw Error("截图过大，请裁剪后重试。");
  } finally {
    bitmap.close();
  }
}

async function decodeQR(src: string, worker: Worker): Promise<string[]> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  const ratio = Math.min(
    1,
    1920 / Math.max(image.naturalWidth, image.naturalHeight),
  );
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error();
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(reject, 8000);
    worker.onmessage = (event: MessageEvent<string[]>) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.onerror = () => {
      clearTimeout(timer);
      reject();
    };
    worker.postMessage(pixels, [pixels.data.buffer]);
  });
}

async function capture(source: string, seconds: number[], warnings: string[]) {
  const result = await invoke<{ frames: Frame[]; warnings: string[] }>(
    "capture_recognition_frames",
    { source, seconds, rightsConfirmed: true },
  );
  warnings.push(...result.warnings);
  return result.frames;
}

async function readShots(
  frames: Shot[],
  source: ScreenItem["source"],
  vision: VisionSettings | undefined,
  manual: boolean,
  step: Progress,
  warnings: string[],
  stopped: () => boolean,
) {
  const items: ScreenItem[] = [];
  let worker: Worker | undefined;
  let count = 0;
  if (typeof Worker !== "undefined") {
    try {
      worker = new Worker(new URL("./qr.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      warnings.push("二维码识别组件不可用。");
    }
  }
  try {
    for (const frame of frames) {
      if (stopped()) break;
      const { src, seconds } = frame;
      if (!isImage(src)) continue;
      step("识别画面 " + ++count + "/" + frames.length);
      const qr = worker
        ? decodeQR(src, worker).catch(() => {
            warnings.push("部分画面的二维码读取失败。");
            worker?.terminate();
            worker = undefined;
            return [];
          })
        : Promise.resolve([]);
      let text = "";
      let model: string | undefined;
      if (vision) {
        try {
          text = await invoke<string>("recognize_image", {
            image: src,
            expectedRevision: vision.revision,
            manualConfirmed: manual,
          });
          model = vision.model;
        } catch (reason) {
          warnings.push(
            "图片 AI 调用失败，已改用本机识别。" + readingError(reason),
          );
          // Do not repeat a failed or no-longer-authorized external request.
          vision = undefined;
        }
      }
      if (!text?.trim()) {
        model = undefined;
        try {
          text = await invoke<string>("screen_ocr", { image: src });
        } catch (reason) {
          warnings.push("本机文字识别 · " + readingError(reason));
        }
      }
      const codes = await qr;
      if (text?.trim() || codes.length)
        items.push({
          id: crypto.randomUUID(),
          source,
          seconds,
          src,
          text: text || "",
          qr: codes,
          model,
        });
    }
  } finally {
    worker?.terminate();
  }
  return { items, count };
}

// A summary can reuse recognition from collection even after a restart.
// No local file path, credential or OCR text enters the cache key.
async function quickKey(frames: Frame[], seconds: number[], revision: number) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([1, frames, seconds, revision]),
  );
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function recognizeScreens(
  video: Video,
  materials: Materials,
  action: ScreenAction,
  step: Progress,
  options: {
    ask?: Confirm;
    localPath?: string | null;
    stopped?: () => boolean;
  } = {},
): Promise<Recognition | undefined> {
  const previous = materials.recognition ?? { items: [] };
  if (action.kind === "correct" || action.kind === "remove")
    return editRecognition(previous, action);
  const { ask, localPath, stopped = () => false } = options;
  const quick = action.kind === "quick";
  const hints = quick ? cueSeconds(materials.transcript) : [];
  const existing = materials.frames
    .filter((frame) => isImage(frame.src))
    .slice(0, 3);
  if (
    quick &&
    !existing.length &&
    !(hints.length && (localPath || video.url))
  ) {
    if (ask)
      throw Error("没有可识别的截图或带时间的字幕线索，请指定时间或粘贴截图。");
    return undefined;
  }
  const warnings: string[] = [];
  let vision: VisionSettings | undefined;
  try {
    const settings = await invoke<VisionSettings>("get_vision_settings");
    if (settings.mode === "auto" || (ask && settings.mode === "manual")) {
      if (settings.configured) vision = settings;
      else warnings.push("图片 AI 尚未配置完整，本次仅用本机识别。");
    }
  } catch {
    warnings.push("未能读取图片 AI 设置，仅用本机识别。");
  }
  const key = quick
    ? await quickKey(
        existing,
        hints,
        vision?.mode === "auto" ? vision.revision : 0,
      )
    : "";
  if (!ask && previous.quick?.key === key) return undefined;
  if (vision && ask) {
    const limit = quick
      ? existing.length + (video.url ? hints.length : 0)
      : action.kind === "time"
        ? action.seconds.length
        : 1;
    if (
      !(await ask(
        "将发送最多 " +
          limit +
          " 张截图给图片模型 " +
          vision.model +
          "（" +
          vision.endpoint +
          "），每张一次请求，可能包含隐私信息并产生费用。确认发送吗？",
      ))
    )
      return undefined;
  }
  if (stopped()) return undefined;
  let frames: Shot[];
  if (action.kind === "paste") {
    frames = [{ src: await importImage(action.file) }];
  } else if (action.kind === "frame") {
    if (
      !materials.frames.some(
        (f) => f.src === action.frame.src && f.seconds === action.frame.seconds,
      )
    )
      throw Error("这张截图已更新，请重新选择。");
    frames = [action.frame];
  } else if (action.kind === "time") {
    const source = action.localPath || (video.url && videoTarget(video).url);
    if (!source) throw Error("请选择对应的本地视频。");
    step("提取指定时间的高清画面");
    frames = await capture(source, action.seconds, warnings);
  } else {
    frames = [...existing];
    if (hints.length && (localPath || video.url)) {
      step("按字幕提示提取高清画面");
      try {
        const source = localPath || videoTarget(video).url;
        frames.push(...(await capture(source, hints, warnings)));
      } catch (reason) {
        warnings.push("字幕定位取图 · " + readingError(reason));
      }
    } else if (hints.length) {
      warnings.push("未保留本地视频路径，可在「指定时间」中重新选择原视频。");
    }
  }
  const seen = new Set<string>();
  const unique = frames.filter(({ src }) => {
    if (seen.has(src)) return false;
    seen.add(src);
    return true;
  });
  const { items, count } = await readShots(
    unique,
    action.kind,
    vision,
    !!ask,
    step,
    warnings,
    stopped,
  );
  if (stopped()) return undefined;
  const notices = [...new Set(warnings)];
  if (!quick && !items.length)
    throw Error(
      notices.join(" ") || "未识别到文字或二维码，请换一张更清晰的截图。",
    );
  const merged = mergeRecognition(
    previous.items,
    items,
    quick && !notices.length && !!count,
  );
  return quick
    ? { ...previous, items: merged, quick: { key, count, warnings: notices } }
    : { ...previous, items: merged, warnings: notices };
}
