import { openVideoDatabase as openShelf } from "./videoDatabase";
import { normalizeTags } from "./daily/tags";

export type ReadingTool = { name: string; description: string; url: string };

export type ReadingItem = {
  id: string;
  title: string;
  sourceUrl: string;
  summary: string;
  // Legacy excerpts stay searchable, editable and round-trip through backups.
  points: string[];
  tools: ReadingTool[];
};

export type SavedReading = {
  id: string;
  item: ReadingItem;
  // Subtitle imports can exist without a separate video header.
  tags?: string[];
  origin: "local" | "bili" | "fishing";
  created?: number;
  updated: number;
  revision: number;
  edited: boolean;
};

export const transcriptLimit = 2 * 1024 * 1024;

export function readingError(error: unknown): string {
  if (error instanceof DOMException && error.name === "QuotaExceededError")
    return "本机存储空间不足。腾出空间后可再次保存。";
  return error instanceof Error ? error.message : String(error);
}

export function displayedSource(origin: SavedReading["origin"]) {
  return { local: "本地字幕", bili: "B 站视频", fishing: "导入摘要" }[origin];
}

export function searchShelf(rows: SavedReading[], term: string) {
  const terms = term.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return rows
    .filter(({ item, origin }) => {
      const content = [
        item.title,
        item.summary,
        ...item.points,
        displayedSource(origin),
        ...item.tools.map((tool) => tool.name + " " + tool.description),
      ]
        .join("\n")
        .toLowerCase();
      return terms.every((part) => content.includes(part));
    })
    .sort((a, b) => b.updated - a.updated);
}

export function webUrl(value: string): string {
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed) || /[\s\u0000-\u001f]/u.test(trimmed))
    return "";
  try {
    const url = new URL(trimmed);
    return url.username || url.password ? "" : url.href;
  } catch {
    return "";
  }
}

export function decodeTranscript(bytes: ArrayBuffer): string {
  const [first, second] = new Uint8Array(
    bytes,
    0,
    Math.min(bytes.byteLength, 2),
  );
  if (first === 0xff && second === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes);
  if (first === 0xfe && second === 0xff)
    return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
}

type Excerpt = { text: string; time: string };
const cueLine =
  /^\s*((?:\d{1,}:)?\d{2}:\d{2})(?:[.,]\d{1,3})?\s*-->\s*(?:\d{1,}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?.*$/;

export function biliTimeLink(source: string, stamp: string): string {
  const safe = webUrl(source);
  if (!safe || !/^(?:\d+:)?\d{2}:[0-5]\d$/.test(stamp)) return "";
  const url = new URL(safe);
  if (
    !["www.bilibili.com", "bilibili.com", "m.bilibili.com"].includes(
      url.hostname,
    ) ||
    !/^\/video\/(?:BV[0-9a-zA-Z]{10}|av\d+)\/?$/.test(url.pathname)
  )
    return "";
  const seconds = stamp
    .split(":")
    .reduce((n, part) => n * 60 + Number(part), 0);
  url.searchParams.set("t", String(seconds));
  return url.href;
}

function stripCaptionTags(text: string) {
  return text
    .replace(
      /<\/?(?:b|i|u|ruby|rt|c(?:\.[^>\s]+)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?)>/gi,
      "",
    )
    .replace(/<(?:\d+:)?\d{2}:\d{2}\.\d{3}>/g, "")
    .replace(
      /&(?:amp|lt|gt|nbsp);/g,
      (entity) =>
        ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " " })[entity]!,
    );
}

