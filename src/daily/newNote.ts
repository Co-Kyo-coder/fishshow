import {
  listReadings,
  readingId,
  saveReading,
  webUrl,
  type ReadingItem,
} from "../reading";
import type { Video } from "./domain";
import { linkLocalNote } from "./engine";
import { findVideoNote, linkedNoteId } from "./notes";

export async function saveManualNote(video: Video, draft: ReadingItem) {
  const sourceUrl = webUrl(video.url || video.reference || "");
  // Retain explicit bindings. For Bilibili use the same full part URL as an
  // eventual subtitle import. Local videos can share a title or have no URL.
  const linkedId = linkedNoteId(video);
  const id =
    linkedId || (sourceUrl ? await readingId(sourceUrl) : "manual:" + video.id);
  const rows = await listReadings();
  if (findVideoNote(video, rows) || rows.some((row) => row.id === id))
    throw new Error("这个视频已有笔记。请重新打开后编辑。");
  if (!video.url && !linkedId) await linkLocalNote(video, id);
  return saveReading(
    { ...draft, id, sourceUrl },
    video.url ? "bili" : "local",
    { createOnly: true },
  );
}
