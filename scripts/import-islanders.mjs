// Developer-only sync from a trusted OurWorld2 checkout. The packaged
// application reads the generated data and never loads external JS.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";

if (!process.argv[2]) throw Error("请指定 ourworld2-main 项目目录。");
const makeModels = createRequire(import.meta.url)(
  resolve(process.argv[2], "src/skins.js"),
);
const { presets, speaker, signature, parse } = makeModels();
const cast = { ...presets };
for (const portrait of [
  "yu",
  "forester",
  "farmer",
  "weaver",
  "sailor",
  "bridge",
])
  cast[portrait] = speaker({ portrait });
const models = {};
const shapes = [];
for (const [id, model] of Object.entries(cast)) {
  if (
    model.format !== "tidehaven-model-2" ||
    signature(parse(JSON.stringify(model))) !== signature(model)
  )
    throw Error("无法读取角色 " + id);
  // Several NPCs wear the same geometry in different colours.
  const shape = JSON.stringify(model.parts);
  if (!shapes.includes(shape)) shapes.push(shape);
  models[id] = {
    name: model.name,
    palette: model.palette,
    shape: shapes.indexOf(shape),
  };
}
const data = JSON.stringify({
  models,
  shapes: shapes.map((s) => JSON.parse(s)),
});
await writeFile(
  new URL("../src/studio/islanders.json", import.meta.url),
  data + "\n",
);
console.log(
  Object.values(models)
    .map((v) => v.name)
    .join("、"),
);
