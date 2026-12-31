import {
  fromTranscript,
  listReadings,
  saveReading,
  type SavedReading,
} from "../reading";
import { locator, type Video } from "./domain";
import { linkLocalNote, snapshot } from "./engine";
import { readMaterials } from "./storage";

export function linkedNoteId(video: Pick<Video, "id" | "noteId">) {
  return (
    video.noteId ||
    (video.id.startsWith("note:") ? video.id.slice(5) : undefined)
  );
}

export function noteTarget(note: SavedReading) {
  if (!note.item.sourceUrl) return;
  try {
    return locator(note.item.sourceUrl);
  } catch {
    // Local notes can also cite websites other than Bilibili.
    return;
  }
}

// Restoring a backup can reuse an old note key for a different part.
// A canonical video must never consume another part's transcript.
export function canLinkNote(video: Pick<Video, "id">, note: SavedReading) {
  return !video.id.startsWith("BV") || noteTarget(note)?.id === video.id;
}

export function preferNote(
  candidate: SavedReading,
  previous: SavedReading,
  canonicalUrl: string,
) {
  const rank = (note: SavedReading) =>
    (note.origin === "fishing" ? 2 : 0) +
    (note.item.sourceUrl === canonicalUrl ? 0 : 1);
  return rank(candidate) === rank(previous)
    ? candidate.id < previous.id
    : rank(candidate) < rank(previous);
}

// Keep P1 and later parts distinct even for mobile links and shared URLs.
export function findVideoNote(
  video: Pick<Video, "id" | "noteId">,
  rows: readonly SavedReading[],
) {
  const linkedId = linkedNoteId(video);
  if (linkedId) {
    const linked = rows.find((note) => note.id === linkedId);
    if (linked && linked.origin !== "fishing" && canLinkNote(video, linked))
      return linked;
  }
  if (!video.id.startsWith("BV")) return;
  let primary: SavedReading | undefined;
  for (const note of rows) {
    if (note.origin === "fishing") continue;
    const target = noteTarget(note);
    if (target?.id !== video.id) continue;
    if (!primary || preferNote(note, primary, target.url)) primary = note;
  }
  return primary;
}

// Only reuse locally stored text. Fetching a new subtitle is a separate action.
export async function openVideoNote(
  video: Pick<
    Video,
    "id" | "url" | "title" | "noteId" | "reference" | "revision" | "tags"
  >,
  canSave?: () => Promise<boolean>,
): Promise<SavedReading | undefined> {
  const rows = await listReadings();
  const existing = findVideoNote(video, rows);
  if (existing) return existing;
  const { transcript } = await readMaterials(video.id);
  if (!transcript.trim()) return undefined;
  const item = await fromTranscript(
    video.title,
    video.url || video.reference || "",
    transcript,
  );
  if (canSave && !(await canSave())) return;
  // Recreating a removed secondary note must not touch the primary note
  // even though both share the same canonical URL.
  const linkedId = linkedNoteId(video);
  if (linkedId && !rows.some((row) => row.id === linkedId)) item.id = linkedId;
  if (!video.url && !linkedId) {
    // Two different local files can have identical text. Keep the first
    // file's binding, just as a handwritten note keeps its own video id.
    if (
      snapshot().db.videos.some(
        (other) => other.id !== video.id && linkedNoteId(other) === item.id,
      )
    )
      item.id = "manual:" + video.id;
    await linkLocalNote(video, item.id);
  }
  const saved = await saveReading(item, video.url ? "bili" : "local", {
    transcript,
    ...(video.tags?.length && { tags: video.tags }),
    keepExisting: true,
  });
  window.dispatchEvent(new Event("fishshow-readings-changed"));
  return saved;
}
