import type { Frame } from "./domain";

export type ScreenAction =
  | { kind: "quick" }
  | { kind: "frame"; frame: Frame }
  | { kind: "paste"; file: File }
  | { kind: "time"; seconds: number[]; localPath?: string }
  | { kind: "correct"; id: string; text: string }
  | { kind: "remove"; id: string };

export type ScreenItem = {
  id: string;
  source: "quick" | "frame" | "paste" | "time";
  seconds?: number;
  src: string;
  text: string;
  qr: string[];
  corrected?: boolean;
  model?: string;
};

export type Recognition = {
  quick?: { key: string; count: number; warnings: string[] };
  items: ScreenItem[];
  warnings?: string[];
};
export type VisionMode = "local" | "manual" | "auto";
export type VisionSettings = {
  mode: VisionMode;
  endpoint: string;
  model: string;
  configured: boolean;
  revision: number;
};

function parseSeconds(input: string) {
  const value = input.trim();
  if (
    !/^(?:\d{1,6}|\d{1,4}:[0-5]\d|\d{1,3}:[0-5]\d:[0-5]\d)(?:\.\d{1,3})?$/.test(
      value,
    )
  )
    throw Error("请输入秒数、分:秒或时:分:秒，例如 03:25。");
  return value.split(":").reduce((n, p) => n * 60 + Number(p), 0);
}

export function manualSeconds(start: string, end: string) {
  const first = parseSeconds(start);
  if (!end.trim()) return [first];
  const last = parseSeconds(end);
  if (last < first) throw Error("结束时间不能早于开始时间。");
  const span = Math.round((last - first) * 1000);
  if (span > 30000) throw Error("一次最多识别 30 秒，请分段处理。");
  const seconds = [first];
  for (let i = 2000; i < span; i += 2000)
    seconds.push(Math.round(first * 1000 + i) / 1000);
  if (span) seconds.push(last);
  return seconds;
}

// Use the original cues. The reading UI groups short cues into paragraphs,
// which can move their apparent start well away from the displayed address.
const strongHint =
  /网址|地址栏|二维码|扫码|扫一扫|提取码|口令|屏幕上|看屏幕|画面中|链接在|这个地址|放在这里|github\.com|https?:\/\/|qr code|on screen/i;
const hint =
  /链接|网盘|官网|开源|项目地址|下载地址|仓库地址|提示词|这段代码|这条命令|github|gitlab|download link|website/i;
export function cueSeconds(transcript: string) {
  const hits: { second: number; score: number }[] = [];
  let current: number | undefined;
  for (const line of transcript.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) {
      current = undefined;
      continue;
    }
    const match = raw.match(
      /^\[?((?:\d{1,3}:)?\d{1,2}:[0-5]\d)(?:[.,]\d{1,3})?\]?(?:\s+|$)(.*)$/,
    );
    if (match) {
      current = parseSeconds(match[1]);
      if (match[2].startsWith("-->")) continue;
    }
    if (current === undefined) continue;
    const score = strongHint.test(raw) ? 2 : hint.test(raw) ? 1 : 0;
    if (score) hits.push({ second: current, score });
  }
  const centers: number[] = [];
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (centers.every((s) => Math.abs(s - hit.second) > 6))
      centers.push(hit.second);
    if (centers.length === 2) break;
  }
  return [
    ...new Set(
      centers.flatMap((s) =>
        [-5, -2, 0, 2, 5].map((offset) => Math.max(0, s + offset)),
      ),
    ),
  ].sort((a, b) => a - b);
}

// Keep candidates as displayed, including path case, query and fragments.
// Never turn untrusted OCR or a QR payload into an automatically opened link.
export function screenLinks(item: Pick<ScreenItem, "text" | "qr">): string[] {
  const found = new Set<string>();
  const pattern =
    /(?:https?:\/\/|www\.)[^\s<>"'，。；！？、）】》「」\u4e00-\u9fff]+|(?:[a-z0-9][a-z0-9-]{0,62}\.){1,16}(?:com|org|net|io|ai|cn|app|dev|me|co|cc|xyz|site|cloud|top|tech|link|run|vip|info|gg|tools|sh|so|ly|to|tv)\b(?:[/?#][^\s<>"'，。；！？、）】》「」\u4e00-\u9fff]*)?/gi;
  for (const line of [...item.qr, item.text]) {
    for (const match of line.matchAll(pattern)) {
      const value = match[0].replace(/[.,;!]+$/, "");
      if (
        value.length > 2048 ||
        value.includes("\\") ||
        /[a-z0-9_.@/-]$/i.test(line[match.index! - 1] ?? "")
      )
        continue;
      try {
        const parsed = new URL(
          /^https?:\/\//i.test(value) ? value : "https://" + value,
        );
        if (parsed.hostname && !parsed.username && !parsed.password)
          found.add(value);
      } catch {
        /* The original OCR is still available for manual correction. */
      }
    }
  }
  return [...found];
}

export function editRecognition(
  data: Recognition,
  action: Extract<ScreenAction, { kind: "correct" | "remove" }>,
): Recognition {
  const match = data.items.find((item) => item.id === action.id);
  if (!match) throw Error("此结果已变化，请重新打开。");
  if (action.kind === "remove")
    return { ...data, items: data.items.filter((item) => item !== match) };
  if (!action.text.trim() || action.text.length > 65536)
    throw Error("请填写识别文字，最多 65536 字。");
  return {
    ...data,
    items: data.items.map((item) =>
      item !== match ? item : { ...item, text: action.text, corrected: true },
    ),
  };
}

export function mergeRecognition(
  previous: ScreenItem[],
  added: ScreenItem[],
  replaceQuick: boolean,
) {
  const keep = previous.filter(
    (item) => !replaceQuick || item.source !== "quick" || item.corrected,
  );
  const fresh: ScreenItem[] = [];
  const key = (item: ScreenItem) => JSON.stringify([item.text, item.qr]);
  const known = new Set(keep.map(key));
  const corrected = new Set(
    keep.filter((item) => item.corrected).map((item) => item.src),
  );
  for (const item of added) {
    const signature = key(item);
    if (corrected.has(item.src) || known.has(signature)) continue;
    known.add(signature);
    fresh.push(item);
  }
  return [...fresh, ...keep];
}
