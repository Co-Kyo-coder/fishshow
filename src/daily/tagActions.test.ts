import { invoke } from "@tauri-apps/api/core";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  listReadings,
  listTranscriptIds,
  readTranscript,
  saveReading,
  type SavedReading,
} from "../reading";
import {
  applyRanking,
  blank,
  emptyMaterials,
  locator,
  rankCandidates,
  type Video,
} from "./domain";
import { snapshot, startDailyMonitor } from "./engine";
import { persist, readLibrary, readMaterials } from "./storage";
import { applyTags, refreshPlatformTags, type TagEdit } from "./tagActions";
import { filterId, matchesTag, tagOptions, withPlatformTags } from "./tags";
import { videoRows, type VideoRow } from "./videoIndex";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../api", () => ({ desktop: true }));
vi.mock("../reading", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reading")>()),
  listReadings: vi.fn(),
  listTranscriptIds: vi.fn(),
  readTranscript: vi.fn(),
  saveReading: vi.fn(),
}));
vi.mock("./storage", () => ({
  readLibrary: vi.fn(),
  readMaterials: vi.fn(),
  persist: vi.fn(),
}));

function part(n: number): Video {
  return {
    ...locator("https://www.bilibili.com/video/BV1xx411c7mD?p=" + n),
    title: "第" + n + "集",
    author: "作者",
    views: 10,
    duration: "",
    publishedAt: 100,
    cover: "",
    seen: 1,
    keywords: ["订阅词"],
  };
}
const note: SavedReading = {
  id: "local",
  origin: "local",
  revision: 2,
  updated: 20,
  edited: true,
  item: {
    id: "local",
    title: "本地导入",
    sourceUrl: "",
    summary: "私人笔记",
    points: [],
    tools: [],
  },
};
const ai: TagEdit = {
  mode: "ai",
  tag: " AI  实操 ",
  criteria: " 只选部署教程 ",
  revision: 6,
};

function load(videos: Video[], notes: SavedReading[] = []) {
  vi.mocked(readLibrary).mockResolvedValue(
    structuredClone({ ...blank, videos }),
  );
  vi.mocked(listReadings).mockResolvedValue(structuredClone(notes));
  return videoRows(videos, notes);
}

function edit(
  rows: VideoRow[],
  action = ai,
  signal = new AbortController().signal,
) {
  return applyTags(rows, action, signal, vi.fn());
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
  vi.mocked(listTranscriptIds).mockResolvedValue([]);
  vi.mocked(readMaterials).mockResolvedValue(emptyMaterials());
  vi.mocked(persist).mockImplementation(async (db) => {
    vi.mocked(readLibrary).mockResolvedValue(structuredClone(db));
  });
});

it("keeps platform tags, custom tags and subscriptions distinct in counts and filters", () => {
  const a = { ...part(1), tags: ["AI"] };
  const b = { ...part(2), customTags: ["AI", "其他"] };
  const c = { ...part(3), customTags: ["ai"] };
  const rows = videoRows([a, b, c, part(4)], []);
  expect(tagOptions(rows, "customTags")).toEqual([
    { id: filterId("customTags", "AI"), tag: "AI", count: 2 },
    { id: filterId("customTags", "其他"), tag: "其他", count: 1 },
  ]);
  const select = (filter: string) =>
    rows
      .filter(({ video }) => matchesTag(video, filter))
      .map(({ video }) => video);
  expect(select(filterId("tags", " ai "))).toEqual([a]);
  expect(select(filterId("customTags", "AI"))).toEqual([b, c]);
  expect(select("untagged")).toEqual([part(4)]);
  expect(select("")).toHaveLength(4);
});

it("merges tags across keyword hits and retains old candidates only when custom tagged", () => {
  const now = 100_000;
  const ranked = rankCandidates(
    blank,
    [
      { keyword: "工具", hits: [{ ...part(1), tags: [" AI ", "教程"] }] },
      { keyword: "部署", hits: [{ ...part(1), tags: ["ai", "安装", " "] }] },
    ],
    now,
  );
  expect(ranked).toHaveLength(1);
  expect(ranked[0]).toMatchObject({
    keywords: ["工具", "部署"],
    tags: ["AI", "教程", "安装"],
  });
  const saved = { ...part(2), customTags: ["稍后学习"] };
  const db = { ...blank, videos: [saved, { ...part(3), tags: ["教程"] }] };
  expect(applyRanking(db, [], now + 14 * 86400000).videos).toEqual([saved]);
});

it("only edits selected parts and removes a custom tag without touching its platform namesake", async () => {
  const video = {
    ...part(2),
    tags: ["AI 实操"],
    customTags: ["保留"],
    hasData: true,
    short: "短总结",
  };
  const rows = load([part(1), video]);
  const action = { mode: "add", tag: " AI   实操 " } as const;
  expect(await edit([rows[1]], action)).toMatchObject({ ok: true, changed: 1 });
  const added = { ...video, customTags: ["保留", "AI 实操"] };
  expect(snapshot().db.videos).toEqual([part(1), added]);
  const selected = videoRows([added], []);
  expect(await edit(selected, { ...action, tag: "ai 实操" })).toMatchObject({
    ok: true,
    changed: 0,
    skipped: 1,
  });
  expect(persist).toHaveBeenCalledTimes(1);
  expect(
    await edit(selected, { mode: "remove", tag: "ai 实操" }),
  ).toMatchObject({ ok: true, changed: 1 });
  expect(snapshot().db.videos).toEqual([part(1), video]);
  expect(readMaterials).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(saveReading).not.toHaveBeenCalled();
});

