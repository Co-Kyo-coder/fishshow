import { invoke } from "@tauri-apps/api/core";
import {
  fromTranscript,
  listReadings,
  readingError,
  saveReading,
} from "./reading";
import { readBiliText } from "./biliText";
import { noteTarget } from "./daily/notes";
import { sourceTarget, type FeedItem, type SourceVideo } from "./videoSources";

type Sources = { mentions: boolean; favorites: boolean };
// Keep existing storage keys. A bare BV in a selection or journal record
// still refers to P1 only. Later parts use the same BV?p=N key as the library.
export type ReadScope = {
  folderIds: string[] | null;
  selectedOnly: boolean;
  selectedBvids: string[];
};
export type AutoReadResult = {
  userId: string;
  bvid: string;
  title: string;
  status: "saved" | "existing" | "retry";
  updated: number;
  attempts: number;
  retryAt: number;
  error?: string;
};
export const progressEvent = "fishshow-auto-read-progress";
export const settingsEvent = "fishshow-auto-read-settings";
const batchSize = 3;
const settingsKey = (userId: string) => "fishshow.bili.auto-read." + userId;
const scopeKey = (userId: string) => "fishshow.bili.read-scope." + userId;

function validVideoId(id: unknown) {
  if (typeof id !== "string") return false;
  const match = /^BV[0-9A-Za-z]{10}(?:\?p=([1-9]\d{0,9}))?$/.exec(id);
  if (!match) return false;
  return !match[1] || (Number(match[1]) >= 2 && Number(match[1]) <= 4294967295);
}

function defaultScope(): ReadScope {
  return { folderIds: null, selectedOnly: false, selectedBvids: [] };
}

function validateScope(scope: ReadScope): ReadScope {
  const validFolderId = (id: unknown) =>
    typeof id === "string" && /^[1-9]\d{0,19}$/.test(id);
  if (
    !scope ||
    typeof scope.selectedOnly !== "boolean" ||
    !Array.isArray(scope.selectedBvids) ||
    !scope.selectedBvids.every(validVideoId) ||
    (scope.folderIds !== null &&
      (!Array.isArray(scope.folderIds) ||
        !scope.folderIds.every(validFolderId)))
  )
    throw new Error("B 站自动读取范围无效，请重新选择。");
  return {
    folderIds: scope.folderIds === null ? null : [...new Set(scope.folderIds)],
    selectedOnly: scope.selectedOnly,
    selectedBvids: [...new Set(scope.selectedBvids)],
  };
}

export function readScope(userId: string): ReadScope {
  const restricted: ReadScope = {
    folderIds: [],
    selectedOnly: true,
    selectedBvids: [],
  };
  try {
    const store = userId ? localStorage : sessionStorage;
    const raw = store.getItem(scopeKey(userId));
    if (raw === null) return userId ? defaultScope() : restricted;
    const next = validateScope(JSON.parse(raw));
    return userId ? next : { ...restricted, selectedBvids: next.selectedBvids };
  } catch {
    // A damaged or inaccessible selection must never widen the read scope.
    return restricted;
  }
}

function activeScopeKey(scope: ReadScope) {
  // Changing a manual selection must not invalidate a running automatic batch.
  return JSON.stringify([
    scope.folderIds,
    scope.selectedOnly ? scope.selectedBvids : null,
  ]);
}

export function saveReadScope(userId: string, scope: ReadScope): void {
  const next = validateScope(scope);
  if (!userId) {
    // A guest can select local results without enabling private sources.
    sessionStorage.setItem(scopeKey(userId), JSON.stringify(next));
    return;
  }
  const previous = readScope(userId);
  localStorage.setItem(scopeKey(userId), JSON.stringify(next));
  if (activeScopeKey(previous) !== activeScopeKey(next)) {
    window.dispatchEvent(
      new CustomEvent(settingsEvent, { detail: { userId } }),
    );
  }
}

export function autoReadEnabled(userId: string) {
  return !!userId && localStorage.getItem(settingsKey(userId)) === "on";
}

export function enableAutoRead(userId: string, enabled: boolean) {
  if (!userId) return;
  localStorage.setItem(settingsKey(userId), enabled ? "on" : "off");
  window.dispatchEvent(new CustomEvent(settingsEvent, { detail: { userId } }));
}

function openJournal(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("fishshow-bili-auto-read", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("results", {
        keyPath: ["userId", "bvid"],
      });
      store.createIndex("userId", "userId");
      store.createIndex("recent", ["userId", "updated"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function autoReadResults(
  userId: string,
): Promise<AutoReadResult[]> {
  const db = await openJournal();
  try {
    return await new Promise((resolve, reject) => {
      const query = db
        .transaction("results")
        .objectStore("results")
        .index("userId")
        .getAll(userId);
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
    });
  } finally {
    db.close();
  }
}

export async function recentAutoReadResults(
  userId: string,
): Promise<AutoReadResult[]> {
  const db = await openJournal();
  try {
    return await new Promise((resolve, reject) => {
      const range = IDBKeyRange.bound(
        [userId, 0],
        [userId, Number.MAX_SAFE_INTEGER],
      );
      const query = db
        .transaction("results")
        .objectStore("results")
        .index("recent")
        .openCursor(range, "prev");
      const results: AutoReadResult[] = [];
      query.onsuccess = () => {
        const cursor = query.result;
        if (!cursor) {
          resolve(results);
          return;
        }
        if (cursor.value.status !== "existing") results.push(cursor.value);
        if (results.length === 5) resolve(results);
        else cursor.continue();
      };
      query.onerror = () => reject(query.error);
    });
  } finally {
    db.close();
  }
}

async function record(result: AutoReadResult) {
  const db = await openJournal();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("results", "readwrite");
      tx.objectStore("results").put(result);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("自动读取进度未能保存"));
    });
  } finally {
    db.close();
  }
  window.dispatchEvent(
    new CustomEvent(progressEvent, { detail: { userId: result.userId } }),
  );
}

