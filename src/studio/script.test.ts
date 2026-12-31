import { describe, expect, it } from "vitest";
import { captions, draft, issue, perFrame, schedule, shorten } from "./script";

const sources = [
  { title: "日出", author: "甲", content: "清晨的山顶。" },
  { title: "港口", author: "乙", content: "归港的船。" },
];
const scenes = draft("海岛快报", sources);
describe("拍视频", () => {
  it("模板保留全部视频、开场和结束语，拒绝缺失和空镜头", () => {
    expect(scenes.map((s) => s.source)).toEqual([0, 1, 2, 0]);
    expect(issue("标题", scenes, 2)).toEqual("");
    expect(
      issue(
        "标题",
        scenes.filter((s) => s.source !== 1),
        2,
      ),
    ).toContain("缺少第 1");
    expect(issue("标题", scenes.slice(1), 2)).toContain("开场");
    expect(
      issue("标题", [{ ...scenes[0], text: " " }, ...scenes.slice(1)], 2),
    ).toContain("台词");
  });
  it("按字切分字幕，保留中文标点和非 BMP 字符", () => {
    const text =
      "让我们从海湾出发，沿着海岸边的小路一直走到灯塔，看看今天的落日。🌅";
    const lines = captions(text);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map((l) => l.line).join("")).toBe(text);
    expect(lines.at(-1)?.end).toBe(1);
    expect(shorten("🌅".repeat(3) + "海", 3)).toBe("🌅🌅…");
  });
  it("配音按实际帧长对齐，保留首尾静音和相邻分镜的间隔", () => {
    const lines = scenes.slice(0, 2);
    const parts = [
      new Float32Array(perFrame * 13 + 1).fill(0.25),
      new Float32Array(perFrame * 10).fill(-1),
    ];
    const film = schedule(lines, 1, parts);
    expect(film.cues.map((c) => [c.start, c.frames])).toEqual([
      [0, 18],
      [18, 14],
    ]);
    expect(film.audio?.length).toBe(film.frames * perFrame);
    expect(film.audio?.[0]).toBe(0);
    expect(film.audio?.[perFrame]).toBe(8192);
    expect(film.audio?.[perFrame * 18]).toBe(0);
    expect(film.audio?.[perFrame * 19]).toBe(-32767);
    expect(film.audio?.at(-1)).toBe(0);
    expect(schedule(lines, 1.2).frames).toBeLessThan(
      schedule(lines, 0.8).frames,
    );
  });
});
