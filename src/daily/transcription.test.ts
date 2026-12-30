import { invoke } from "@tauri-apps/api/core";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  blank,
  emptyMaterials,
  locator,
  type Library,
  type Materials,
  type Video,
} from "./domain";
import {
  activateTranscript,
  processVideo,
  snapshot,
  startDailyMonitor,
  transcribeVideo,
} from "./engine";
import { persist, readLibrary, readMaterials } from "./storage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../api", () => ({ desktop: true }));
vi.mock("./storage", () => ({
  readLibrary: vi.fn(),
  readMaterials: vi.fn(),
  persist: vi.fn(),
}));

const video: Video = {
  ...locator("https://www.bilibili.com/video/BV1xx411c7mD?p=2"),
  title: "已授权的视频",
  author: "作者",
  views: 200,
  duration: "05:00",
  publishedAt: 1,
  cover: "",
  seen: 2,
  keywords: [],
  noteId: "existing",
  hasData: true,
  short: "旧总结",
  revision: 2,
};
const original: Materials = {
  ...emptyMaterials(),
  source: "字幕",
  transcript: "原始字幕",
  description: "原简介",
  comments: [{ manual: true, text: "保留的评论", likes: 0 }],
  frames: [{ seconds: 20, src: "frame" }],
  warnings: ["字幕 · 缺失", "部分截图不可用"],
  digest: {
    short: video.short!,
    long: "正文",
    model: "test",
    prompts: [],
    links: [],
  },
  generatedAt: 5,
};
const speech = "1\r\n00:00:01,000 --> 00:00:03,500\r\n  本地转录文字。\r\n";
let library: Library;
let data: Materials;
const current = () => library.videos[0];
const commands = () => vi.mocked(invoke).mock.calls.map(([name]) => name);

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
  library = structuredClone({ ...blank, videos: [video] });
  data = structuredClone(original);
  vi.mocked(readLibrary).mockImplementation(async () =>
    structuredClone(library),
  );
  vi.mocked(readMaterials).mockImplementation(async () =>
    structuredClone(data),
  );
  vi.mocked(persist).mockImplementation(async (db, id, materials) => {
    library = structuredClone(db);
    if (id && materials) data = structuredClone(materials);
  });
});

it("transcribes a local file for the exact BV part and switches back without another command", async () => {
  vi.mocked(invoke).mockResolvedValue({ transcript: speech, warning: "" });
  expect(await transcribeVideo(video, "C:/clip.mp4")).toBe(true);
  expect(invoke).toHaveBeenCalledWith("transcribe_video", {
    url: video.url,
    localPath: "C:/clip.mp4",
    rightsConfirmed: true,
  });
  expect(current()).toEqual({
    ...video,
    collected: true,
    short: undefined,
    revision: 3,
  });
  expect(data).toMatchObject({
    source: "本地转录",
    transcript: speech,
    transcriptHistory: [
      { source: original.source, transcript: original.transcript },
    ],
    frames: original.frames,
    comments: original.comments,
    description: original.description,
    warnings: ["部分截图不可用"],
  });
  expect(data.digest).toBeUndefined();
  expect(data.generatedAt).toBeUndefined();
  expect(await activateTranscript(current(), 0)).toBe(true);
  expect(data).toMatchObject({
    source: original.source,
    transcript: original.transcript,
    transcriptHistory: [{ source: "本地转录", transcript: speech }],
  });
  expect(await activateTranscript(current(), 0)).toBe(true);
  expect(data.transcript).toBe(speech);
  expect(commands()).toEqual(["transcribe_video"]);
});

it("accepts an authorized local file without a URL, keeping the path out of stored data", async () => {
  const path = "C:/授权资料/访谈.mp4";
  library.videos = [{ ...video, id: "manual", bvid: "", url: "" }];
  data = emptyMaterials();
  vi.mocked(invoke).mockResolvedValue({
    transcript: speech,
    warning: "音量较小",
  });
  expect(await transcribeVideo(current(), path)).toBe(true);
  expect(invoke).toHaveBeenCalledWith("transcribe_video", {
    url: "",
    localPath: path,
    rightsConfirmed: true,
  });
  expect(commands()).toEqual(["transcribe_video"]);
  expect(data.transcriptHistory).toBeUndefined();
  expect(data.warnings).toEqual(["本地转录 · 音量较小"]);
  expect(JSON.stringify([library, data])).not.toContain(path);
});

