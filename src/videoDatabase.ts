import { blank, type Library } from "./daily/domain";

// One IndexedDB namespace for the catalog, subscriptions, notes, source text
// and original media. Large values are read separately from the list index.
export const videoDatabaseName = "fishshow.video-library";
const stores = [
  "library",
  "videos",
  "materials",
  "readings",
  "transcripts",
] as const;
type Store = (typeof stores)[number];
type Migration = {
  phase: "copying" | "ready";
  version: 1;
  counts?: Record<string, number>;
};
export class VideoDatabaseError extends Error {}
let started: Promise<void> | undefined;

function open(name: string, create = false): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = create ? indexedDB.open(name, 1) : indexedDB.open(name);
    request.onupgradeneeded = () => {
      if (!create) {
        request.transaction?.abort();
        return;
      }
      const db = request.result;
      db.createObjectStore("meta");
      for (const store of stores)
        db.createObjectStore(
          store,
          store === "videos" || store === "readings"
            ? { keyPath: "id" }
            : undefined,
        );
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}
function read<T>(
  db: IDBDatabase,
  store: string,
  action: (s: IDBObjectStore) => IDBRequest<T>,
) {
  return new Promise<T>((resolve, reject) => {
    const req = action(db.transaction(store).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function write(
  db: IDBDatabase,
  names: string[],
  enqueue: (tx: IDBTransaction) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(names, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? Error("写入视频资料失败。"));
    try {
      enqueue(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}
async function copyStore(from: IDBDatabase, to: IDBDatabase, name: Store) {
  const keys = await read(from, name, (store) => store.getAllKeys());
  // Keep only a small batch of subtitles or screenshots in memory. A restart
  // can discard any incomplete copy, but never writes to either legacy store.
  for (let offset = 0; offset < keys.length; offset += 8) {
    const batch = keys.slice(offset, offset + 8);
    const values = await Promise.all(
      batch.map((key) => read(from, name, (s) => s.get(key))),
    );
    await write(to, [name], (tx) => {
      const dest = tx.objectStore(name);
      values.forEach((value, i) => {
        if (value === undefined)
          throw Error("旧版资料在迁移期间发生变化，请关闭旧版后重试。");
        if (dest.keyPath) dest.add(value);
        else dest.add(value, batch[i]);
      });
    });
    const saved = await Promise.all(
      batch.map((key) => read(to, name, (s) => s.get(key))),
    );
    if (
      saved.some(
        (value, i) => JSON.stringify(value) !== JSON.stringify(values[i]),
      )
    )
      throw Error("视频资料校验失败。");
  }
  if ((await read(from, name, (s) => s.count())) !== keys.length)
    throw Error("旧版资料已变化，请关闭旧版后重试。");
  return keys.length;
}
async function migrate() {
  const db = await open(videoDatabaseName, true);
  let shelf: IDBDatabase | undefined, daily: IDBDatabase | undefined;
  try {
    const marker: Migration | undefined = await read(db, "meta", (s) =>
      s.get("migration"),
    );
    if (marker?.version === 1 && marker.phase === "ready") return;
    if (marker && (marker.version !== 1 || marker.phase !== "copying"))
      throw Error("无法识别视频库的迁移状态。");
    if (!marker) {
      for (const name of stores)
        if (await read(db, name, (s) => s.count()))
          throw Error("视频库已有数据，已停止迁移以免覆盖。");
    }
    const names = new Set(
      (await indexedDB.databases()).map((entry) => entry.name),
    );
    if (names.has("fishshow-readings")) shelf = await open("fishshow-readings");
    if (names.has("fishshow.daily")) daily = await open("fishshow.daily");
    const library: Library = daily
      ? ((await read(daily, "library", (s) => s.get("index"))) ?? blank)
      : blank;
    const { videos, ...config } = library;
    if (
      !Array.isArray(videos) ||
      !Array.isArray(config.latest) ||
      !Array.isArray(config.prefs?.keywords)
    )
      throw Error("旧版精选目录格式不完整。");
    const index = { ...config, videos: videos.map((video) => video.id) };
    await write(db, ["meta", ...stores], (tx) => {
      if (marker?.phase === "copying")
        for (const name of stores) tx.objectStore(name).clear();
      tx.objectStore("meta").put({ phase: "copying", version: 1 }, "migration");
      tx.objectStore("library").add(index, "index");
      const catalog = tx.objectStore("videos");
      for (const video of videos) catalog.add(video);
    });
    const counts: Record<string, number> = {
      library: 1,
      videos: videos.length,
      readings: shelf ? await copyStore(shelf, db, "readings") : 0,
      transcripts: shelf ? await copyStore(shelf, db, "transcripts") : 0,
      materials: daily ? await copyStore(daily, db, "materials") : 0,
    };
    for (const name of stores) {
      if ((await read(db, name, (s) => s.count())) !== counts[name])
        throw Error("视频库条目数量校验失败。");
    }
    const saved = await read(db, "library", (s) => s.get("index"));
    const catalog = await read(db, "videos", (s) => s.getAll());
    const byId = new Map(catalog.map((v) => [v.id, v]));
    if (
      JSON.stringify(index) !== JSON.stringify(saved) ||
      videos.some((v) => JSON.stringify(v) !== JSON.stringify(byId.get(v.id)))
    )
      throw Error("视频目录校验失败。");
    await write(db, ["meta"], (tx) =>
      tx
        .objectStore("meta")
        .put({ phase: "ready", version: 1, counts }, "migration"),
    );
  } finally {
    db.close();
    shelf?.close();
    daily?.close();
  }
}

// All code paths, including background readers and legacy import, share this
// gate. Cross-window exclusivity ends only after verification and publication.
export async function openVideoDatabase(): Promise<IDBDatabase> {
  started ??= navigator.locks
    .request("fishshow.video-library.migrate", migrate)
    .catch((reason) => {
      started = undefined;
      const error =
        reason instanceof DOMException && reason.name === "QuotaExceededError"
          ? "本机存储空间不足。"
          : String(reason);
      throw new VideoDatabaseError(
        "无法准备视频知识库。原数据已保留，请关闭旧版后重试。" + error,
      );
    });
  await started;
  return open(videoDatabaseName, true);
}