export function matchesReadScope(
  item: Pick<SourceVideo, "id" | "sources" | "folderIds">,
  sources: Sources,
  scope: ReadScope,
) {
  if (scope.selectedOnly && !scope.selectedBvids.includes(item.id))
    return false;
  if (sources.mentions && item.sources.includes("@ 我的消息")) return true;
  if (!sources.favorites) return false;
  const folders = scope.folderIds;
  if (folders !== null)
    return item.folderIds?.some((id) => folders.includes(id)) ?? false;
  return (
    !!item.folderIds?.length ||
    item.sources.some((s) => s.startsWith("收藏夹 · "))
  );
}

export function candidates(
  items: FeedItem[],
  sources: Sources,
  history: Map<string, AutoReadResult>,
  now: number,
  scope: ReadScope = defaultScope(),
) {
  const seen = new Set<string>();
  const queue: SourceVideo[] = [];
  for (const row of [...items].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const target = sourceTarget(row);
    if (!target || seen.has(target.id)) continue;
    const item = { ...row, ...target };
    if (!matchesReadScope(item, sources, scope)) continue;
    seen.add(item.id);
    const result = history.get(item.id);
    if (!result || (result.status === "retry" && result.retryAt <= now))
      queue.push(item);
  }
  return queue;
}

export function retryTime(now: number, attempts: number) {
  const minutes = Math.min(
    24 * 60,
    30 * 2 ** Math.min(Math.max(attempts - 1, 0), 6),
  );
  return now + minutes * 60000;
}

async function sameAccount(userId: string) {
  if (!autoReadEnabled(userId)) return false;
  const account = await invoke<{ loggedIn: boolean; userId: string | null }>(
    "bili_account_status",
  );
  return (
    account.loggedIn && account.userId === userId && autoReadEnabled(userId)
  );
}

export async function processAutoRead(
  userId: string,
  items: FeedItem[],
  enabledSources: Sources,
  signal?: AbortSignal,
) {
  if (
    signal?.aborted ||
    !autoReadEnabled(userId) ||
    !items.length ||
    !(enabledSources.mentions || enabledSources.favorites)
  )
    return;
  // WebView2 releases the origin's Web Lock if the app exits during a download.
  await navigator.locks.request(
    "fishshow-bili-auto-read",
    { ifAvailable: true },
    async (lock) => {
      if (!lock || !(await sameAccount(userId)) || signal?.aborted) return;
      const scope = readScope(userId);
      const version = activeScopeKey(scope);
      // Another window can update the selection during a network read.
      const stillCurrent = async () =>
        !signal?.aborted &&
        (await sameAccount(userId)) &&
        !signal?.aborted &&
        activeScopeKey(readScope(userId)) === version;
      const history = new Map(
        (await autoReadResults(userId)).map((row) => [row.bvid, row]),
      );
      const queue = candidates(
        items,
        enabledSources,
        history,
        Date.now(),
        scope,
      ).slice(0, batchSize);
      if (!queue.length) return;
      const saved = new Set(
        (await listReadings())
          .filter((row) => row.origin !== "fishing")
          .map((row) => noteTarget(row)?.id),
      );
      for (const item of queue) {
        if (!(await stillCurrent())) break;
        const start = {
          userId,
          bvid: item.id,
          title: item.title,
          attempts: 0,
          retryAt: 0,
        };
        if (saved.has(item.id)) {
          await record({ ...start, status: "existing", updated: Date.now() });
          continue;
        }
        let result: AutoReadResult;
        try {
          const subtitle = await readBiliText(
            {
              url: item.url,
              rightsConfirmed: true,
              sessdata: null,
              expectedUserId: userId,
            },
            undefined,
            stillCurrent,
          );
          const note = await fromTranscript(
            subtitle.title,
            subtitle.sourceUrl,
            subtitle.transcript,
          );
          if (!(await stillCurrent())) break;
          await saveReading(note, "bili", {
            transcript: subtitle.transcript,
            tags: subtitle.tags,
            keepExisting: true,
          });
          saved.add(item.id);
          window.dispatchEvent(new Event("fishshow-readings-changed"));
          result = { ...start, status: "saved", updated: Date.now() };
        } catch (cause) {
          if (!(await stillCurrent())) break;
          const updated = Date.now();
          const attempts = (history.get(item.id)?.attempts ?? 0) + 1;
          result = {
            ...start,
            status: "retry",
            updated,
            attempts,
            retryAt: retryTime(updated, attempts),
            error: readingError(cause).slice(0, 250),
          };
        }
        await record(result);
      }
    },
  );
}
