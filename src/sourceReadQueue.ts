import { useSyncExternalStore } from "react";
import { readingError, type SavedReading } from "./reading";
import { readSourceVideo, type SourceVideo } from "./videoSources";

type ReadState = {
  userId: string;
  active: string;
  progress: string;
  message: string;
  errors: Record<string, string>;
  stopping: boolean;
};

// The running task belongs to the window. A page may observe it, but leaving
// the page must not cancel a pending network read or the rest of the queue.
const idle: ReadState = {
  userId: "",
  active: "",
  progress: "",
  message: "",
  errors: {},
  stopping: false,
};
let state = idle;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function update(patch: Partial<ReadState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}
export function useSourceRead() {
  return useSyncExternalStore(subscribe, () => state);
}
export function stopSourceRead() {
  if (state.active && !state.stopping)
    update({ stopping: true, progress: "正在停止读取…", message: "" });
}

export async function startSourceRead(
  queue: readonly SourceVideo[],
  userId: string,
): Promise<SavedReading | undefined> {
  if (!queue.length || state.active) return;
  update({ ...idle, userId, active: queue[0].id, progress: "准备读取视频…" });
  window.addEventListener("fishshow-bili-account", stopSourceRead);
  const stopped = () => state.stopping;
  let saved = 0;
  let single: SavedReading | undefined;
  const run = async () => {
    for (const [index, row] of queue.entries()) {
      if (stopped()) break;
      update({
        active: row.id,
        progress: `正在读取 ${index + 1} / ${queue.length}`,
        message: row.title,
      });
      try {
        const note = await readSourceVideo(row, userId, stopped);
        if (!note || stopped()) break;
        saved++;
        if (queue.length === 1) single = note;
      } catch (error) {
        if (stopped()) break;
        const reason = readingError(error);
        update({ errors: { ...state.errors, [row.id]: reason } });
        if (
          /账号已切换|账号已更改|账号已退出|暂时限制|要求验证|重新扫码登录|未允许本次访问|没有读取该内容的权限|频繁/.test(
            reason,
          )
        )
          break;
      }
    }
  };
  let message = "";
  try {
    if (navigator.locks)
      await navigator.locks.request(
        "fishshow-bili-auto-read",
        { ifAvailable: true },
        async (lock) => {
          if (!lock) throw Error("正在读取其他视频，请稍后再试。");
          await run();
        },
      );
    else await run();
    const failed = Object.keys(state.errors).length;
    const skipped = queue.length - saved - failed;
    message =
      `已保存 ${saved} 条笔记` +
      (failed ? ` · 失败 ${failed} 条` : "") +
      (skipped ? ` · 暂停 ${skipped} 条` : "");
    if (!stopped()) return single;
  } catch (reason) {
    message = readingError(reason);
  } finally {
    window.removeEventListener("fishshow-bili-account", stopSourceRead);
    update({
      active: "",
      progress: "",
      stopping: false,
      message: stopped() ? "已停止读取，已保存的笔记会保留。" : message,
    });
  }
}
