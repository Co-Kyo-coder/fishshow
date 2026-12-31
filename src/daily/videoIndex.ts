import {
  listReadings,
  listTranscriptIds,
  readingError,
  type SavedReading,
} from "../reading";
import { videoTarget, type Video } from "./domain";
import {
  removeVideoEntries,
  runVideoBatch,
  type BatchAction,
  syncVideoMaterials,
} from "./engine";
import { canLinkNote, noteTarget, preferNote } from "./notes";

export type VideoRow = {
  video: Video;
  note?: SavedReading;
  persisted: boolean;
  collected?: boolean;
};

export function collectionStatus({ video, collected }: VideoRow) {
  if (collected !== undefined) return collected;
  if (video.collected !== undefined) return video.collected;
  if (video.short) return true;
  return video.hasData ? undefined : false;
}

export function partLabel(video: Video) {
  try {
    const target = videoTarget(video);
    return target.bvid + " · P" + (target.id.split("?p=")[1] || "1");
  } catch (error) {
    return readingError(error);
  }
}

// Index headers only. Opening the list must never write to either store or
// fetch the many potentially large transcripts, screenshots and comments.
export function videoRows(
  videos: Video[],
  shelf: SavedReading[],
  transcriptIds?: ReadonlySet<IDBValidKey>,
): VideoRow[] {
  const rows = new Map<string, VideoRow>();
  for (const video of videos) {
    const old = rows.get(video.id);
    if (!old || (video.revision ?? 0) > (old.video.revision ?? 0))
      rows.set(video.id, { video, persisted: true });
  }

  const remaining = new Map(shelf.map((note) => [note.id, note]));
  const bind = (row: VideoRow, id: string) => {
    const note = remaining.get(id);
    if (!note || !canLinkNote(row.video, note)) return;
    row.note = note;
    remaining.delete(id);
  };
  // An explicit local association wins even when the note cites a BV link.
  for (const row of rows.values()) {
    if (row.video.noteId) bind(row, row.video.noteId);
  }
  for (const row of rows.values()) {
    if (!row.video.noteId && row.video.id.startsWith("note:"))
      bind(row, row.video.id.slice(5));
  }

  // Pick one stable primary note per BV and part. An edit (which changes
  // updated and list order) must never switch a video to another transcript.
  const targets = new Map<string, ReturnType<typeof noteTarget>>();
  const primary = new Map<string, SavedReading>();
  for (const note of remaining.values()) {
    const target = noteTarget(note);
    if (!target) continue;
    targets.set(note.id, target);
    const previous = primary.get(target.id);
    if (!previous || preferNote(note, previous, target.url))
      primary.set(target.id, note);
  }
  for (const note of remaining.values()) {
    const target = targets.get(note.id);
    const main = target && primary.get(target.id) === note ? target : undefined;
    const existing = main && rows.get(main.id);
    if (existing && !existing.note) {
      existing.note = note;
      continue;
    }
    // A second note about the same part needs its own material key. Its BV
    // URL still supports normal collection and the original link is retained.
    let id = main && !existing ? main.id : "note:" + note.id;
    while (rows.has(id)) id = "note:" + id;
    const video: Video = {
      id,
      bvid: target?.bvid ?? "",
      url: target?.url ?? "",
      reference: note.item.sourceUrl,
      noteId: note.id,
      title: note.item.title,
      seen: note.created ?? note.updated,
      keywords: [],
      author: "",
      views: 0,
      publishedAt: 0,
      duration: "",
      cover: "",
    };
    rows.set(id, { video, note, persisted: false });
  }
  for (const row of rows.values()) {
    if (!row.note) continue;
    if (transcriptIds?.has(row.note.id)) row.collected = true;
    if (!row.video.tags?.length && row.note.tags?.length)
      row.video = { ...row.video, tags: row.note.tags };
  }
  return [...rows.values()];
}

