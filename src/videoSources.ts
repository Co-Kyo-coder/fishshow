import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./api";
import { locator, type Library, type Video } from "./daily/domain";
import { noteTarget, openVideoNote, preferNote } from "./daily/notes";
import { fromTranscript, saveReading, type SavedReading } from "./reading";
import { readBiliText } from "./biliText";

export type Folder = { id: string; name: string };
export function folderLabels(folders: Folder[]) {
  const counts = new Map<string, number>();
  for (const { name } of folders) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(
    folders.map(({ name, id }) => [
      id,
      (counts.get(name) ?? 0) > 1 ? name + " #" + id : name,
    ]),
  );
}

export type FeedItem = {
  bvid: string;
  title: string;
  url: string;
  sources: string[];
  updatedAt: number;
  folderIds?: string[];
};
export type SourceVideo = FeedItem & {
  id: string;
  daily?: Video;
  note?: SavedReading;
};
export const mentionSource = "@ 我的消息";
export const favoriteSource = "收藏夹";
export const keywordSource = "关键词榜单";
export const bookmarkSource = "本地收藏";
export const isFavorite = (source: string) =>
  source === favoriteSource || source.startsWith("收藏夹 · ");

// The feed supplies a bare BV and a URL that may specify a particular part.
// Reject contradictory identifiers instead of falling back to the first part.
export function sourceTarget(row: Pick<FeedItem, "bvid" | "url" | "title">) {
  try {
    const target = locator(row.url);
    if (target.bvid !== row.bvid) return;
    const part = target.id.split("?p=")[1];
    const title = !row.title || row.title === target.id ? row.bvid : row.title;
    return {
      ...target,
      title:
        part && title.match(/\bP(\d+)\b/i)?.[1] !== part
          ? title + " · P" + part
          : title,
    };
  } catch {
    return;
  }
}

export function sourceVideos(
  db: Library,
  feed: FeedItem[],
  shelf: SavedReading[],
): SourceVideo[] {
  const found = new Map<string, SourceVideo>();
  const latest = new Set(db.latest);
  for (const row of feed) {
    const target = sourceTarget(row);
    if (!target) continue;
    const item = found.get(target.id);
    if (!item)
      found.set(target.id, { ...row, ...target, sources: [...row.sources] });
    else {
      item.sources = [...new Set([...item.sources, ...row.sources])];
      item.folderIds = [
        ...new Set([...(item.folderIds ?? []), ...(row.folderIds ?? [])]),
      ];
    }
  }
  for (const video of db.videos) {
    if (!video.bvid) continue;
    const target = sourceTarget(video);
    if (!target || video.id !== target.id) continue;
    const tags: string[] = [];
    if (latest.has(video.id)) tags.push(keywordSource);
    if (video.saved) tags.push(bookmarkSource);
    let item = found.get(video.id);
    if (!item && !tags.length) continue;
    if (!item) {
      item = {
        ...target,
        updatedAt: video.publishedAt,
        sources: [],
      };
      found.set(video.id, item);
    }
    item.daily = video;
    item.sources.push(...tags);
    if (item.title === item.bvid) item.title = target.title;
  }
  for (const note of shelf) {
    if (note.origin === "fishing") continue;
    const target = noteTarget(note);
    const item = target && found.get(target.id);
    if (!item) continue;
    const linked = item.daily?.noteId;
    if (
      !item.note ||
      note.id === linked ||
      (item.note.id !== linked && preferNote(note, item.note, item.url))
    )
      item.note = note;
  }
  return Array.from(found.values());
}

export async function readSourceVideo(
  row: SourceVideo,
  userId: string,
  stopped: () => boolean,
) {
  const check = async () => {
    if (stopped()) return false;
    if (desktop) {
      const status = await invoke<{ loggedIn: boolean; userId: string | null }>(
        "bili_account_status",
      );
      if (
        status.loggedIn !== Boolean(userId) ||
        (userId && status.userId !== userId)
      )
        throw Error("账号已切换，请重新选择视频。");
    }
    return !stopped();
  };
  if (!(await check())) return;
  const target = sourceTarget(row);
  if (
    !target ||
    target.id !== row.id ||
    (row.daily &&
      (row.daily.id !== row.id || sourceTarget(row.daily)?.id !== row.id))
  )
    throw Error("视频标识或分 P 与所选链接不一致，请重新选择。");
  const existing = await openVideoNote(row.daily ?? target, check);
  if (!(await check())) return;
  if (existing) return existing;
  if (!desktop) throw Error("请在 FishShow 桌面端读取 B 站字幕。");
  const result = await readBiliText(
    {
      url: target.url,
      rightsConfirmed: true,
      sessdata: null,
      expectedUserId: userId,
    },
    undefined,
    check,
  );
  const item = await fromTranscript(
    result.title,
    result.sourceUrl,
    result.transcript,
  );
  if (!(await check())) return;
  const saved = await saveReading(item, "bili", {
    transcript: result.transcript,
    tags: result.tags,
    keepExisting: true,
  });
  window.dispatchEvent(new Event("fishshow-readings-changed"));
  return saved;
}
