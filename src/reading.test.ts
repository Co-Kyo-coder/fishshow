import { describe, expect, it } from "vitest";
import {
  decodeTranscript,
  biliTimeLink,
  fromTranscript,
  parseBackup,
  searchShelf,
  transcriptExcerpts,
  webUrl,
} from "./reading";

describe("video reading", () => {
  it("summarizes useful SRT cues without duplicating them and retains grounded URLs", async () => {
    const srt =
      "1\r\n00:00:01,000 --> 00:00:03,200\r\n大家好！\r\n\r\n2\r\n00:02:14,120 --> 00:02:19,100\r\n通过匹配王氏瓦片的边缘颜色，可以避免地砖接缝。\r\n\r\n3\r\n00:03:00,000 --> 00:03:05,000\r\n使用 [Tiled](https://www.mapeditor.org/) 配置地形。";
    const reading = await fromTranscript(
      "地砖",
      "https://example.org/video?id=2",
      srt,
    );
    expect(reading.summary).toBe(
      "通过匹配王氏瓦片的边缘颜色，可以避免地砖接缝。\n使用 [Tiled](https://www.mapeditor.org/) 配置地形。",
    );
    expect(reading.points).toEqual([]);
    expect(reading.tools).toEqual([
      { name: "Tiled", url: "https://www.mapeditor.org/", description: "" },
    ]);
    expect((await fromTranscript("新标题", reading.sourceUrl, srt)).id).toBe(
      reading.id,
    );
    expect((await fromTranscript("地砖", "", srt)).id).toBe(
      (await fromTranscript("地砖", "", srt.replace(/\r/g, ""))).id,
    );
  });

  it("strips VTT formatting, skips metadata blocks and preserves hours and caption identifiers", () => {
    const text =
      "WEBVTT\n\nNOTE description\nignore me\n\ncue-name\n01:14:01.000 --> 01:14:08.000 align:start\n<c.red>适用于地砖。</c>\n\n00:12.020 --> 00:18.120\n<v Alice>需要验收地图边缘。</v>";
    expect(transcriptExcerpts(text)).toEqual([
      { time: "01:14:01", text: "适用于地砖。" },
      { time: "00:12", text: "需要验收地图边缘。" },
    ]);
  });

  it("uses exact non-timestamped text, filters unusable links and de-duplicates cited references", async () => {
    const note = await fromTranscript(
      "工具",
      "",
      "通过这些方法优化地砖。\nhttps://github.com/editor/tiled，更多细节。\nhttps://github.com/editor/tiled。\nhttps://me:pwd@host.test/archive",
    );
    expect(note.summary).toContain("通过这些方法优化地砖。");
    expect(note.points).toEqual([]);
    expect(note.tools).toEqual([
      {
        name: "tiled",
        url: "https://github.com/editor/tiled",
        description: "",
      },
    ]);
    expect(webUrl("javascript:alert(1)")).toBe("");
    expect(webUrl("file:///C:/test")).toBe("");
    expect(webUrl("https://a:p@x.test")).toBe("");
    expect(webUrl("https://x.test/a\nb")).toBe("");
  });

  it("rejects empty cues, absent titles, invalid video URLs, and decodes BOM subtitles", async () => {
    await expect(
      fromTranscript("空字幕", "", "1\n00:00:00,000 --> 00:00:02,000\n"),
    ).rejects.toThrow("字幕正文");
    await expect(
      fromTranscript("空字幕", "", "WEBVTT\n\nNOTE unsigned captions"),
    ).rejects.toThrow("字幕正文");
    await expect(
      fromTranscript("视频", "ftp://localhost", "视频讨论"),
    ).rejects.toThrow("HTTPS");
    await expect(fromTranscript(" ", "", "视频讨论")).rejects.toThrow("标题");
    expect(decodeTranscript(Uint8Array.from([255, 254, 65, 0]).buffer)).toBe(
      "A",
    );
  });
});

describe("portable video notes", () => {
  it("opens the cited B站 part at the matching transcript time", () => {
    expect(
      biliTimeLink("https://www.bilibili.com/video/BV1xx411c7mD?p=2", "02:14"),
    ).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=134");
    expect(
      biliTimeLink("https://example.com/video/BV1xx411c7mD", "00:21"),
    ).toBe("");
  });
  const note = {
    id: "local-abc",
    origin: "bili" as const,
    updated: 100,
    revision: 2,
    edited: true,
    item: {
      id: "local-abc",
      title: "王氏瓦片",
      sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
      summary: "改善接缝",
      points: ["[01:15] 对齐瓦片边缘。"],
      tools: [
        {
          name: "Tiled",
          description: "地图编辑器",
          url: "https://www.mapeditor.org/",
        },
      ],
    },
  };
  const exportText = (record: typeof note & { tags?: unknown }) =>
    JSON.stringify({
      format: "fishshow.video-library",
      version: 1,
      entries: [
        { record, transcript: "01:15.000 --> 01:20.000\n对齐瓦片边缘。" },
      ],
    });
  it("retains source identity, accepted edits and original timecodes, and rejects unsafe imports", () => {
    const backup = parseBackup(exportText(note));
    expect(backup.entries[0].record).toEqual(note);
    const dated = { ...note, created: 50 };
    expect(parseBackup(exportText(dated)).entries[0].record).toEqual(dated);
    const invalid = { ...note, created: -1 };
    expect(() => parseBackup(exportText(invalid))).toThrow("结构无效");
    expect(backup.entries[0].transcript).toContain("01:15.000");
    expect(() =>
      parseBackup(
        exportText({
          ...note,
          item: { ...note.item, sourceUrl: "file:///secret" },
        }),
      ),
    ).toThrow("网址无效");
    expect(() => parseBackup(exportText({ ...note, id: "wrong" }))).toThrow(
      "结构无效",
    );
    expect(() => parseBackup('{"version":22,"entries":[]}')).toThrow(
      "JSON 备份",
    );
  });
  it("retains distinct source tags in backups and rejects invalid tag arrays", () => {
    const tags = [" 王氏瓦片 ", "Tiled", "tiled", "鱼".repeat(80)];
    const backup = parseBackup(exportText({ ...note, tags }));
    expect(backup.entries[0].record.tags).toEqual([
      "王氏瓦片",
      "Tiled",
      "鱼".repeat(80),
    ]);
    for (const invalid of [
      "瓦片",
      null,
      [" "],
      [123],
      ["鱼".repeat(81)],
      Array(31).fill("鱼"),
    ]) {
      expect(() => parseBackup(exportText({ ...note, tags: invalid }))).toThrow(
        "视频标签",
      );
    }
  });
  it("matches combined terms across note fields, including tools and source", () => {
    const other = {
      ...note,
      origin: "local" as const,
      updated: 500,
      item: { ...note.item, title: "地图", tools: [] },
    };
    expect(searchShelf([note, other], "B 站 Tiled")).toEqual([note]);
    expect(searchShelf([note, other], "地图编辑器 瓦片")).toEqual([note]);
    expect(searchShelf([note, other], "")).toEqual([other, note]);
  });
});
