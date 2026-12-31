import type { VideoRow } from "../daily/videoIndex";
import type islanders from "./islanders.json";
import { readMaterials } from "../daily/storage";
import { readTranscript, transcriptExcerpts } from "../reading";

export const actions = {
  idle: "自然播报",
  nod: "点头",
  wave: "挥手",
  read: "低头看稿",
  point: "指向屏幕",
  look: "转看大屏",
  explain: "双手讲解",
  think: "托腮思考",
  clap: "鼓掌",
  cheer: "欢呼小跳",
  bow: "鞠躬致谢",
};
export const expressions = {
  calm: "平静",
  smile: "微笑",
  surprise: "惊讶",
  focus: "专注",
};
export type Scene = {
  source: number;
  action: keyof typeof actions;
  expression: keyof typeof expressions;
  text: string;
};
export type Script = { title: string; scenes: Scene[] };
export type Source = { title: string; author: string; content: string };
export type Material = Source & { stills: HTMLImageElement[] };
export type Look = {
  host: keyof typeof islanders.models;
  dusk: boolean;
  pictures: boolean;
  subtitles: boolean;
};
export const fps = 12;
export const sampleRate = 24000;
export const perFrame = sampleRate / fps;
export const numberLabel = (n: number) => String(n).padStart(2, "0");
export const clock = (frame: number) =>
  numberLabel(Math.floor(frame / fps / 60)) +
  ":" +
  numberLabel(Math.floor(frame / fps) % 60);

export function shorten(value: string, size: number) {
  const text = value.trim();
  if (text.length <= size) return text;
  const chars = Array.from(text.slice(0, size * 2 + 1));
  return chars.length <= size ? text : chars.slice(0, size - 1).join("") + "…";
}

export function header({ video, note }: VideoRow): Material {
  return {
    title: shorten(
      note?.item.title || video.title || video.bvid || "本地视频",
      300,
    ),
    author: shorten(video.author, 120),
    content: shorten(video.short || note?.item.summary || "", 3000),
    stills: [],
  };
}

// Only local captures are drawable on the export canvas. The remote cover
// would both disclose the selection and taint the canvas under WebView2.
export async function material(row: VideoRow): Promise<Material> {
  const data = await readMaterials(row.video.id);
  const source = header(row);
  const summary = [
    source.content,
    data.digest?.long,
    row.note?.item.summary,
    ...(row.note?.item.points ?? []),
  ];
  const transcript =
    data.transcript ||
    (!data.digest?.long && row.note && (await readTranscript(row.note.id)));
  const plain = transcript
    ? transcriptExcerpts(transcript.slice(0, 16000))
        .map((p) => p.text)
        .join(" ")
    : "";
  const parts = [...summary, data.manualDescription, data.description, plain]
    .map((part) => (part ? shorten(part, 3000) : ""))
    .filter(Boolean);
  source.content = shorten([...new Set(parts)].join("\n"), 3000);
  for (const frame of data.frames.slice(0, 3)) {
    if (!/^data:image\/(jpeg|png|webp);base64,/i.test(frame.src)) continue;
    const image = new Image();
    image.src = frame.src;
    try {
      await image.decode();
      source.stills.push(image);
    } catch {
      /* Show the title card when no still can be decoded. */
    }
  }
  return source;
}

const introductions: Scene["action"][] = [
  "read",
  "look",
  "explain",
  "point",
  "think",
];

export function draft(title: string, sources: Source[]): Scene[] {
  return [
    {
      source: 0,
      action: "wave",
      expression: "smile",
      text:
        "大家好，欢迎收看《" +
        title +
        "》。今天为大家挑选了" +
        sources.length +
        "条视频。",
    },
    ...sources.map(({ title, content }, i): Scene => ({
      source: i + 1,
      action: introductions[i % introductions.length],
      expression: "calm",
      text:
        (i ? "接下来是" : "首先来看") +
        "《" +
        shorten(title, 42) +
        "》。" +
        shorten(content.replace(/\s+/g, " "), 95),
    })),
    {
      source: 0,
      action: "bow",
      expression: "smile",
      text: "以上就是今天的节目，感谢收看，我们下期再见！",
    },
  ];
}

export function issue(title: string, scenes: Scene[], count: number) {
  if (!title.trim() || Array.from(title).length > 32)
    return "节目名称需填写 1 至 32 个字。";
  if (
    scenes.length < 3 ||
    scenes.length > 40 ||
    scenes[0].source !== 0 ||
    scenes.at(-1)?.source !== 0
  )
    return "请保留开场、视频介绍和结束语，最多 40 个镜头。";
  for (const [i, scene] of scenes.entries()) {
    if (
      !scene.text.trim() ||
      Array.from(scene.text).length > 160 ||
      /[\r\n]/.test(scene.text)
    )
      return "请为第 " + (i + 1) + " 镜填写 1 至 160 字的单行台词。";
    if (
      (i > 0 &&
        i < scenes.length - 1 &&
        (!Number.isInteger(scene.source) ||
          scene.source < 1 ||
          scene.source > count)) ||
      !Object.hasOwn(actions, scene.action) ||
      !Object.hasOwn(expressions, scene.expression)
    )
      return "第 " + (i + 1) + " 镜的分镜设定无效。";
  }
  for (let i = 1; i <= count; i++)
    if (!scenes.some((scene) => scene.source === i))
      return "剧本缺少第 " + i + " 条视频，请为它安排镜头。";
  return "";
}

// One caption per screen. Prefer a nearby phrase boundary and apportion
// time by the number of characters, keeping punctuation with its phrase.
export function captions(text: string) {
  const chars = Array.from(text.trim());
  const result: { line: string; end: number }[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = Math.min(start + 24, chars.length);
    if (end < chars.length) {
      let cut = end;
      while (cut > start + 10 && !/[\s，。！？、；：,.!?]/.test(chars[cut - 1]))
        cut--;
      if (cut > start + 10) end = cut;
      if (/[，。！？、；：,.!?》」”]/.test(chars[end])) end++;
    }
    result.push({
      line: chars.slice(start, end).join("").trim(),
      end: end / chars.length,
    });
    start = end;
  }
  return result;
}

export type Cue = {
  scene: Scene;
  start: number;
  frames: number;
  lines: ReturnType<typeof captions>;
};
export type Cut = {
  cues: Cue[];
  frames: number;
  audio?: Int16Array<ArrayBuffer>;
};
export function schedule(
  scenes: Scene[],
  rate: number,
  parts?: Float32Array[],
): Cut {
  let total = 0;
  const cues = scenes.map((scene, i) => {
    const start = total;
    const spoken = parts
      ? parts[i].length / perFrame
      : (Array.from(scene.text).length * fps) / (4.4 * rate);
    const frames = Math.max(fps, Math.ceil(spoken) + 4);
    total += frames;
    return { scene, start, frames, lines: captions(scene.text) };
  });
  if (parts && total > 14400)
    throw Error("成片超过 20 分钟，请缩短台词或提高语速。");
  if (!parts) return { cues, frames: total };
  const audio = new Int16Array(total * perFrame);
  for (const [i, part] of parts.entries()) {
    const offset = (cues[i].start + 1) * perFrame;
    for (let j = 0; j < part.length; j++)
      audio[offset + j] = Math.round(
        Math.max(-1, Math.min(1, part[j])) * 32767,
      );
  }
  return { cues, frames: total, audio };
}