function splitLongExcerpt(text: string): string[] {
  if (text.length <= 280) return [text];
  const sentences = text.split(/(?<=[。！？!?；;])|(?<=\.)(?=\s)/u);
  return sentences
    .flatMap((sentence) =>
      sentence.length > 280
        ? Array.from(sentence.matchAll(/[\s\S]{1,280}/gu), (part) => part[0])
        : [sentence],
    )
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Preserve cue positions, and join short fragments from neighbouring caption lines. */
export function transcriptExcerpts(input: string): Excerpt[] {
  const text = input
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  const excerpts: Excerpt[] = [];
  const timed =
    /^WEBVTT(?:\s|$)/i.test(text) ||
    text.split("\n").some((line) => cueLine.test(line));
  const seconds = (stamp: string) =>
    stamp.split(":").reduce((value, part) => value * 60 + Number(part), 0);
  if (timed) {
    let cue: Excerpt | undefined;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const match = line.match(cueLine);
      if (match) {
        cue = { time: match[1].replace(/^00:(?=\d{2}:)/, ""), text: "" };
        excerpts.push(cue);
      } else if (!line) {
        cue = undefined;
      } else if (cue && !/^\d+$/.test(line)) {
        cue.text += (cue.text ? " " : "") + stripCaptionTags(line);
      }
    }
  } else {
    for (const line of text.split("\n")) {
      const clean = line.trim().replace(/^(?:#{1,6}\s+|[-*]\s+)/u, "");
      if (clean) excerpts.push({ text: clean, time: "" });
    }
  }
  const chunks: Excerpt[] = [];
  for (const excerpt of excerpts.filter((part) => part.text)) {
    const previous = chunks.at(-1);
    if (
      timed &&
      previous &&
      seconds(excerpt.time) - seconds(previous.time) >= 0 &&
      seconds(excerpt.time) - seconds(previous.time) <= 8 &&
      !/^(大家好|欢迎|谢谢|感谢观看)/u.test(previous.text) &&
      previous.text.length < 20 &&
      !/[。！？.!?]$/u.test(previous.text) &&
      previous.text.length + excerpt.text.length <= 180
    ) {
      previous.text += " " + excerpt.text;
    } else {
      chunks.push(
        ...splitLongExcerpt(excerpt.text).map((part) => ({
          text: part,
          time: excerpt.time,
        })),
      );
    }
  }
  return chunks;
}

function transcriptSummary(excerpts: Excerpt[]) {
  const seen = new Set<string>();
  const ranked = excerpts.flatMap((part, index) => {
    if (seen.has(part.text)) return [];
    seen.add(part.text);
    const informative =
      /(通过|可以|适用|解决|避免|优化|用于|需要|必须|因为|因此|改进|配置|步骤|选择|安装|匹配|限制|实现|use|avoid|require|because|improve)/iu.test(
        part.text,
      );
    const filler =
      /^(大家好|欢迎|谢谢|感谢观看|请[点赞关]|记得三连|thanks for watching|welcome back)/iu.test(
        part.text,
      );
    const score =
      Math.min(2, part.text.length / 24) +
      (informative ? 3 : 0) -
      (filler ? 5 : 0);
    return [{ ...part, index, score }];
  });
  const useful = ranked.filter((part) => part.score > 0);
  return (useful.length ? useful : ranked)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index)
    .map((part) => part.text)
    .join("\n");
}

function referenceTools(input: string, sourceUrl: string): ReadingTool[] {
  const tools = new Map<string, ReadingTool>();
  const references =
    /\[([^\]\n]{1,120})\]\(\s*(https?:\/\/[^\s)]+)\s*\)|https?:\/\/[^\s<>"'\]\[()，。；、！？：]+/giu;
  for (const match of input.matchAll(references)) {
    const url = webUrl((match[2] || match[0]).replace(/[.,;!?]+$/u, ""));
    if (!url || url === sourceUrl || tools.has(url)) continue;
    const address = new URL(url);
    const repository =
      address.hostname === "github.com" ? address.pathname.split("/")[2] : "";
    tools.set(url, {
      name: match[1]?.trim() || repository || address.hostname,
      description: "",
      url,
    });
    if (tools.size >= 24) break;
  }
  return [...tools.values()];
}