it("keeps all distinct versions and preserves a still-current summary on an identical retry", async () => {
  data.source = "手动导入";
  const second = speech.replace("本地转录文字", "修正后");
  vi.mocked(invoke)
    .mockResolvedValueOnce({ transcript: speech, warning: "" })
    .mockResolvedValueOnce({ transcript: second, warning: "" })
    .mockResolvedValueOnce({ transcript: second, warning: "" });
  await transcribeVideo(current(), "C:/clip.mp4");
  await transcribeVideo(current(), "C:/clip.mp4");
  data.digest = original.digest;
  data.generatedAt = 9;
  await transcribeVideo(current(), "C:/clip.mp4");
  expect(data.digest).toEqual(original.digest);
  expect(data.generatedAt).toBe(9);
  expect(data.transcriptHistory).toEqual([
    { source: "本地转录", transcript: speech },
    { source: "手动导入", transcript: original.transcript },
  ]);
  expect(await activateTranscript(current(), 1)).toBe(true);
  expect(data.transcriptHistory?.map((entry) => entry.transcript)).toEqual([
    second,
    speech,
  ]);
  expect(data.transcript).toBe(original.transcript);
  expect(data.digest).toBeUndefined();
});

it("leaves all materials intact after a failed or empty recognition and permits a retry", async () => {
  vi.mocked(invoke)
    .mockRejectedValueOnce(new Error("读取音轨失败"))
    .mockResolvedValueOnce({ transcript: "  ", warning: "无语音" })
    .mockResolvedValueOnce({ transcript: "没有时间轴", warning: "" })
    .mockResolvedValueOnce({
      transcript: "1\n00:00:00,000 --> 00:00:02,000\n  ",
      warning: "",
    })
    .mockResolvedValueOnce({ transcript: speech, warning: "" });
  for (const reason of ["读取音轨失败", "无语音", "时间轴", "时间轴"]) {
    expect(await transcribeVideo(video, "C:/clip.mp4")).toBe(false);
    expect(snapshot().error).toContain(reason);
    expect(snapshot().progress).toBe("");
    expect(data).toEqual(original);
    expect(persist).not.toHaveBeenCalled();
  }
  expect(await transcribeVideo(video, "C:/clip.mp4")).toBe(true);
  expect(snapshot().error).toBe("");
  expect(data.transcript).toBe(speech);
});

it("rejects stale revisions, missing input and concurrent writes without replacing text", async () => {
  expect(await transcribeVideo({ ...video, revision: 1 }, null)).toBe(false);
  expect(await transcribeVideo(video, " ")).toBe(false);
  expect(await activateTranscript(video, 0)).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValue({ transcript: speech, warning: "" });
  const first = transcribeVideo(video, "C:/clip.mp4");
  expect(await transcribeVideo(video, "C:/clip.mp4")).toBe(false);
  expect(await first).toBe(true);
  expect(await activateTranscript(video, 0)).toBe(false);
  expect(data.transcript).toBe(speech);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("respects the cross-window writer lock before reading or transcribing", async () => {
  const request = vi.fn((_name, _options, task) => task(null));
  vi.stubGlobal("navigator", { locks: { request } });
  try {
    expect(await transcribeVideo(video, "C:/clip.mp4")).toBe(false);
    expect(snapshot().error).toContain("另一个 FishShow 窗口");
    expect(readMaterials).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  } finally {
    vi.stubGlobal("navigator", {});
  }
});

it("refreshes context and frames without overwriting the selected local transcription", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ transcript: speech, warning: "" })
    .mockResolvedValueOnce({ description: "新简介", comments: [], warning: "" })
    .mockResolvedValueOnce({ transcript: "其他转录", warning: "", frames: [] });
  await transcribeVideo(video, "C:/clip.mp4");
  expect(await processVideo(video.id, { fetch: true })).toBe(true);
  expect(commands()).toEqual([
    "transcribe_video",
    "read_bili_context",
    "video_media",
  ]);
  expect(invoke).toHaveBeenLastCalledWith(
    "video_media",
    expect.objectContaining({ transcribe: false }),
  );
  expect(data.description).toBe("新简介");
  expect(data.transcript).toBe(speech);
  expect(data.transcriptHistory?.[0].transcript).toBe(original.transcript);
});

it("keeps a pin's text intact for summaries and invalidates the summary when it is unpinned", async () => {
  const text = "  视频补充\n  第二行";
  data.transcriptPinned = true;
  data.comments.unshift({ text, likes: 1 });
  const context = (pinned: boolean) => ({
    description: data.description,
    comments: [{ text, likes: 1, pinned }],
    warning: "",
  });
  const media = { transcript: "", frames: [], warning: "" };
  vi.mocked(invoke)
    .mockResolvedValueOnce(context(true))
    .mockResolvedValueOnce(media)
    .mockResolvedValueOnce(original.digest)
    .mockResolvedValueOnce(context(false))
    .mockResolvedValueOnce(media);
  expect(await processVideo(video.id, { fetch: true, revision: 1 })).toBe(true);
  expect(invoke).toHaveBeenCalledWith(
    "summarize_video",
    expect.objectContaining({
      comments: [{ text, pinned: true }, "保留的评论"],
    }),
  );
  expect(data.digest).toEqual(original.digest);
  expect(await processVideo(video.id, { fetch: true })).toBe(true);
  expect(data.digest).toBeUndefined();
  expect(data.comments).toEqual([
    { text, likes: 1, pinned: false },
    ...original.comments,
  ]);
});

