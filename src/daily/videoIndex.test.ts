import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  listReadings,
  readTranscript,
  saveReading,
  type SavedReading,
} from "../reading";
import { blank, emptyMaterials, locator, type Video } from "./domain";
import { linkLocalNote, snapshot, startDailyMonitor } from "./engine";
import { findVideoNote, openVideoNote } from "./notes";
import { persist, readLibrary, readMaterials } from "./storage";
import {
  collectionStatus,
  batchTargets,
  deletionKeys,
  ensureVideo,
  videoRows,
} from "./videoIndex";

vi.mock("../reading", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reading")>()),
  listReadings: vi.fn(),
  readTranscript: vi.fn(),
  saveReading: vi.fn(),
}));
vi.mock("./storage", () => ({
  readLibrary: vi.fn(),
  readMaterials: vi.fn(),
  persist: vi.fn(),
}));

const bv = "BV1xx411c7mD";
const url = locator(bv).url;
const video: Video = {
  ...locator(bv),
  title: "榜单标题",
  author: "作者",
  seen: 1,
  publishedAt: 0,
  views: 500,
  keywords: ["AI"],
  cover: "",
  duration: "",
};
function note(
  id: string,
  sourceUrl = "",
  origin: SavedReading["origin"] = "local",
): SavedReading {
  return {
    id,
    origin,
    edited: true,
    updated: 200,
    revision: 3,
    item: {
      id,
      title: "标题 " + id,
      sourceUrl,
      summary: "已编辑的摘要",
      points: [],
      tools: [],
    },
  };
}

beforeAll(async () => {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval }));
  vi.stubGlobal("navigator", {});
  vi.mocked(readLibrary).mockResolvedValue(blank);
  const stop = startDailyMonitor();
  await vi.waitFor(() => expect(snapshot().ready).toBe(true));
  stop();
});
afterAll(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readLibrary).mockResolvedValue(blank);
  vi.mocked(readMaterials).mockResolvedValue(emptyMaterials());
});

it("indexes BV parts without mutating or loading data, retaining edits and every duplicate", () => {
  const mobile = note("a", "https://m.bilibili.com/video/" + bv + "?p=1&t=90");
  const legacy = note("b", url, "fishing");
  const primary = note("c", url, "bili");
  const second = note("d", url + "?p=2&from=x");
  const shelf = [legacy, second, mobile, primary];
  const videos = [video, { ...video, revision: 2 }];
  const inputs = structuredClone({ shelf, videos });
  const rows = videoRows(videos, shelf);
  expect(rows).toHaveLength(4);
  expect(rows[0]).toMatchObject({
    video: videos[1],
    note: primary,
    persisted: true,
  });
  expect(rows.find((r) => r.note === second)).toMatchObject({
    video: {
      id: bv + "?p=2",
      url: url + "?p=2",
      reference: second.item.sourceUrl,
    },
    persisted: false,
  });
  for (const record of [mobile, legacy]) {
    expect(rows.find((r) => r.note === record)).toMatchObject({
      video: { id: "note:" + record.id, noteId: record.id, bvid: bv, url },
      persisted: false,
    });
  }
  expect(
    videoRows([], [...shelf].reverse()).find((r) => r.video.id === bv)?.note,
  ).toBe(primary);
  expect({ shelf, videos }).toEqual(inputs);
  for (const fn of [
    listReadings,
    readMaterials,
    readTranscript,
    persist,
    saveReading,
  ])
    expect(fn).not.toHaveBeenCalled();
});

it("uses original subtitles and actual material status independently of notes", () => {
  const shelf = [{ ...note("manual"), created: 50 }, note("captions")];
  const rows = videoRows([], shelf, new Set(["captions"]));
  expect(rows.map((row) => row.video.seen)).toEqual([50, 200]);
  expect(rows.map(collectionStatus)).toEqual([false, true]);
  const legacy = { ...video, hasData: true };
  expect(collectionStatus(videoRows([legacy], [])[0])).toBeUndefined();
  expect(
    collectionStatus(videoRows([{ ...legacy, collected: false }], [])[0]),
  ).toBe(false);
  expect(readTranscript).not.toHaveBeenCalled();
});