// Handwritten notes and subtitle imports for the same video share one identity.
export async function readingId(identity: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(identity),
  );
  return (
    "local-" +
    Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export async function fromTranscript(
  title: string,
  source: string,
  input: string,
): Promise<ReadingItem> {
  const transcript = input.trim().replace(/\r\n?/g, "\n");
  if (!title.trim()) throw new Error("请填写视频标题。");
  if (transcript.length > transcriptLimit)
    throw new Error("字幕超过 200 万字，请分段导入。");
  const sourceUrl = webUrl(source);
  if (source.trim() && !sourceUrl)
    throw new Error("请填写完整的 HTTP 或 HTTPS 视频链接。");
  const summary = transcriptSummary(transcriptExcerpts(transcript));
  if (!summary) throw new Error("没有读到字幕正文，请检查文件或粘贴逐字稿。");
  return {
    id: await readingId(sourceUrl || transcript),
    title: title.trim(),
    sourceUrl,
    summary,
    points: [],
    tools: referenceTools(transcript, sourceUrl),
  };
}

async function readShelf<T>(
  storeName: string,
  query: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await openShelf();
  try {
    return await new Promise<T>((resolve, reject) => {
      const store = db.transaction(storeName).objectStore(storeName);
      const request = query(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export const listReadings = () =>
  readShelf<SavedReading[]>("readings", (store) => store.getAll());
// Imported notes may have original subtitles without a video material record.
export const listTranscriptIds = () =>
  readShelf("transcripts", (store) => store.getAllKeys());
export const readTranscript = (id: string) =>
  readShelf<string | undefined>("transcripts", (store) => store.get(id));

export async function saveReading(
  item: ReadingItem,
  origin: SavedReading["origin"],
  options: {
    transcript?: string;
    tags?: string[];
    expectedRevision?: number;
    keepExisting?: boolean;
    createOnly?: boolean;
  } = {},
): Promise<SavedReading> {
  const tags = normalizeTags(options.tags)
    .filter((tag) => Array.from(tag).length <= 80)
    .slice(0, 30);
  const db = await openShelf();
  try {
    return await new Promise<SavedReading>((resolve, reject) => {
      const tx = db.transaction(["readings", "transcripts"], "readwrite");
      const store = tx.objectStore("readings");
      const get = store.get(item.id);
      let result: SavedReading;
      let conflict: Error | undefined;
      get.onsuccess = () => {
        const previous: SavedReading | undefined = get.result;
        if (previous && options.createOnly) {
          conflict = new Error("这个视频已有笔记。请重新打开后编辑。");
          tx.abort();
          return;
        }
        if (
          options.expectedRevision !== undefined &&
          previous?.revision !== options.expectedRevision
        ) {
          conflict = new Error("这份笔记已在其他窗口更新。请重新载入后编辑。");
          tx.abort();
          return;
        }
        // Re-reading the same source must preserve the user's edits and original evidence.
        if (
          previous &&
          (previous.edited || options.keepExisting) &&
          options.expectedRevision === undefined
        ) {
          result = previous;
          if (previous.item.sourceUrl !== item.sourceUrl) return;
          const changed =
            tags.length > 0 &&
            JSON.stringify(tags) !== JSON.stringify(previous.tags);
          const update = () => {
            result = {
              ...previous,
              ...(changed ? { tags } : {}),
              created: previous.created ?? previous.updated,
              updated: Date.now(),
              revision: previous.revision + 1,
            };
            store.put(result);
          };
          // A handwritten note may predate the first subtitle import.
          if (options.transcript) {
            const transcripts = tx.objectStore("transcripts");
            const existing = transcripts.getKey(item.id);
            existing.onsuccess = () => {
              if (existing.result === undefined)
                transcripts.add(options.transcript, item.id);
              if (changed || existing.result === undefined) update();
            };
          } else if (changed) update();
          return;
        }
        const now = Date.now();
        const sourceTags = tags.length
          ? tags
          : previous?.item.sourceUrl === item.sourceUrl
            ? previous.tags
            : undefined;
        result = {
          id: item.id,
          item,
          ...(sourceTags?.length ? { tags: sourceTags } : {}),
          origin,
          created: previous?.created ?? previous?.updated ?? now,
          updated: now,
          revision: (previous?.revision ?? 0) + 1,
          edited:
            options.expectedRevision !== undefined || !!options.createOnly,
        };
        store.put(result);
        if (options.transcript !== undefined)
          tx.objectStore("transcripts").put(options.transcript, item.id);
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () =>
        reject(conflict || tx.error || new Error("笔记未能保存。"));
    });
  } finally {
    db.close();
  }
}

export async function removeReading(record: SavedReading): Promise<void> {
  const db = await openShelf();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["readings", "transcripts"], "readwrite");
      const rows = tx.objectStore("readings");
      const get = rows.get(record.id);
      let conflict = false;
      get.onsuccess = () => {
        if (!get.result) return;
        if (get.result.revision !== record.revision) {
          conflict = true;
          tx.abort();
          return;
        }
        rows.delete(record.id);
        tx.objectStore("transcripts").delete(record.id);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(
          conflict
            ? new Error("笔记已在其他窗口更新，请重新打开后再移除。")
            : tx.error,
        );
    });
  } finally {
    db.close();
  }
}

type BackupEntry = { record: SavedReading; transcript?: string };
export type ShelfBackup = {
  format: "fishshow.video-library";
  version: 1;
  entries: BackupEntry[];
};
export const backupLimit = 64 * 1024 * 1024;

export async function exportShelf(): Promise<ShelfBackup> {
  const db = await openShelf();
  try {
    const entries = await new Promise<BackupEntry[]>((resolve, reject) => {
      const tx = db.transaction(["readings", "transcripts"], "readonly");
      const records = tx.objectStore("readings").getAll();
      const result: BackupEntry[] = [];
      records.onsuccess = () => {
        for (const record of records.result as SavedReading[]) {
          const get = tx.objectStore("transcripts").get(record.id);
          get.onsuccess = () => result.push({ record, transcript: get.result });
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
    return { format: "fishshow.video-library", version: 1, entries };
  } finally {
    db.close();
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("备份中含有无效的笔记记录。");
  return value as Record<string, unknown>;
}

function backupText(value: unknown, max: number, required = false) {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim())
  ) {
    throw new Error("备份中的文字字段不完整或过长。");
  }
  return value;
}

function backupUrl(value: unknown) {
  const url = backupText(value, 8192);
  if (url && !webUrl(url)) throw new Error("备份中的来源或工具网址无效。");
  return url;
}

export function parseBackup(text: string): ShelfBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("无法解析 JSON 备份文件。");
  }
  const data = object(parsed);
  if (
    data.format !== "fishshow.video-library" ||
    data.version !== 1 ||
    !Array.isArray(data.entries)
  ) {
    throw new Error("请选择 FishShow 视频知识库导出的 JSON 备份。");
  }
  const entries: BackupEntry[] = data.entries.map((value: unknown) => {
    const entry = object(value),
      header = object(entry.record),
      row = object(header.item);
    const id = backupText(header.id, 512, true),
      origin = header.origin;
    if (
      id !== row.id ||
      !["local", "fishing", "bili"].includes(String(origin)) ||
      (header.created !== undefined &&
        (!Number.isSafeInteger(header.created) ||
          Number(header.created) < 0 ||
          Number(header.created) > 8.64e15)) ||
      !Number.isSafeInteger(header.updated) ||
      Number(header.updated) < 0 ||
      Number(header.updated) > 8.64e15 ||
      !Number.isSafeInteger(header.revision) ||
      Number(header.revision) < 1 ||
      typeof header.edited !== "boolean" ||
      !Array.isArray(row.points) ||
      !Array.isArray(row.tools)
    )
      throw new Error("备份中的笔记结构无效。");
    const item: ReadingItem = {
      id,
      title: backupText(row.title, 4096, true),
      sourceUrl: backupUrl(row.sourceUrl),
      summary: backupText(row.summary, transcriptLimit),
      points: row.points.map((p) => backupText(p, transcriptLimit, true)),
      tools: row.tools.map((value: unknown) => {
        const tool = object(value);
        return {
          name: backupText(tool.name, 4096, true),
          description: backupText(tool.description, transcriptLimit),
          url: backupUrl(tool.url),
        };
      }),
    };
    const record: SavedReading = {
      id,
      item,
      origin: origin as SavedReading["origin"],
      ...(header.created !== undefined
        ? { created: Number(header.created) }
        : {}),
      updated: Number(header.updated),
      revision: Number(header.revision),
      edited: header.edited,
    };
    if (header.tags !== undefined) {
      if (
        !Array.isArray(header.tags) ||
        header.tags.length > 30 ||
        header.tags.some(
          (tag) =>
            typeof tag !== "string" ||
            tag.length > 160 ||
            !tag.trim() ||
            Array.from(tag).length > 80,
        )
      )
        throw new Error("备份中的视频标签无效。");
      record.tags = normalizeTags(header.tags);
    }
    const transcript =
      entry.transcript === undefined
        ? undefined
        : backupText(entry.transcript, transcriptLimit);
    return { record, transcript };
  });
  return { format: "fishshow.video-library", version: 1, entries };
}

export async function restoreShelf(backup: ShelfBackup): Promise<number> {
  const db = await openShelf();
  try {
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(["readings", "transcripts"], "readwrite");
      const rows = tx.objectStore("readings");
      let added = 0;
      const knownKeys = rows.getAllKeys();
      knownKeys.onsuccess = () => {
        const known = new Set(knownKeys.result);
        for (const { record, transcript } of backup.entries) {
          if (known.has(record.id)) continue;
          rows.add(record);
          if (transcript !== undefined)
            tx.objectStore("transcripts").put(transcript, record.id);
          known.add(record.id);
          added++;
        }
      };
      tx.oncomplete = () => resolve(added);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
