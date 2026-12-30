import { expect, it } from "vitest";
import {
  blank,
  emptyMaterials,
  isDue,
  libraryBvids,
  localDay,
  locator,
  parseKeywords,
  rankCandidates,
  applyRanking,
  type Hit,
} from "./domain";
import { reportHtml } from "./export";

it("关键词去重时保留短语，单个视频可命中多词", () => {
  expect(parseKeywords("DeepSeek，deepseek\n  AI    应用；编程")).toEqual([
    "DeepSeek",
    "AI 应用",
    "编程",
  ]);
  expect(() => parseKeywords("x".repeat(81))).toThrow();
  expect(() => parseKeywords("1,2,3,4,5,6,7,8,9")).toThrow();
  const now = 1700000000000;
  const video: Hit = {
    bvid: "BV1xx411c7mD",
    title: "abc",
    views: 5000,
    author: "a",
    publishedAt: now / 1000 - 10,
    duration: "",
    cover: "",
  };
  const high = { ...video, bvid: "BV1xx411c7mE", views: 10100 };
  const candidates = rankCandidates(
    { ...blank, prefs: { ...blank.prefs, minViews: 5000 } },
    [
      {
        keyword: "a",
        hits: [
          video,
          { ...video, bvid: "BV1xx411c7mA", views: 4999 },
          high,
          { ...high, bvid: "BV1xx411c7mB", publishedAt: now / 1000 - 86401 },
        ],
      },
      { keyword: "b", hits: [video, video] },
    ],
    now,
  );
  const results = applyRanking(blank, candidates, now);
  expect(results.latest).toEqual([high.bvid, video.bvid]);
  expect(results.videos[1].keywords).toEqual(["a", "b"]);
  results.videos[1].hasData = true;
  const later = applyRanking({ ...blank, ...results }, [], now + 15 * 86400000);
  expect(later.latest).toEqual([]);
  expect(later.videos.map((v) => v.id)).toEqual([video.bvid]);
});
it("每个关键词先排除已有分 P、历史视频和笔记，再计入新视频上限", () => {
  const now = 1700000000000;
  const hit = (suffix: string, views: number): Hit => ({
    bvid: "BV1xx411c7m" + suffix,
    title: suffix,
    author: "",
    views,
    publishedAt: now / 1000 - 10,
    duration: "",
    cover: "",
  });
  const history = ["A", "B"].map((suffix) => ({
    ...hit(suffix, 20),
    ...locator(
      "https://www.bilibili.com/video/BV1xx411c7m" +
        suffix +
        (suffix === "B" ? "?p=2" : ""),
    ),
    seen: now - 1000,
    keywords: ["旧"],
  }));
  const db = { ...blank, videos: history, prefs: { ...blank.prefs, limit: 1 } };
  const known = libraryBvids(history, [
    "https://m.bilibili.com/video/BV1xx411c7mC/?p=3",
    "https://example.org/video/BV1xx411c7mD",
    "",
  ]);
  const hits = ["A", "B", "C", "D", "E"].map((s, i) => hit(s, 100 - i));
  const groups = ["AI", "教程"].map((keyword) => ({ keyword, hits }));
  const top = rankCandidates(db, groups, now, known);
  expect(top.map((v) => v.bvid)).toEqual([hits[3].bvid]);
  expect(top[0].keywords).toEqual(["AI", "教程"]);
  expect(applyRanking(db, top, now).videos.slice(1)).toEqual(history);
  expect(rankCandidates(db, groups, now)[0].bvid).toBe(hits[2].bvid);
});

it("使用本地日历日决定到点补查与次日刷新", () => {
  const date = new Date(2026, 11, 31, 23, 59);
  const db = {
    ...blank,
    prefs: { ...blank.prefs, keywords: ["AI"], daily: true, hour: 9 },
  };
  expect(localDay(date)).toBe("2026-12-31");
  expect(isDue(db, date)).toBe(true);
  db.scheduled = localDay(date);
  expect(isDue(db, date)).toBe(false);
  expect(isDue(db, new Date(2027, 0, 1, 8, 59))).toBe(false);
  expect(isDue(db, new Date(2027, 0, 1, 9, 0))).toBe(true);
});
it("仅接受指定视频链接和分 P，图文导出保留原文和截图并转义外部内容", () => {
  const location = locator(
    "https://m.bilibili.com/video/BV1xx411c7mD/?p=2&from=xxx",
  );
  expect(location.url).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=2");
  expect(() => locator("https://evil.test/video/BV1xx411c7mD")).toThrow();
  for (const p of ["2e1", "0x2", "2.0", "1&p=2"])
    expect(() =>
      locator("https://www.bilibili.com/video/BV1xx411c7mD?p=" + p),
    ).toThrow();
  const html = reportHtml(
    {
      ...location,
      title: "<script>x</script>",
      views: 0,
      keywords: [],
      seen: 1,
      publishedAt: 0,
      duration: "",
      cover: "",
      author: "",
    },
    {
      ...emptyMaterials(),
      frames: [{ seconds: 65, src: "data:image/jpeg;base64,AAAA" }],
      comments: [
        { text: "旧版评论", likes: 300 },
        { text: "置顶原文\n  <script>", likes: 0, pinned: true },
      ],
      digest: {
        short: "摘要",
        long: "提示词：\n  a & b</pre>",
        links: [],
        prompts: [],
        model: "demo",
      },
    },
  );
  expect(html).toContain("  a &amp; b&lt;/pre&gt;");
  expect(html).toContain(
    "<h2>置顶评论</h2><pre>置顶原文\n  &lt;script&gt;</pre>",
  );
  expect(html).toContain("<h2>评论</h2><pre>旧版评论</pre>");
  expect(html.match(/置顶原文/g)).toHaveLength(1);
  expect(html).toContain("01:05");
  expect(html).not.toContain("<script>");
});
