import { useEffect, useMemo, useState } from "react";
import { listTranscriptIds, readingError, type SavedReading } from "../reading";
import { hasVideoSources, type Video } from "../daily/domain";
import { readMaterials } from "../daily/storage";
import { collectionStatus, videoRows } from "../daily/videoIndex";

// Legacy material headers included empty links and failed attempts. Inspect
// them only on an explicit status filter and keep just the result in memory.
function materialKey(video: Video) {
  return JSON.stringify([video.id, video.seen, video.revision]);
}

export function useVideoRows(
  videos: Video[],
  shelf: SavedReading[],
  byStatus: boolean,
) {
  const [notes, setNotes] = useState<{
    shelf: SavedReading[];
    ids: Set<IDBValidKey>;
  }>();
  const [verified, setVerified] = useState(new Map<string, boolean>());
  const [indexError, setIndexError] = useState("");
  const needNotes = shelf.length > 0 && notes?.shelf !== shelf;
  const { list, pending } = useMemo(() => {
    const list = videoRows(videos, shelf, notes?.ids);
    const pending: Video[] = [];
    for (const row of list) {
      const v = row.video;
      if (collectionStatus(row) !== undefined) continue;
      row.collected = verified.get(materialKey(v));
      if (row.collected === undefined) pending.push(v);
    }
    return { list, pending };
  }, [videos, shelf, notes, verified]);
  const checking = byStatus && pending.length > 0;

  useEffect(() => {
    let active = true;
    setIndexError("");
    async function check() {
      if (needNotes) {
        const ids = new Set(await listTranscriptIds());
        if (active) setNotes({ shelf, ids });
        return;
      }
      if (!checking) return;
      const next = new Map(verified);
      for (const video of pending) {
        if (!active) return;
        const data = await readMaterials(video.id);
        next.set(materialKey(video), hasVideoSources(data));
      }
      if (active) setVerified(next);
    }
    check().catch((reason) => {
      if (active) setIndexError("无法核对采集状态。" + readingError(reason));
    });
    return () => {
      active = false;
    };
  }, [shelf, needNotes, checking, pending, verified]);

  return {
    list,
    checking: checking || (byStatus && needNotes && !notes),
    indexError,
  };
}
