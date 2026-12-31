import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { emptyMaterials, locator, type Materials, type Video } from "./domain";
import {
  cueSeconds,
  manualSeconds,
  screenLinks,
  type VisionSettings,
} from "./recognition";
import { recognizeScreens } from "./screenReader";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const video: Video = {
  ...locator("https://www.bilibili.com/video/BV1xx411c7mD?p=3"),
  title: "测试",
  author: "",
  views: 0,
  duration: "05:45",
  cover: "",
  seen: 1,
  publishedAt: 0,
  keywords: [],
};
const first = { seconds: 2, src: "data:image/jpeg;base64,/9j/AA==" };
const second = { seconds: 13, src: "data:image/jpeg;base64,/9j/AQ==" };
let material: Materials;
let settings: VisionSettings;
const quick = () =>
  recognizeScreens(video, material, { kind: "quick" }, vi.fn());
const calls = (cmd: string) =>
  vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd);

beforeEach(() => {
  vi.resetAllMocks();
  material = { ...emptyMaterials(), frames: [first, second, first] };
  settings = {
    mode: "local",
    model: "vision",
    endpoint: "https://example.org/v1",
    configured: true,
    revision: 3,
  };
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "get_vision_settings") return settings;
    if (cmd === "capture_recognition_frames")
      return { frames: [second], warnings: [] };
    if (cmd === "screen_ocr")
      return (args as { image: string }).image === first.src
        ? "网址 https://example.org/docs"
        : "提取码 Ab12";
    if (cmd === "recognize_image") return "https://example.org/ByAI";
    throw Error(cmd);
  });
});

it("reads exact SRT, VTT, bracketed and plain cues, clustering nearby hints and preferring explicit ones", () => {
  const text =
    "WEBVTT\n\n00:01.000 --> 00:02.000\n开源\n\n1\n00:00:22,600 --> 00:00:24,000\n网址在屏幕上\n\n[00:24] 这个二维码\n01:01 这个地址\n02:20 网站链接";
  expect(cueSeconds(text)).toEqual([17, 20, 22, 24, 27, 56, 59, 61, 63, 66]);
  expect(cueSeconds("没有时间的链接")).toEqual([]);
  expect(cueSeconds("0:01 看屏幕")).toEqual([0, 1, 3, 6]);
  expect(cueSeconds("01:02:03.000 --> 01:02:04.000\nQR code")).toContain(3723);
});

it("validates manual ranges, includes the end, and accepts a precise single timestamp", () => {
  expect(manualSeconds("01:00:45.125", "")).toEqual([3645.125]);
  expect(manualSeconds("01:25", "88")).toEqual([85, 87, 88]);
  expect(manualSeconds("1", "31")).toHaveLength(16);
  for (const value of ["", "1e4", "-1", "1:60", "Infinity", "00:66:00"])
    expect(() => manualSeconds(value, "")).toThrow();
  expect(() => manualSeconds("12", "10")).toThrow();
  expect(() => manualSeconds("0", "31")).toThrow();
});

it("keeps the observed URL spelling and omits account credentials, e-mails and non-web schemes", () => {
  expect(
    screenLinks({
      text: "网址：https://example.org/aB?X=1&y=2#sig。github.com/User/Repo\nwww.test.cn/download,\nme@example.org ftp://demo.com https://user:pass@example.org",
      qr: ["https://example.org/aB?X=1&y=2#sig", "WIFI:T:WPA;S:test;"],
    }),
  ).toEqual([
    "https://example.org/aB?X=1&y=2#sig",
    "github.com/User/Repo",
    "www.test.cn/download",
  ]);
});

it("reuses exact images and the scan after reload, recomputes on new cue, keeps part and local path separate", async () => {
  material.transcript = "01:20 屏幕上的网址";
  material.recognition = await quick();
  expect(material.recognition?.quick?.count).toBe(2);
  expect(calls("screen_ocr")).toHaveLength(2);
  expect(calls("recognize_image")).toHaveLength(0);
  expect(calls("capture_recognition_frames")[0][1]).toEqual({
    source: video.url,
    rightsConfirmed: true,
    seconds: [75, 78, 80, 82, 85],
  });
  material = structuredClone(material);
  expect(await quick()).toBeUndefined();
  expect(calls("capture_recognition_frames")).toHaveLength(1);
  material.transcript = "02:05 提取码";
  const localPath = "C:/授权视频/本地.mp4";
  const next = await recognizeScreens(
    video,
    material,
    { kind: "quick" },
    vi.fn(),
    { localPath },
  );
  expect(calls("capture_recognition_frames")[1][1]).toMatchObject({
    source: localPath,
  });
  expect(JSON.stringify(next)).not.toContain(localPath);
});

