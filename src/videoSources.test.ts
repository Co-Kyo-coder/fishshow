import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { readBiliText } from "./biliText";
import { blank, locator, type Video } from "./daily/domain";
import { openVideoNote } from "./daily/notes";
import { saveReading, type SavedReading } from "./reading";
import { readSourceVideo, sourceVideos } from "./videoSources";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./api", () => ({ desktop: true }));
vi.mock("./biliText", () => ({ readBiliText: vi.fn() }));
vi.mock("./daily/notes", async (original) => ({
  ...(await original<typeof import("./daily/notes")>()),
  openVideoNote: vi.fn(),
}));
vi.mock("./reading", async (original) => ({
  ...(await original<typeof import("./reading")>()),
  saveReading: vi.fn(),
}));

const bvid = "BV1xx411c7mD";
const p1 = {
  bvid,
  title: "教程",
  url: locator(bvid).url,
  sources: ["收藏夹 · 教程"],
  updatedAt: 1,
};
const p2 = { ...p1, url: p1.url + "?p=2", sources: ["@ 我的消息"] };
const saved: Video = {
  ...locator(p2.url),
  title: "教程 · P2 第二章",
  saved: true,
  keywords: [],
  seen: 0,
  author: "",
  views: 0,
  duration: "",
  publishedAt: 1,
  cover: "",
};
function note(id: string, sourceUrl: string): SavedReading {
  return {
    id,
    origin: "bili",
    updated: 1,
    revision: 1,
    edited: false,
    item: { id, sourceUrl, title: id, summary: "", points: [], tools: [] },
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("merges a saved later part with only that part's sources and original note", () => {
  const db = { ...blank, videos: [saved] };
  const mobile = note(
    "mobile",
    "https://m.bilibili.com/video/" + bvid + "/?p=1&t=20",
  );
  const second = note("second", p2.url + "&t=42");
  const rows = sourceVideos(
    db,
    [p1, p2, { ...p2, url: p2.url + "&t=30" }],
    [second, mobile],
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    id: bvid,
    note: mobile,
    sources: p1.sources,
  });
  expect(rows[0].daily).toBeUndefined();
  expect(rows[1]).toMatchObject({
    id: saved.id,
    bvid,
    url: p2.url,
    title: "教程 · P2",
    daily: saved,
    note: second,
    sources: ["@ 我的消息", "本地收藏"],
  });
  expect(sourceVideos(db, [], [mobile])).toEqual([
    {
      ...p2,
      id: saved.id,
      daily: saved,
      title: saved.title,
      sources: ["本地收藏"],
    },
  ]);
});

it("does not attach a different part, invalid link, or unrelated host to a P1 row", () => {
  const invalid = [
    p2.url,
    p1.url + "?p=1&p=2",
    "https://elsewhere.example/video/" + bvid,
  ];
  const [row] = sourceVideos(
    blank,
    [p1],
    invalid.map((url, i) => note(String(i), url)),
  );
  expect(row.note).toBeUndefined();
  const first = note("first", "https://m.bilibili.com/video/" + bvid);
  expect(sourceVideos(blank, [p1], [first])[0].note).toEqual(first);
  expect(sourceVideos(blank, [{ ...p1, bvid: "BV1xx411c7mE" }], [])).toEqual(
    [],
  );
});

it("keeps the explicit note for the exact saved part across shelf reordering", () => {
  const linked = note("linked", p2.url + "&t=60");
  const canonical = note("canonical", p2.url);
  const db = { ...blank, videos: [{ ...saved, noteId: linked.id }] };
  for (const shelf of [
    [linked, canonical],
    [canonical, linked],
  ]) {
    expect(sourceVideos(db, [p2], shelf)[0].note).toBe(linked);
    expect(sourceVideos(blank, [p2], shelf)[0].note).toBe(canonical);
  }
});

it("rejects a stale bookmark before any subtitle lookup", async () => {
  const [row] = sourceVideos(blank, [p2], []);
  vi.mocked(invoke).mockResolvedValue({ loggedIn: true, userId: "42" });
  await expect(
    readSourceVideo(
      { ...row, daily: { ...saved, url: p1.url } },
      "42",
      () => false,
    ),
  ).rejects.toThrow("分 P");
  expect(openVideoNote).not.toHaveBeenCalled();
  expect(readBiliText).not.toHaveBeenCalled();
});

it("passes the normalized part to both local lookup and an authorized subtitle request", async () => {
  const [row] = sourceVideos(blank, [{ ...p2, url: p2.url + "&t=42" }], []);
  vi.stubGlobal("window", new EventTarget());
  vi.mocked(invoke).mockResolvedValue({ loggedIn: true, userId: "42" });
  vi.mocked(readBiliText).mockResolvedValue({
    sourceUrl: p2.url,
    title: "教程 · P2",
    transcript: "第二章的内容。",
    tags: ["编程", "教程"],
  });
  const result = note("second", p2.url);
  vi.mocked(saveReading).mockResolvedValue(result);
  expect(await readSourceVideo(row, "42", () => false)).toBe(result);
  expect(openVideoNote).toHaveBeenCalledWith(
    expect.objectContaining({ id: saved.id, url: p2.url }),
    expect.any(Function),
  );
  expect(readBiliText).toHaveBeenCalledWith(
    expect.objectContaining({ url: p2.url, expectedUserId: "42" }),
    undefined,
    expect.any(Function),
  );
  expect(saveReading).toHaveBeenCalledWith(
    expect.objectContaining({ sourceUrl: p2.url }),
    "bili",
    {
      transcript: "第二章的内容。",
      tags: ["编程", "教程"],
      keepExisting: true,
    },
  );
});