function sameRow(
  { video, note, persisted }: VideoRow,
  row?: VideoRow,
): row is VideoRow {
  return (
    !!row &&
    row.persisted === persisted &&
    row.video.url === video.url &&
    row.video.bvid === video.bvid &&
    row.video.title === video.title &&
    row.video.noteId === video.noteId &&
    row.video.revision === video.revision &&
    row.video.seen === video.seen &&
    row.video.saved === video.saved &&
    JSON.stringify(row.video.tags) === JSON.stringify(video.tags) &&
    JSON.stringify(row.video.customTags) === JSON.stringify(video.customTags) &&
    row.note?.id === note?.id &&
    row.note?.revision === note?.revision &&
    row.note?.updated === note?.updated &&
    row.note?.item.sourceUrl === note?.item.sourceUrl &&
    row.note?.item.title === note?.item.title
  );
}

// Only one paid summary or collection per selected BV part. Local materials
// have their own keys and never need a Bilibili link for summarization.
export function batchTargets(
  rows: readonly VideoRow[],
  kind: BatchAction["kind"],
) {
  const parts = new Set<string>();
  return rows.filter((row) => {
    const collected = collectionStatus(row);
    if (kind === "collect") {
      if (!row.video.url || collected) return false;
    } else {
      if (row.video.short) return false;
      if (!row.video.url) return collected !== false;
    }
    try {
      const { id } = videoTarget(row.video);
      if (parts.has(id)) return false;
      parts.add(id);
      return true;
    } catch {
      return false;
    }
  });
}

// Check the exact rows the user confirmed under the same lock as collection.
// A note may be edited or removed separately while the queue is running.
export async function resolveBatch(rows: VideoRow[], videos: Video[]) {
  const notes = await listReadings();
  const transcripts = notes.length
    ? new Set(await listTranscriptIds())
    : undefined;
  const latest = new Map(
    videoRows(videos, notes, transcripts).map((row) => [row.video.id, row]),
  );
  return rows.flatMap((row) => {
    const fresh = latest.get(row.video.id);
    return sameRow(row, fresh) ? [fresh] : [];
  });
}

export function processSelected(selected: VideoRow[], action: BatchAction) {
  const targets = batchTargets(selected, action.kind);
  if (!targets.length) return Promise.resolve(false);
  return runVideoBatch(action, selected.length, targets, resolveBatch);
}

// A bare BV can change which note it represents after a restore or edit.
// Reject the entire selection if even one of the confirmed rows has changed.
export function deletionKeys(
  selected: readonly VideoRow[],
  videos: Video[],
  notes: SavedReading[],
) {
  const current = new Map(
    videoRows(videos, notes).map((row) => [row.video.id, row]),
  );
  const videoIds = new Set<string>();
  const noteIds = new Set<string>();
  for (const selectedRow of selected) {
    const { video, note } = selectedRow;
    const row = current.get(video.id);
    if (!sameRow(selectedRow, row))
      throw Error("所选视频或笔记已变更，本次未删除任何记录。请重新选择。");
    videoIds.add(video.id);
    if (note) noteIds.add(note.id);
  }
  return { videoIds, noteIds };
}

export async function removeVideos(rows: readonly VideoRow[]) {
  if (!rows.length) return false;
  return removeVideoEntries((videos, notes) =>
    deletionKeys(rows, videos, notes),
  );
}

// Recheck associations under the daily writer lock. A concurrent deletion or
// relink must not recreate the entry or copy subtitles into another video.
export function ensureVideo(row: VideoRow): Promise<Video> {
  return syncVideoMaterials(row.video.id, async (videos) => {
    const latest = videoRows(videos, await listReadings()).find(
      (candidate) => candidate.video.id === row.video.id,
    );
    if (
      !latest ||
      (row.persisted && !latest.persisted) ||
      latest.note?.id !== row.note?.id
    )
      throw Error("视频或笔记已变更，请重新打开后再试。");
    return latest;
  });
}