it("collects each distinct selected BV part once and excludes local, mismatched and collected entries", () => {
  const part2 = { ...video, ...locator(url + "?p=2") };
  const rows = videoRows(
    [
      video,
      part2,
      { ...video, id: "local", url: "", bvid: "" },
      { ...video, id: "BV1xx411c7mE", url },
      { ...video, ...locator(url + "?p=3"), collected: true },
    ],
    [note("a", url), note("b", url + "?p=1"), note("c", url + "?p=4")],
    new Set(["c"]),
  );
  expect(batchTargets(rows, "collect").map((row) => row.video.id)).toEqual([
    bv,
    part2.id,
  ]);
  expect(
    batchTargets([rows[1], rows[0]], "collect").map((row) => row.video.id),
  ).toEqual([part2.id, bv]);
  expect(batchTargets(rows, "summarize").map((row) => row.video.id)).toEqual([
    bv,
    part2.id,
    bv + "?p=3",
    bv + "?p=4",
  ]);
});

it("summarizes local text and note transcripts but skips completed summaries and empty notes", () => {
  const local = { ...video, id: "local", url: "", bvid: "", collected: true };
  const rows = videoRows(
    [local, { ...video, short: "已有总结" }],
    [note("manual"), note("captions")],
    new Set(["captions"]),
  );
  expect(batchTargets(rows, "summarize").map((row) => row.video.id)).toEqual([
    "local",
    "note:captions",
  ]);
});

it("deletes only the selected stored keys, even for two notes on the same part", () => {
  const primary = note("first", url, "bili");
  const other = note("second", url + "?p=1&t=2", "local");
  const shelf = [primary, other];
  const rows = videoRows([video], shelf);
  expect(deletionKeys([rows[0]], [video], shelf)).toEqual({
    videoIds: new Set([video.id]),
    noteIds: new Set([primary.id]),
  });
  expect(deletionKeys([rows[1]], [video], shelf)).toEqual({
    videoIds: new Set(["note:second"]),
    noteIds: new Set([other.id]),
  });
  expect(() => deletionKeys([rows[0]], [video], [other])).toThrow("本次未删除");
});

it("rejects a batch when the material changed or a new note was attached to a row", () => {
  const part2 = { ...video, ...locator(url + "?p=2") };
  const rows = videoRows([video, part2], []);
  for (const change of [{ revision: 2 }, { saved: true }, { noteId: "new" }])
    expect(() =>
      deletionKeys(rows, [video, { ...part2, ...change }], []),
    ).toThrow("本次未删除");
  expect(() =>
    deletionKeys(rows, [video, part2], [note("new", part2.url)]),
  ).toThrow("本次未删除");
  expect(() => deletionKeys(rows, [video], [])).toThrow("本次未删除");
});

it("reserves explicit associations and legacy note keys before matching URLs", () => {
  const linked = note("bound", url);
  const alias = note("alias", url);
  const external = note("external", "https://example.org/video/" + bv);
  const local = {
    ...video,
    id: "manual",
    noteId: linked.id,
    bvid: "",
    url: "",
  };
  const old = { ...local, id: "note:alias", noteId: undefined };
  const rows = videoRows([video, old, local], [linked, alias, external]);
  expect(rows.map((r) => r.note?.id)).toEqual([
    undefined,
    alias.id,
    linked.id,
    external.id,
  ]);
  expect(rows[3].video).toMatchObject({
    id: "note:external",
    reference: external.item.sourceUrl,
    url: "",
    bvid: "",
    title: external.item.title,
    seen: external.updated,
  });
  expect(rows[3].video.short).toBeUndefined();
});

it("does not reuse a stale link across BV parts or overwrite an existing local binding", async () => {
  const second = note("restored", url + "?p=2");
  const firstPart = { ...video, noteId: second.id };
  const rows = videoRows([firstPart], [second]);
  expect(rows[0].note).toBeUndefined();
  expect(findVideoNote(firstPart, [second])).toBeUndefined();
  expect(rows[1]).toMatchObject({ note: second, video: { id: bv + "?p=2" } });
  const local = {
    ...video,
    id: "manual",
    bvid: "",
    url: "",
    noteId: "original",
  };
  vi.mocked(readLibrary).mockResolvedValue({ ...blank, videos: [local] });
  await expect(linkLocalNote(local, "another")).rejects.toThrow("关联已变更");
  expect(persist).not.toHaveBeenCalled();
});

