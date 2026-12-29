import { invoke } from "@tauri-apps/api/core";
import { videoDatabaseName } from "./videoDatabase";
import { exportShelf } from "./reading";

async function transfer() {
  try {
    const existing = await indexedDB.databases();
    if (
      !existing.some(
        (database) =>
          database.name === "fishshow-readings" ||
          database.name === videoDatabaseName,
      )
    )
      throw new Error("该旧版目录中没有 FishShow 视频笔记。");
    const backup = JSON.stringify(await exportShelf());
    await invoke("save_notebook_export", { backup, error: null });
  } catch (reason) {
    await invoke("save_notebook_export", {
      backup: null,
      error: String(reason),
    });
  }
}
void transfer();
