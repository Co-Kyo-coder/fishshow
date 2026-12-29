import { listReadings, readingId, readTranscript } from "../reading";
import { videoTarget } from "./domain";
import { readLibrary, readMaterials } from "./storage";
import { videoRows } from "./videoIndex";

type Match = { videoId: string; title: string; part: string };

// Explicit, local-only check. Read one video at a time and retain only a
// fingerprint and navigation metadata. Ignore historical subtitle versions.
export async function duplicateSubtitles(signal: AbortSignal) {
  const [library, shelf] = await Promise.all([readLibrary(), listReadings()]);
  const checked = new Set<string>();
  const groups = new Map<string, Map<string, Match>>();
  for (const { video, note, persisted } of videoRows(library.videos, shelf)) {
    if (signal.aborted) break;
    if (!video.bvid || !video.url || (!note && !video.hasData)) continue;
    const part = videoTarget(video).id;
    const materials = persisted ? await readMaterials(video.id) : undefined;
    const text =
      materials?.transcript.trim() ||
      (note && (await readTranscript(note.id))?.trim());
    if (!text) continue;
    checked.add(part);
    const key = await readingId(text.replace(/\r\n?/g, "\n"));
    const matches = groups.get(key) ?? new Map<string, Match>();
    if (!matches.has(part))
      matches.set(part, {
        videoId: video.id,
        title: note?.item.title || video.title,
        part,
      });
    groups.set(key, matches);
  }
  return {
    checked: checked.size,
    groups: [...groups.values()]
      .filter((g) => g.size > 1)
      .map((g) => [...g.values()]),
  };
}
