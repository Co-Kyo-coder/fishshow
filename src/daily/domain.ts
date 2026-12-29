export interface Preferences {
  keywords: string[];
  hours: number;
  limit: number;
  minViews: number;
  daily: boolean;
  hour: number;
  autoCount: number;
  // Consent is specific to the saved model service, including its credential revision.
  aiRevision?: number;
}

export type Hit = {
  bvid: string;
  title: string;
  author: string;
  views: number;
  publishedAt: number;
  duration: string;
  cover: string;
};
export type Video = Hit & {
  id: string;
  url: string;
  reference?: string;
  // Local imports have no BV/part URL to match against the note library.
  noteId?: string;
  keywords: string[];
  seen: number;
  short?: string;
  saved?: boolean;
  revision?: number;
  hasData?: boolean;
};
export type Digest = {
  short: string;
  long: string;
  prompts: string[];
  links: string[];
  model: string;
};
export type Frame = { seconds: number; src: string };
export type TranscriptVersion = {
  transcript: string;
  source: "" | "字幕" | "本地转录" | "内嵌字幕" | "手动导入";
};
export type Materials = TranscriptVersion & {
  description: string;
  manualDescription?: string;
  comments: {
    text: string;
    likes: number;
    manual?: boolean;
    pinned?: boolean;
  }[];
  // User-selected text survives a later automatic subtitle refresh.
  transcriptPinned?: boolean;
  transcriptHistory?: TranscriptVersion[];
  frames: Frame[];
  warnings: string[];
  digest?: Digest;
  generatedAt?: number;
};
export type Library = {
  prefs: Preferences;
  videos: Video[];
  latest: string[];
  refreshed: number;
  scheduled: string;
  failures: string[];
};
export const blank: Library = {
  prefs: {
    keywords: [],
    hours: 24,
    limit: 5,
    minViews: 0,
    daily: false,
    hour: 9,
    autoCount: 0,
  },
  videos: [],
  latest: [],
  refreshed: 0,
  scheduled: "",
  failures: [],
};
export const emptyMaterials = (): Materials => ({
  description: "",
  comments: [],
  transcript: "",
  source: "",
  frames: [],
  warnings: [],
});
export function parseKeywords(input: string) {
  const unique = new Map<string, string>();
  for (const word of input.split(/[,，、;；\r\n]+/)) {
    const term = word.trim().replace(/\s+/g, " ");
    if (!term) continue;
    if (Array.from(term).length > 80) throw Error("每个关键词最多 80 个字。");
    if (!unique.has(term.toLowerCase())) unique.set(term.toLowerCase(), term);
  }
  if (unique.size > 8) throw Error("最多订阅 8 个关键词。");
  if (!unique.size) throw Error("请至少填写一个关键词。");
  return [...unique.values()];
}
export function localDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}
export function isDue(db: Library, date: Date) {
  return (
    db.prefs.daily &&
    db.prefs.keywords.length > 0 &&
    date.getHours() >= db.prefs.hour &&
    db.scheduled !== localDay(date)
  );
}
export function locator(input: string) {
  const value = input.trim();
  const bv = /^BV[a-zA-Z0-9]{10}$/;
  if (bv.test(value))
    return {
      id: value,
      bvid: value,
      url: "https://www.bilibili.com/video/" + value,
    };
  const error = Error("请填写 BV 号或完整的 B 站视频链接，可带分 P 参数。");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw error;
  }
  const bvid = url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10})\/?$/)?.[1];
  const parts = url.searchParams.getAll("p");
  const part = parts.length ? Number(parts[0]) : 1;
  if (
    !bvid ||
    !["http:", "https:"].includes(url.protocol) ||
    !["www.bilibili.com", "bilibili.com", "m.bilibili.com"].includes(
      url.hostname,
    ) ||
    url.username ||
    url.password ||
    url.port ||
    parts.length > 1 ||
    (parts.length === 1 && !/^\d+$/.test(parts[0])) ||
    !Number.isInteger(part) ||
    part < 1 ||
    part > 4294967295
  )
    throw error;
  const id = bvid + (part === 1 ? "" : "?p=" + part);
  return { id, bvid, url: "https://www.bilibili.com/video/" + id };
}

// A secondary note can have its own storage key (note:...). Canonical
// library records must match the full BV and part in their link.
export function videoTarget(video: Pick<Video, "id" | "url" | "bvid">) {
  const target = locator(video.url);
  if (
    (video.bvid && video.bvid !== target.bvid) ||
    (video.id.startsWith("BV") && video.id !== target.id)
  )
    throw Error("本机视频编号或分 P 与链接不一致，请核对原视频。");
  return target;
}

export function ranking(
  db: Library,
  groups: { keyword: string; hits: Hit[] }[],
  now: number,
) {
  const previous = new Map(db.videos.map((v) => [v.id, v]));
  const found = new Map<string, Video>();
  const { hours, minViews, limit } = db.prefs;
  for (const { keyword, hits } of groups) {
    const sorted = hits
      .filter(
        (h) =>
          h.views >= minViews &&
          h.publishedAt <= now / 1000 &&
          h.publishedAt >= now / 1000 - hours * 3600,
      )
      .sort((a, b) => b.views - a.views);
    const used = new Set<string>();
    for (const hit of sorted) {
      if (used.size >= limit) break;
      if (used.has(hit.bvid)) continue;
      used.add(hit.bvid);
      const old = found.get(hit.bvid);
      if (old) {
        old.keywords.push(keyword);
        old.views = Math.max(hit.views, old.views);
      } else
        found.set(hit.bvid, {
          ...previous.get(hit.bvid),
          ...hit,
          ...locator(hit.bvid),
          keywords: [keyword],
          seen: now,
        });
    }
  }
  const top = [...found.values()].sort(
    (a, b) => b.views - a.views || b.publishedAt - a.publishedAt,
  );
  const history = db.videos.filter(
    (v) =>
      !found.has(v.id) &&
      (v.hasData || v.saved || now - v.seen < 14 * 86400000),
  );
  return {
    videos: [...top, ...history],
    latest: top.map((v) => v.id),
    refreshed: now,
  };
}
export function clockTime(seconds: number) {
  const s = Math.floor(seconds);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .slice(s >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export function readableCount(n: number) {
  return n < 10000 ? n.toLocaleString("zh-CN") : (n / 10000).toFixed(1) + " 万";
}
