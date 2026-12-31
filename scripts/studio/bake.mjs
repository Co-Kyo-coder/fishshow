// Developer build: node scripts/studio/bake.mjs ../../ourworld2-main
// Use a trusted game checkout only. Ship the two finished sets, no game JS.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const game = process.argv[2];
if (!game) throw Error("请指定 ourworld2-main 项目目录。");
const bayOnly = process.argv.includes("--bay");
const openingOnly = process.argv.includes("--opening");
const draft = bayOnly || openingOnly || process.argv.includes("--draft");
const out = new URL(
  draft ? "../../src-tauri/target/studio-art/" : "../../src/studio/",
  import.meta.url,
);
await mkdir(out, { recursive: true });
const load = (name) => readFile(new URL(name, import.meta.url), "utf8");
const harbour = await load("harbour.mjs");
const studio = bayOnly || openingOnly ? null : await load("studio.mjs");
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  for (const file of ["raster.js", "buildings.js", "nature.js"]) {
    await page.addScriptTag({ path: resolve(game, "src", file) });
  }
  const layers = openingOnly
    ? ["opening"]
    : bayOnly
      ? ["bay"]
      : ["stage", "opening"];
  for (const layer of layers)
    for (const theme of ["day", "dusk"]) {
      const png = await page.evaluate(
        async ({ harbour, studio, dusk, layer }) => {
          const script = (code) =>
            import(
              URL.createObjectURL(new Blob([code], { type: "text/javascript" }))
            );
          const canvas =
            layer === "opening" ? Iso.canv(756, 426) : Iso.canv(960, 540);
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingEnabled = false;
          const bay = await script(harbour);
          if (layer === "opening") bay.opening(ctx, dusk);
          else {
            bay.harbour(ctx, dusk);
            if (studio) (await script(studio)).studio(ctx, dusk);
          }
          return canvas.toDataURL().split(",")[1];
        },
        { harbour, studio, dusk: theme === "dusk", layer },
      );
      const name = layer + "-" + theme + ".png";
      await writeFile(new URL(name, out), Buffer.from(png, "base64"));
      console.log(name);
    }
} finally {
  await browser.close();
}
