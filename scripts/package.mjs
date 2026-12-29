import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = path.resolve(root, process.env.CARGO_TARGET_DIR || "src-tauri/target");
const release = path.join(root, "release");
const source = path.join(target, "release/fishshow.exe");
await mkdir(release, { recursive: true });
const temp = path.join(release, randomUUID() + ".tmp");
const pointer = path.join(release, randomUUID() + ".tmp");
let filename = "FishShow.exe";
try {
  await copyFile(source, temp);
  try {
    await rename(temp, path.join(release, filename));
  } catch (error) {
    if (!["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
    // A running Windows image may be locked. Publish the complete build beside it.
    const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const sum = createHash("sha256").update(await readFile(temp)).digest("hex");
    filename = `FishShow-${version}-${sum.slice(0, 8)}.exe`;
    const destination = path.join(release, filename);
    const existing = await readFile(destination).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!existing || createHash("sha256").update(existing).digest("hex") !== sum) {
      await rename(temp, destination);
    }
  }
  await writeFile(pointer, filename + "\r\n", "ascii");
  await rename(pointer, path.join(release, "current.txt"));
  console.log("release/" + filename);
} finally {
  await rm(temp, { force: true });
  await rm(pointer, { force: true });
}
