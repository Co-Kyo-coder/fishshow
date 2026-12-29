import { openVideoDatabase } from "../videoDatabase";
import type { SavedReading } from "../reading";
import {
  blank,
  emptyMaterials,
  type Library,
  type Materials,
  type Video,
} from "./domain";

type LibraryIndex = Omit<Library, "videos"> & { videos: string[] };

function fromIndex(info: LibraryIndex | undefined, videos: Video[]): Library {
  if (!info && !videos.length) return blank;
  const byId = new Map(videos.map((v) => [v.id, v]));
  // Never turn a broken index into a shorter writable catalog.
  if (
    !info ||
    !Array.isArray(info.videos) ||
    info.videos.length !== byId.size ||
    new Set(info.videos).size !== byId.size ||
    info.videos.some((id) => !byId.has(id))
  )
    throw Error("视频目录与本机记录不一致，已停止加载以保留原数据。");
  return { ...info, videos: info.videos.map((id) => byId.get(id)!) };
}

// Read the ordering and the video headers from one snapshot. The material
// store can contain large screenshots and transcripts and is loaded on demand.
export async function readLibrary(): Promise<Library> {
  const db = await openVideoDatabase();
  try {
    return await new Promise<Library>((resolve, reject) => {
      const tx = db.transaction(["library", "videos"]);
      const index = tx.objectStore("library").get("index");
      const videos = tx.objectStore("videos").getAll();
      tx.onabort = () => reject(tx.error ?? Error("无法读取视频列表。"));
      tx.oncomplete = () => {
        try {
          resolve(fromIndex(index.result, videos.result));
        } catch (error) {
          reject(error);
        }
      };
    });
  } finally {
    db.close();
  }
}

export type ResolveDeletion = (
  videos: Video[],
  notes: SavedReading[],
) => { videoIds: Set<string>; noteIds: Set<string> };

// Note edits do not take the daily writer lock. Resolve associations and
// delete all five stores' entries in a single transaction or keep them all.
export async function deleteEntries(resolveKeys: ResolveDeletion): Promise<Library> {
  const db = await openVideoDatabase();
  try {
    return await new Promise<Library>((resolve, reject) => {
      const tx = db.transaction(
        ["library", "videos", "materials", "readings", "transcripts"],
        "readwrite",
      );
      const library = tx.objectStore("library");
      const videos = tx.objectStore("videos");
      const readings = tx.objectStore("readings");
      const index = library.get("index");
      const headers = videos.getAll();
      const notes = readings.getAll();
      let next: Library;
      let conflict: unknown;
      tx.oncomplete = () => resolve(next);
      tx.onabort = () =>
        reject(conflict ?? tx.error ?? Error("删除失败，未更改视频库。"));
      notes.onsuccess = () => {
        try {
          const current = fromIndex(index.result, headers.result);
          const { videoIds, noteIds } = resolveKeys(
            current.videos,
            notes.result,
          );
          next = {
            ...current,
            videos: current.videos.filter((v) => !videoIds.has(v.id)),
            latest: current.latest.filter((id) => !videoIds.has(id)),
          };
          for (const id of videoIds) {
            videos.delete(id);
            tx.objectStore("materials").delete(id);
          }
          for (const id of noteIds) {
            readings.delete(id);
            tx.objectStore("transcripts").delete(id);
          }
          library.put(
            { ...next, videos: next.videos.map((v) => v.id) },
            "index",
          );
        } catch (error) {
          conflict = error;
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

export async function readMaterials(id: string): Promise<Materials> {
  const db = await openVideoDatabase();
  try {
    return await new Promise<Materials>((resolve, reject) => {
      const tx = db.transaction("materials");
      const data = tx.objectStore("materials").get(id);
      tx.onabort = () => reject(tx.error ?? Error("无法读取视频素材。"));
      tx.oncomplete = () => resolve(data.result ?? emptyMaterials());
    });
  } finally {
    db.close();
  }
}

export async function persist(
  library: Library,
  id?: string,
  materials?: Materials,
) {
  const videos = new Map(library.videos.map((video) => [video.id, video]));
  const index: LibraryIndex = { ...library, videos: [...videos.keys()] };
  const db = await openVideoDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ["library", "videos", "materials"],
        "readwrite",
      );
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error("本地保存失败。"));
      const entries = tx.objectStore("videos");
      const data = tx.objectStore("materials");
      const previous = entries.getAllKeys();
      previous.onsuccess = () => {
        // Both explicit removals and expired ranking entries drop their
        // materials in the same transaction. Notes remain independent.
        for (const key of previous.result) {
          if (typeof key === "string" && videos.has(key)) continue;
          entries.delete(key);
          data.delete(key);
        }
        for (const video of videos.values()) entries.put(video);
        if (id) {
          if (materials && videos.has(id)) data.put(materials, id);
          else data.delete(id);
        }
        tx.objectStore("library").put(index, "index");
      };
    });
  } finally {
    db.close();
  }
}