it("keeps automatic collection subtitle-first, with speech recognition only as fallback", async () => {
  data = emptyMaterials();
  const context = { description: "", comments: [], warning: "" };
  const media = { transcript: speech, warning: "", frames: [] };
  vi.mocked(invoke)
    .mockResolvedValueOnce(context)
    .mockResolvedValueOnce({
      title: "视频",
      sourceUrl: video.url,
      transcript: "站内字幕",
    })
    .mockResolvedValueOnce(media)
    .mockResolvedValueOnce(context)
    .mockResolvedValueOnce({
      title: "视频",
      sourceUrl: video.url,
      transcript: "",
      missing: true,
    })
    .mockResolvedValueOnce(media);
  await processVideo(video.id, { fetch: true });
  expect(invoke).toHaveBeenLastCalledWith(
    "video_media",
    expect.objectContaining({ transcribe: false }),
  );
  expect(data.transcript).toBe("站内字幕");
  data = emptyMaterials();
  await processVideo(video.id, { fetch: true });
  expect(invoke).toHaveBeenLastCalledWith(
    "video_media",
    expect.objectContaining({ transcribe: true }),
  );
  expect(data.transcript).toBe(speech);
  expect(data.source).toBe("本地转录");
});

it("keeps existing subtitles without downloading the audio", async () => {
  expect(await transcribeVideo(video, null)).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it.each([
  ["https://www.bilibili.com/video/" + video.bvid, true],
  ["https://www.bilibili.com/video/BV1xx411c7mE?p=2", false],
  ["", false],
])(
  "rejects unrelated subtitles or missing-track replies for %s without writing or starting recognition",
  async (sourceUrl, missing) => {
    vi.mocked(invoke).mockResolvedValue({
      sourceUrl,
      title: "错误视频",
      transcript: missing ? "" : "错误字幕",
      missing,
    });
    expect(await transcribeVideo(video, null, undefined, true)).toBe(false);
    expect(snapshot().error).toContain("分 P 不一致");
    expect(commands()).toEqual(["read_bili_subtitles"]);
    expect(persist).not.toHaveBeenCalled();
    expect(data).toEqual(original);
  },
);

it("aborts collection before media or AI on a different part's subtitle response", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ description: "新简介", comments: [], warning: "" })
    .mockResolvedValueOnce({
      title: "其他分 P",
      sourceUrl: video.bvid,
      transcript: "错误字幕",
    });
  expect(await processVideo(video.id, { fetch: true, revision: 1 })).toBe(
    false,
  );
  expect(commands()).toEqual(["read_bili_context", "read_bili_subtitles"]);
  expect(persist).not.toHaveBeenCalled();
  expect(data).toEqual(original);
});

it("does not transcribe when the subtitle service failed", async () => {
  data = emptyMaterials();
  vi.mocked(invoke)
    .mockResolvedValueOnce({ description: "", comments: [], warning: "" })
    .mockRejectedValueOnce(new Error("连接超时"))
    .mockResolvedValueOnce({ frames: [], transcript: "", warning: "" });
  await processVideo(video.id, { fetch: true });
  expect(invoke).toHaveBeenLastCalledWith(
    "video_media",
    expect.objectContaining({ transcribe: false }),
  );
  expect(data.warnings).toContain("字幕 · 连接超时");
});

it("rejects an inconsistent local part link before any network or storage write", async () => {
  library.videos[0].url = locator(video.bvid).url;
  expect(await processVideo(video.id, { fetch: true })).toBe(false);
  expect(await transcribeVideo(current(), null, undefined, true)).toBe(false);
  expect(snapshot().error).toContain("分 P 与链接不一致");
  expect(invoke).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it("does not send old text to the model after a native track mismatch", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ description: "", comments: [], warning: "" })
    .mockRejectedValueOnce("AI 字幕地址指向其他视频或分 P，已停止读取。");
  expect(await processVideo(video.id, { fetch: true, revision: 1 })).toBe(
    false,
  );
  expect(commands()).toEqual(["read_bili_context", "read_bili_subtitles"]);
  expect(persist).not.toHaveBeenCalled();
});
