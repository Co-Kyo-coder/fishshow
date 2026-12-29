import { invoke } from "@tauri-apps/api/core";
import { openVideoDatabase } from "./videoDatabase";

// Offline upgrade uses the normal database gate, without mounting the UI,
// the Bilibili reader, the daily scheduler or the AI client.
async function verifyLibrary() {
  const db = await openVideoDatabase();
  try {
    const stores = ["videos", "materials", "readings", "transcripts"];
    return await new Promise<number[]>((resolve, reject) => {
      const tx = db.transaction(["meta", ...stores]);
      const marker = tx.objectStore("meta").get("migration");
      const counts = stores.map((name) => tx.objectStore(name).count());
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => {
        if (marker.result?.phase !== "ready")
          return reject(Error("未完成迁移"));
        resolve(counts.map((request) => request.result));
      };
    });
  } finally {
    db.close();
  }
}

void verifyLibrary().then(
  (counts) => invoke("finish_video_migration", { counts }),
  () => invoke("finish_video_migration", { counts: null }),
);
