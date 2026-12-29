import { listReadings, readingError, type SavedReading } from "../reading";
import { videoTarget, type Video } from "./domain";
import { removeVideoEntries, syncVideoMaterials } from "./engine";
import { canLinkNote, noteTarget, preferNote } from "./notes";

export type VideoRow = {
  video: Video;
  note?: SavedReading;
  persisted: boolean;
};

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
export function videoRows(videos: Video[], shelf: SavedReading[]): VideoRow[] {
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
      seen: note.updated,
      keywords: [],
      author: "",
      views: 0,
      publishedAt: 0,
      duration: "",
      cover: "",
    };
    rows.set(id, { video, note, persisted: false });
  }
  return [...rows.values()];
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
  for (const { video, note, persisted } of selected) {
    const row = current.get(video.id);
    if (
      !row ||
      row.persisted !== persisted ||
      row.video.url !== video.url ||
      row.video.title !== video.title ||
      row.video.noteId !== video.noteId ||
      row.video.revision !== video.revision ||
      row.video.seen !== video.seen ||
      row.video.saved !== video.saved ||
      row.note?.id !== note?.id ||
      row.note?.revision !== note?.revision ||
      row.note?.updated !== note?.updated ||
      row.note?.item.sourceUrl !== note?.item.sourceUrl ||
      row.note?.item.title !== note?.item.title
    )
      throw Error("所选视频或笔记已变更，本次未删除任何记录。请重新选择。");
    videoIds.add(video.id);
    if (note) noteIds.add(note.id);
  }
  return { videoIds, noteIds };
}

export async function removeVideos(rows: readonly VideoRow[]) {
  if (!rows.length) return false;
  return removeVideoEntries((videos, notes) => deletionKeys(rows, videos, notes));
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