it("refreshes the chosen part's platform tags and keeps both sets on an empty response", async () => {
  const video = { ...part(2), tags: ["旧标签"], customTags: ["自定义"] };
  const [row] = load([video]);
  expect(withPlatformTags(video, [])).toEqual(video);
  vi.mocked(invoke)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([" AI ", "ai", "新标签"]);
  expect(await refreshPlatformTags(row)).toBe(false);
  expect(persist).not.toHaveBeenCalled();
  expect(await refreshPlatformTags(row)).toBe(true);
  expect(invoke).toHaveBeenCalledWith("read_bili_tags", { url: video.url });
  expect(snapshot().db.videos).toEqual([{ ...video, tags: ["AI", "新标签"] }]);
});

it("sends only selected untagged candidates in order, in batches of ten, then commits matches once", async () => {
  const videos = Array.from({ length: 13 }, (_, i) => part(i + 1));
  videos[1].customTags = ["ai 实操"];
  const rows = load(videos);
  vi.mocked(invoke)
    .mockResolvedValueOnce([true, ...Array(9).fill(false)])
    .mockResolvedValueOnce([true]);
  expect(await edit(rows.slice(1))).toEqual({
    ok: true,
    changed: 2,
    skipped: 1,
    unmatched: 9,
  });
  const calls = vi.mocked(invoke).mock.calls;
  expect(calls).toHaveLength(2);
  for (const [index, batch] of [
    videos.slice(2, 12),
    videos.slice(12),
  ].entries()) {
    expect(calls[index]).toEqual([
      "match_video_tags",
      {
        tag: "AI 实操",
        criteria: "只选部署教程",
        expectedRevision: 6,
        videos: batch.map(({ title, author }) => ({
          title,
          author,
          tags: [],
          summary: "",
          transcript: "",
          description: "",
        })),
      },
    ]);
  }
  expect(persist).toHaveBeenCalledTimes(1);
  expect(snapshot().db.videos).toEqual(
    videos.map((v, i) =>
      i === 2 || i === 12 ? { ...v, customTags: ["AI 实操"] } : v,
    ),
  );
});

it("limits evidence by Unicode code points and uses note subtitles only without a summary", async () => {
  const long = "🎬".repeat(1600);
  const video = {
    ...part(1),
    title: long,
    author: long,
    tags: Array(31).fill(long),
    short: long,
    customTags: ["私人标签"],
  };
  const rows = load([video], [note]);
  vi.mocked(readMaterials).mockResolvedValueOnce({
    ...emptyMaterials(),
    description: long,
    transcript: "不重复发送字幕",
    frames: [{ seconds: 3, src: "图片" }],
    comments: [{ text: "评论", likes: 1 }],
  });
  vi.mocked(readTranscript).mockResolvedValue(long);
  vi.mocked(invoke).mockResolvedValue([false, true]);
  expect(await edit(rows)).toMatchObject({
    ok: true,
    changed: 1,
    unmatched: 1,
  });
  expect(invoke).toHaveBeenCalledWith(
    "match_video_tags",
    expect.objectContaining({
      videos: [
        {
          title: "🎬".repeat(512),
          author: "🎬".repeat(128),
          tags: Array(30).fill("🎬".repeat(80)),
          summary: "🎬".repeat(1000),
          description: "🎬".repeat(1000),
          transcript: "",
        },
        {
          title: note.item.title,
          author: "",
          tags: [],
          summary: "",
          description: "",
          transcript: "🎬".repeat(1500),
        },
      ],
    }),
  );
  expect(readTranscript).toHaveBeenCalledWith(note.id);
  expect(persist).toHaveBeenCalledWith(snapshot().db, undefined, undefined);
  expect(snapshot().db.videos).toEqual([
    video,
    { ...rows[1].video, customTags: ["AI 实操"] },
  ]);
  expect(saveReading).not.toHaveBeenCalled();
});

it.each(["cancel", "error", "missing", "nonboolean"])(
  "discards earlier matches after a second batch is %s",
  async (reason) => {
    const rows = load(Array.from({ length: 11 }, (_, i) => part(i + 1)));
    const controller = new AbortController();
    vi.mocked(invoke)
      .mockResolvedValueOnce(Array(10).fill(true))
      .mockImplementationOnce(async () => {
        if (reason === "cancel") controller.abort();
        if (reason === "error") throw Error("服务超时");
        if (reason === "missing") return [];
        return [reason === "nonboolean" ? "false" : true];
      });
    expect(await edit(rows, ai, controller.signal)).toMatchObject({
      ok: false,
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(persist).not.toHaveBeenCalled();
    expect(snapshot().progress).toBe("");
  },
);

it("makes no changes for an all-negative review or an already tagged selection", async () => {
  const rows = load([part(1), { ...part(2), customTags: ["AI 实操"] }]);
  vi.mocked(invoke).mockResolvedValue([false]);
  expect(await edit(rows)).toEqual({
    ok: true,
    changed: 0,
    skipped: 1,
    unmatched: 1,
  });
  expect(await edit([rows[1]])).toMatchObject({
    ok: true,
    changed: 0,
    skipped: 1,
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(persist).not.toHaveBeenCalled();
});

it("rejects a selection changed in another window before sending evidence", async () => {
  const rows = load([part(1), part(2)]);
  load([part(1), { ...part(2), customTags: ["其他窗口新增"] }]);
  expect(await edit(rows)).toMatchObject({ ok: false });
  expect(invoke).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it("does not recreate a note removed during the model request", async () => {
  const rows = load([], [note]);
  vi.mocked(invoke).mockImplementationOnce(async () => {
    vi.mocked(listReadings).mockResolvedValue([]);
    return [true];
  });
  expect(await edit(rows)).toMatchObject({ ok: false });
  expect(snapshot().error).toContain("已变更");
  expect(persist).not.toHaveBeenCalled();
});