it("manual configuration never sends images automatically or after cancellation", async () => {
  settings.mode = "manual";
  material.recognition = await quick();
  expect(calls("recognize_image")).toHaveLength(0);
  const action = { kind: "frame" as const, frame: first };
  const ask = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(
    await recognizeScreens(video, material, action, vi.fn(), { ask }),
  ).toBeUndefined();
  expect(calls("recognize_image")).toHaveLength(0);
  const next = await recognizeScreens(video, material, action, vi.fn(), {
    ask,
  });
  expect(next?.items[0].model).toBe("vision");
  expect(calls("recognize_image")[0][1]).toEqual({
    image: first.src,
    expectedRevision: 3,
    manualConfirmed: true,
  });
});

it("prefers an explicitly selected local clip even for a Bilibili entry and forgets its path", async () => {
  const localPath = "C:/本机视频/测试.mp4";
  const next = await recognizeScreens(
    video,
    material,
    { kind: "time", seconds: [13], localPath },
    vi.fn(),
    { ask: async () => true },
  );
  expect(calls("capture_recognition_frames")[0][1]).toEqual({
    source: localPath,
    seconds: [13],
    rightsConfirmed: true,
  });
  expect(next?.items[0].seconds).toBe(13);
  expect(JSON.stringify(next)).not.toContain(localPath);
});

it("continues with stored stills if targeted capture fails, and stops paid requests when cancelled", async () => {
  material.transcript = "01:20 屏幕上的网址";
  vi.mocked(invoke)
    .mockResolvedValueOnce(settings)
    .mockRejectedValueOnce("暂时限制媒体访问");
  const next = await quick();
  expect(next?.quick?.warnings.join("")).toContain("暂时限制");
  expect(next?.items).toHaveLength(2);
  settings.mode = "auto";
  await recognizeScreens(video, material, { kind: "quick" }, vi.fn(), {
    stopped: () => calls("recognize_image").length > 0,
  });
  expect(calls("recognize_image")).toHaveLength(1);
});

it("auto mode binds calls to the saved revision, deduplicates and falls back once on failure", async () => {
  settings.mode = "auto";
  material.recognition = await quick();
  expect(calls("recognize_image")).toHaveLength(2);
  expect(calls("recognize_image")[0][1]).toEqual({
    image: first.src,
    expectedRevision: 3,
    manualConfirmed: false,
  });
  expect(material.recognition?.items).toHaveLength(1);
  expect(await quick()).toBeUndefined();
  settings.revision++;
  vi.mocked(invoke)
    .mockResolvedValueOnce(settings)
    .mockRejectedValueOnce("接口限流");
  const fallback = await quick();
  expect(calls("recognize_image")).toHaveLength(3);
  expect(calls("screen_ocr")).toHaveLength(2);
  expect(fallback?.quick?.warnings.join("")).toContain("接口限流");
  expect(fallback?.items.some((item) => item.text.includes("Ab12"))).toBe(true);
});

it("preserves corrected text and manual records across a rescan, and does not re-create a deleted result on a cache hit", async () => {
  const initial = (await quick())!;
  material.recognition = initial;
  const id = initial.items[0].id;
  material.recognition = await recognizeScreens(
    video,
    material,
    { kind: "correct", id, text: "核实过的文字" },
    vi.fn(),
  );
  material.recognition = await recognizeScreens(
    video,
    material,
    { kind: "quick" },
    vi.fn(),
    { ask: async () => true },
  );
  expect(
    material.recognition?.items.find((item) => item.id === id),
  ).toMatchObject({ text: "核实过的文字", corrected: true });
  expect(material.recognition?.items).toHaveLength(2);
  material.recognition = await recognizeScreens(
    video,
    material,
    { kind: "remove", id },
    vi.fn(),
  );
  expect(material.recognition?.items).toHaveLength(1);
  expect(await quick()).toBeUndefined();
});