it("copies the selected secondary note's transcript only on request, using a stable distinct id", async () => {
  const shelf = [note("primary", url), note("second", url + "?p=1")];
  vi.mocked(listReadings).mockResolvedValue(shelf);
  vi.mocked(readTranscript).mockResolvedValue("原始字幕\n第二句");
  const row = videoRows([], shelf)[1];
  const saved = await ensureVideo(row);
  expect(saved).toEqual({
    ...row.video,
    hasData: true,
    collected: true,
    revision: 1,
  });
  expect(readTranscript).toHaveBeenCalledWith("second");
  expect(persist).toHaveBeenCalledWith(
    { ...blank, videos: [saved] },
    "note:second",
    { ...emptyMaterials(), transcript: "原始字幕\n第二句", source: "手动导入" },
  );
  expect(videoRows([saved], shelf)).toContainEqual({
    ...row,
    video: saved,
    persisted: true,
  });
  expect(saveReading).not.toHaveBeenCalled();
});

it("can persist just a legacy header without synthesizing a transcript or deleting materials", async () => {
  const shelf = [note("archive", "", "fishing")];
  vi.mocked(listReadings).mockResolvedValue(shelf);
  const row = videoRows([], shelf)[0];
  expect(await ensureVideo(row)).toEqual(row.video);
  expect(persist).toHaveBeenCalledWith(
    { ...blank, videos: [row.video] },
    undefined,
    undefined,
  );
  expect(saveReading).not.toHaveBeenCalled();
});

it("fills missing text on the newest revision and keeps digest, media and comments", async () => {
  const shelf = [note("linked", url)];
  const latest = {
    ...video,
    saved: true,
    revision: 7,
    short: "原短总结",
    hasData: true,
  };
  const old = {
    ...emptyMaterials(),
    description: "简介",
    comments: [{ text: "留言", likes: 2 }],
    frames: [{ seconds: 9, src: "frame" }],
    generatedAt: 123,
    digest: {
      short: latest.short,
      long: "原长总结",
      links: [],
      prompts: [],
      model: "reader",
    },
  };
  vi.mocked(readLibrary).mockResolvedValue({ ...blank, videos: [latest] });
  vi.mocked(readMaterials).mockResolvedValue(old);
  vi.mocked(listReadings).mockResolvedValue(shelf);
  vi.mocked(readTranscript).mockResolvedValue("补录字幕");
  const row = videoRows([video], shelf)[0];
  const saved = await ensureVideo(row);
  expect(saved).toEqual({ ...latest, collected: true, revision: 8 });
  expect(persist).toHaveBeenCalledWith({ ...blank, videos: [saved] }, bv, {
    ...old,
    transcript: "补录字幕",
    source: "手动导入",
  });
  expect(old.transcript).toBe("");
  expect(saveReading).not.toHaveBeenCalled();
});

it("never overwrites local edits or resurrects removed videos and notes", async () => {
  const shelf = [note("local")];
  const local = {
    ...video,
    id: "manual",
    bvid: "",
    url: "",
    noteId: shelf[0].id,
  };
  const row = videoRows([local], shelf)[0];
  vi.mocked(listReadings).mockResolvedValue(shelf);
  vi.mocked(readLibrary).mockResolvedValue({ ...blank, videos: [local] });
  vi.mocked(readMaterials).mockResolvedValue({
    ...emptyMaterials(),
    transcript: "本地修改",
  });
  expect(await ensureVideo(row)).toEqual(local);
  vi.mocked(readLibrary).mockResolvedValue(blank);
  await expect(ensureVideo(row)).rejects.toThrow("已变更");
  vi.mocked(listReadings).mockResolvedValue([]);
  await expect(ensureVideo(videoRows([], shelf)[0])).rejects.toThrow("已变更");
  for (const fn of [readTranscript, persist, saveReading])
    expect(fn).not.toHaveBeenCalled();
});

it("recreates a removed secondary note without modifying another note sharing its URL", async () => {
  vi.mocked(listReadings).mockResolvedValue([note("primary", url)]);
  vi.mocked(readMaterials).mockResolvedValue({
    ...emptyMaterials(),
    transcript: "独立内容",
  });
  await openVideoNote({ ...video, id: "note:secondary" });
  expect(saveReading).toHaveBeenCalledWith(
    expect.objectContaining({ id: "secondary", sourceUrl: url }),
    "bili",
    { transcript: "独立内容", keepExisting: true },
  );
  expect(persist).not.toHaveBeenCalled();
});
