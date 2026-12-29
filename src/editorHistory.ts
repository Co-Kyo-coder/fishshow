import { parseTasks } from "./domain";

export const maxFileBytes = 512 * 1024;
export const versionsPerFile = 20;
const maxSnapshots = 200;
const maxTotalBytes = 16 * 1024 * 1024;

export const snapshotLabels = {
  edit: "编辑保存前",
  task: "更新任务前",
  plan: "变更计划状态前",
  restore: "恢复版本前",
};
type SnapshotKind = keyof typeof snapshotLabels;

export interface Snapshot {
  id: number;
  project: string;
  path: string;
  text: string;
  bytes: number;
  time: number;
  kind: SnapshotKind;
}

async function transaction<T>(
  mode: IDBTransactionMode,
  prepare: (store: IDBObjectStore) => () => T,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("fishshow.editor-history", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("versions", {
        keyPath: "id",
        autoIncrement: true,
      });
      store.createIndex("file", ["project", "path"]);
      // Prune using keys only. Never load every project's file contents.
      store.createIndex("budget", ["id", "project", "path", "bytes"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("versions", mode);
      tx.onabort = () => reject(tx.error);
      const result = prepare(tx.objectStore("versions"));
      tx.oncomplete = () => resolve(result());
    });
  } finally {
    db.close();
  }
}

export function listSnapshots(project: string, path: string) {
  return transaction<Snapshot[]>("readonly", (store) => {
    const rows = store.index("file").getAll([project, path]);
    return () => rows.result.reverse();
  });
}

export function clearSnapshots(project: string, path: string) {
  return transaction("readwrite", (store) => {
    const ids = store.index("file").getAllKeys([project, path]);
    ids.onsuccess = () => ids.result.forEach((id) => store.delete(id));
    return () => undefined;
  });
}

// Call after the checked disk write succeeds, using the exact expected value.
// A storage warning must not be mistaken for a failed disk write.
export async function recordSnapshot(
  project: string,
  path: string,
  before: string,
  kind: SnapshotKind = "edit",
): Promise<string> {
  if (!project || !path.endsWith(".md")) return "";
  const byteLength =
    before.length > maxFileBytes
      ? before.length
      : new TextEncoder().encode(before).length;
  if (byteLength > maxFileBytes)
    return "文件已保存。原文超过 512 KiB，未记入本机历史。";
  try {
    await transaction("readwrite", (store) => {
      store.add({
        project,
        path,
        text: before,
        kind,
        time: Date.now(),
        bytes: byteLength,
      });
      const keys = store.index("budget").openKeyCursor(null, "prev");
      let count = 0;
      let bytes = 0;
      let fileCount = 0;
      keys.onsuccess = () => {
        const cursor = keys.result;
        if (!cursor) return;
        const [, owner, file, size] = cursor.key as [
          number,
          string,
          string,
          number,
        ];
        const perFile =
          owner === project && file === path && ++fileCount > versionsPerFile;
        if (!perFile) {
          count++;
          bytes += size;
        }
        if (perFile || count > maxSnapshots || bytes > maxTotalBytes)
          store.delete(cursor.primaryKey);
        cursor.continue();
      };
      return () => undefined;
    });
    return "";
  } catch {
    return "文件已保存。本机历史写入失败，请检查可用空间。";
  }
}

function planStatus(text: string) {
  const lines = text.match(/^status:.*$/gm);
  return lines?.length === 1
    ? lines[0].match(/^status: (active|paused|done|cancelled)\s*$/)?.[1]
    : undefined;
}

export function restoreRestriction(
  path: string,
  current: string,
  target: string,
) {
  if (path === "plans.md" || path.startsWith("plans/indexes/"))
    return "计划索引涉及多个文件，仅支持查看历史。请在计划页调整计划状态。";
  if (/^plans\/[^/]+\.md$/.test(path)) {
    const status = planStatus(current);
    if (!status || status !== planStatus(target))
      return "此版本的计划状态与当前文件不同或无法识别。请先通过计划状态菜单同步索引。";
    if (
      status === "done" &&
      parseTasks(target).some((t) => !["done", "cancelled"].includes(t.status))
    )
      return "此版本仍有未完成任务，不能直接恢复到已完成的计划。";
  }
  return "";
}
