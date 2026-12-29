import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../api";
import { readTranscript, readingError } from "../reading";
import {
  fetchBiliSubtitle,
  readBiliText,
  recognize,
  SubtitleMismatchError,
  type SpeechOptions,
} from "../biliText";
import { captureMedia } from "../mediaFrames";
import {
  blank,
  emptyMaterials,
  locator,
  videoTarget,
  isDue,
  localDay,
  ranking,
  type Digest,
  type Hit,
  type Library,
  type Materials,
  type Preferences,
  type TranscriptVersion,
  type Video,
} from "./domain";
import {
  deleteEntries,
  persist,
  readLibrary,
  readMaterials,
  type ResolveDeletion,
} from "./storage";
import type { VideoRow } from "./videoIndex";

type Snapshot = {
  queued: boolean;
  db: Library;
  ready: boolean;
  progress: string;
  active: string;
  error: string;
  version: number;
};
let state: Snapshot = {
  queued: false,
  db: blank,
  ready: false,
  progress: "",
  active: "",
  error: "",
  version: 0,
};
const listeners = new Set<() => void>();
export const snapshot = () => state;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function update(patch: Partial<Snapshot>) {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
}
export function dismissError() {
  update({ error: "" });
}
let channel: BroadcastChannel | undefined;
async function reload() {
  const db = await readLibrary();
  update({ db, ready: true, version: state.version + 1 });
}
async function commit(db: Library, id?: string, materials?: Materials) {
  await persist(db, id, materials);
  update({ db, version: state.version + 1 });
  channel?.postMessage("changed");
}

// Serialize manual requests, scheduled work and writes across desktop windows.
async function run(
  label: string,
  fn: () => Promise<void>,
  silent = false,
): Promise<boolean> {
  if (state.progress || !state.ready) return false;
  update({ progress: label, active: "", ...(silent ? {} : { error: "" }) });
  try {
    const task = async () => {
      await reload();
      await fn();
      return true;
    };
    if (!navigator.locks) return await task();
    return await navigator.locks.request(
      "fishshow.daily.run",
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          if (!silent)
            throw Error("另一个 FishShow 窗口正在处理视频，请稍后再试。");
          return false;
        }
        return task();
      },
    );
  } catch (error) {
    update({ error: readingError(error) });
    return false;
  } finally {
    update({ progress: "", active: "", queued: false });
  }
}
function current(id: string) {
  const video = state.db.videos.find((v) => v.id === id);
  if (!video) throw Error("这条记录已经被移除。");
  return video;
}
function saveVideo(video: Video, materials: Materials) {
  const row = {
    ...video,
    revision: (video.revision || 0) + 1,
    hasData: true,
    short: materials.digest?.short,
  };
  const db = state.db;
  return commit(
    { ...db, videos: [row, ...db.videos.filter((v) => v.id !== row.id)] },
    row.id,
    materials,
  );
}
export function toggleSaved(id: string) {
  return run("正在保存", async () => {
    const { db } = state;
    await commit({
      ...db,
      videos: db.videos.map((v) =>
        v.id === id ? { ...v, saved: !v.saved } : v,
      ),
    });
  });
}
// Saving a source selection adds only the public video links. Keep the ranked
// list, subscribed keywords and any already collected material unchanged.
export function bookmarkVideos(
  items: readonly { url: string; title: string }[],
) {
  return run("加入本地收藏", async () => {
    const { db } = state;
    const existing = new Map(db.videos.map((video) => [video.id, video]));
    const seen = Date.now();
    const additions: Video[] = [];
    for (const { url, title } of items) {
      const target = locator(url);
      const video = existing.get(target.id);
      if (video) {
        if (!video.saved) existing.set(target.id, { ...video, saved: true });
        continue;
      }
      const entry: Video = {
        ...target,
        title: title || target.id,
        saved: true,
        seen,
        author: "",
        views: 0,
        publishedAt: 0,
        duration: "",
        cover: "",
        keywords: [],
      };
      additions.push(entry);
      existing.set(target.id, entry);
    }
    await commit({
      ...db,
      videos: [
        ...additions,
        ...db.videos.map((video) => existing.get(video.id)!),
      ],
    });
  });
}

export function removeVideo(id: string) {
  return run("正在移除", async () => {
    const { db } = state;
    await commit(
      {
        ...db,
        videos: db.videos.filter((v) => v.id !== id),
        latest: db.latest.filter((key) => key !== id),
      },
      id,
    );
  });
}
export function removeVideoEntries(resolveKeys: ResolveDeletion) {
  return run("正在删除所选视频", async () => {
    const remove = async () => {
      const db = await deleteEntries(resolveKeys);
      update({ db, version: state.version + 1 });
      channel?.postMessage("removed");
    };
    try {
      // A pending source read can otherwise restore a note after deletion.
      if (!navigator.locks) await remove();
      else
        await navigator.locks.request(
          "fishshow-bili-auto-read",
          { ifAvailable: true },
          async (lock) => {
            if (!lock)
              throw Error("正在后台读取视频，请等读取完成或停止后再删除。");
            await remove();
          },
        );
    } finally {
      window.dispatchEvent(new Event("fishshow-readings-changed"));
    }
  });
}

export function savePreferences(prefs: Preferences) {
  return run("保存订阅", async () => {
    const p = state.db.prefs;
    const changed =
      JSON.stringify(p.keywords) !== JSON.stringify(prefs.keywords) ||
      p.hours !== prefs.hours ||
      p.minViews !== prefs.minViews ||
      p.limit !== prefs.limit;
    await commit({
      ...state.db,
      prefs,
      ...(changed ? { latest: [], refreshed: 0, failures: [] } : {}),
    });
    lastAttempt = 0;
  });
}

type Context = Pick<Materials, "description" | "comments"> & {
  warning: string;
};

const restrictedMessage =
  /暂时限制|要求验证|重新扫码登录|未允许本次访问|没有读取该内容的权限|没有权限|无法查看|账号已退出/;
async function collect(
  video: Video,
  data: Materials,
  localPath: string | null = null,
) {
  const { id, url } = video;
  update({
    active: id,
    progress: localPath ? "检查本地字幕和画面" : "读取简介、置顶评论和热门评论",
  });
  const warnings: string[] = [];
  let needsSpeech = Boolean(localPath);
  if (url && !localPath) {
    videoTarget(video);
    try {
      const context = await invoke<Context>("read_bili_context", { url });
      const own = data.manualDescription;
      data.description =
        own && !context.description.includes(own)
          ? [context.description, own].filter(Boolean).join("\n\n")
          : context.description;
      if (!context.warning || context.comments.length)
        data.comments = [
          ...context.comments,
          ...data.comments.filter(
            (c) =>
              c.manual &&
              !context.comments.some((other) => other.text === c.text),
          ),
        ];
      if (context.warning) warnings.push(context.warning);
    } catch (error) {
      warnings.push("简介与评论 · " + readingError(error));
    }
    if (warnings.some((w) => restrictedMessage.test(w))) {
      data.warnings = warnings;
      return video;
    }
    if (
      data.source !== "手动导入" &&
      data.source !== "内嵌字幕" &&
      !(data.transcriptPinned && data.transcript.trim())
    ) {
      update({ progress: "读取视频字幕" });
      try {
        const subtitle = await fetchBiliSubtitle({
          url,
          rightsConfirmed: true,
          sessdata: null,
        });
        if (subtitle.transcript?.trim()) {
          data.transcript = subtitle.transcript;
          data.source = "字幕";
        } else if (subtitle.missing) {
          needsSpeech = true;
        } else throw Error("字幕响应异常，请重试。");
        if (!video.author) video = { ...video, title: subtitle.title };
      } catch (error) {
        const reason = readingError(error);
        // Native identity/time checks reject with a message before the
        // frontend receives a track. Never summarize stale text on that path.
        if (
          error instanceof SubtitleMismatchError ||
          reason.includes("已停止读取")
        )
          throw error;
        warnings.push("字幕 · " + reason);
        if (restrictedMessage.test(reason)) {
          data.warnings = warnings;
          return video;
        }
      }
    }
  }
  if ((url || localPath) && !warnings.some((w) => restrictedMessage.test(w))) {
    const transcribe = needsSpeech && !data.transcript.trim();
    update({
      progress: transcribe ? "提取画面并尝试本地转录" : "提取视频画面",
    });
    try {
      const media = await captureMedia({
        url,
        localPath,
        transcribe,
        rightsConfirmed: true,
      });
      if (media.frames.length) data.frames = media.frames;
      if (media.transcript.trim() && transcribe) {
        data.transcript = media.transcript;
        data.source = media.embedded ? "内嵌字幕" : "本地转录";
      }
      if (media.warning)
        warnings.push(
          !transcribe && !media.frames.length
            ? "画面 · " + media.warning
            : media.warning,
        );
    } catch (error) {
      warnings.push("画面与转录 · " + readingError(error));
    }
  }
  data.warnings = warnings;
  return video;
}
function summaryComments(data: Materials) {
  return data.comments.map(({ text, pinned }) =>
    pinned ? { text, pinned: true } : text,
  );
}
function textOf(m: Materials) {
  return JSON.stringify([m.description, m.transcript, summaryComments(m)]);
}

function editableVideo(video: Video) {
  const latest = current(video.id);
  if (latest.revision !== video.revision || latest.url !== video.url)
    throw Error("素材已在其他窗口更新，请重新打开后再试。");
  return latest;
}

// The active text is the only version used for a future summary. Retain the
// original bytes of each distinct alternative, including its cue timings.
function selectTranscript(data: Materials, next: TranscriptVersion): Materials {
  const updated = { ...data, ...next, transcriptPinned: true };
  if (data.transcript !== next.transcript) {
    const history = (data.transcriptHistory ?? []).filter(
      (entry) =>
        entry.transcript !== next.transcript &&
        entry.transcript !== data.transcript,
    );
    if (data.transcript.trim())
      history.unshift({ source: data.source, transcript: data.transcript });
    if (history.length) updated.transcriptHistory = history;
    else delete updated.transcriptHistory;
    delete updated.digest;
    delete updated.generatedAt;
  }
  return updated;
}

// An existing local file is an explicit choice. Online reads always check
// for usable captions before requesting audio, even without frame collection.
export async function transcribeVideo(
  video: Video,
  localPath: string | null,
  options?: SpeechOptions,
  refresh = false,
): Promise<boolean> {
  return run(
    localPath ? "正在检查内嵌字幕，缺少时转录音轨" : "优先读取 B 站字幕",
    async () => {
      const latest = editableVideo(video);
      if (!desktop) throw Error("请在 FishShow 桌面版中获取字幕。");
      if (localPath === null ? !latest.url : !localPath.trim())
        throw Error("请选择要转录的本地媒体文件。");
      update({ active: latest.id });
      const data = await readMaterials(latest.id);
      if (localPath === null && data.transcript.trim() && !refresh) return;
      let version: TranscriptVersion;
      let warning = "";
      if (localPath !== null) {
        const result = await recognize(
          { url: latest.url, localPath, rightsConfirmed: true },
          options,
        );
        version = {
          transcript: result.transcript,
          source: result.embedded ? "内嵌字幕" : "本地转录",
        };
        warning = result.warning;
      } else {
        const result = await readBiliText(
          {
            url: videoTarget(latest).url,
            rightsConfirmed: true,
            sessdata: null,
            refresh,
          },
          options,
          undefined,
          () => update({ progress: "没有可用字幕，正在本地转录音轨" }),
        );
        version = {
          transcript: result.transcript,
          source: result.transcribed ? "本地转录" : "字幕",
        };
      }
      const updated = selectTranscript(data, version);
      if (version.source === "字幕" && !refresh)
        delete updated.transcriptPinned;
      updated.warnings = data.warnings.filter(
        (message) =>
          !message.startsWith("字幕 · ") && !message.startsWith("本地转录 · "),
      );
      if (warning) updated.warnings.push("本地转录 · " + warning);
      await saveVideo(latest, updated);
    },
  );
}

// A failed frame grab must not force another subtitle, comment or AI request.
export function retryFrames(video: Video) {
  return run("补采视频画面", async () => {
    const latest = editableVideo(video);
    if (!desktop || !latest.url) throw Error("请在桌面版选择 B 站视频。");
    update({ active: latest.id });
    const data = await readMaterials(latest.id);
    if (data.frames.length) return;
    const media = await captureMedia({
      url: videoTarget(latest).url,
      localPath: null,
      transcribe: false,
      rightsConfirmed: true,
    });
    if (!media.frames.length)
      throw Error(media.warning || "这次没有取得画面，已保留原来的资料。");
    // Older releases saved the native frame errors without a category.
    const warnings = data.warnings.filter(
      (w) =>
        !w.startsWith("画面 · ") &&
        !w.startsWith("画面与转录 · ") &&
        !/^(未取得完整媒体|媒体轨道超过|未取得可用的音视频轨道|读取视频时长|未能提取截图)|预览帧/.test(
          w,
        ),
    );
    if (media.warning) warnings.push(media.warning);
    await saveVideo(latest, { ...data, frames: media.frames, warnings });
  });
}

export async function downloadVideo(video: Video): Promise<string | null> {
  let filename: string | null = null;
  await run("下载视频并封装为 MP4", async () => {
    update({ active: video.id });
    if (!desktop || !video.url)
      throw Error("请在桌面版选择可下载的 B 站视频。");
    filename = await invoke<string | null>("download_video", {
      url: video.url,
      rightsConfirmed: true,
    });
  });
  return filename;
}

export async function activateTranscript(
  video: Video,
  index: number,
): Promise<boolean> {
  return run("切换字幕版本", async () => {
    const latest = editableVideo(video);
    const data = await readMaterials(latest.id);
    const selected = data.transcriptHistory?.[index];
    if (!Number.isInteger(index) || !selected?.transcript.trim())
      throw Error("找不到此字幕版本，请重新打开后再试。");
    await saveVideo(latest, selectTranscript(data, selected));
  });
}

async function summarize(
  video: Video,
  data: Materials,
  expectedRevision: number,
  automatic = false,
) {
  if (
    !data.transcript.trim() &&
    (automatic || !(data.description.trim() || data.comments.length))
  ) {
    throw Error(
      automatic
        ? "没有可用字幕，已跳过自动总结。可手动导入逐字稿。"
        : "没有可分析的文字，请补充字幕、简介或评论。",
    );
  }
  update({ progress: "生成长短总结", active: video.id });
  const digest = await invoke<Digest>("summarize_video", {
    title: video.title,
    transcript: data.transcript,
    description: data.description,
    comments: summaryComments(data),
    expectedRevision,
  });
  await saveVideo(current(video.id), {
    ...data,
    digest,
    generatedAt: Date.now(),
  });
}
export function processVideo(
  id: string,
  options: { fetch: boolean; revision?: number; localPath?: string },
) {
  return run("准备视频", async () => {
    let video = current(id);
    const data = await readMaterials(id);
    if (options.fetch) {
      const before = textOf(data);
      video = await collect(video, data, options.localPath);
      if (before !== textOf(data)) {
        delete data.digest;
        delete data.generatedAt;
      }
      await saveVideo(video, data);
    }
    if (options.revision !== undefined)
      await summarize(video, data, options.revision);
  });
}
export function putMaterials(
  video: Video,
  materials: Materials,
  localPath: string | null,
  newEntry: boolean,
) {
  return run("保存素材", async () => {
    const existing = state.db.videos.find((v) => v.id === video.id);
    if (newEntry && existing)
      throw Error("视频已在列表中，请在已有条目中补充素材。");
    if (!newEntry && !existing) throw Error("视频已移除。");
    if (existing && existing.revision !== video.revision)
      throw Error("素材已在其他窗口更新，请重新打开再修改。");
    if (!materials.transcript.trim()) delete materials.transcriptPinned;
    if (localPath) await collect(video, materials, localPath);
    if (
      !newEntry &&
      textOf(materials) !== textOf(await readMaterials(video.id))
    ) {
      delete materials.digest;
      delete materials.generatedAt;
    }
    await saveVideo(existing ?? video, materials);
  });
}

export async function linkLocalNote(
  video: Pick<Video, "id" | "revision">,
  noteId: string,
) {
  const ok = await run("关联本地笔记", async () => {
    const row = current(video.id);
    if (row.revision !== video.revision)
      throw Error("素材已在其他窗口更新，请重新打开再保存。");
    if (row.noteId === noteId) return;
    const { db } = state;
    if (
      row.noteId ||
      db.videos.some(
        (v) =>
          v.id !== row.id && (v.noteId === noteId || v.id === "note:" + noteId),
      )
    )
      throw Error("视频与笔记的关联已变更，请重新打开后再保存。");
    await commit({
      ...db,
      videos: db.videos.map((v) => (v.id === row.id ? { ...v, noteId } : v)),
    });
  });
  if (!ok) throw Error(state.error || "请等待当前采集任务完成。");
}

// Run only for a user action. An existing transcript always takes precedence,
// and filling a missing one preserves the prior digest and all other evidence.
export async function syncVideoMaterials(
  id: string,
  resolve: (videos: Video[]) => Promise<VideoRow>,
): Promise<Video> {
  const ok = await run("读取已保存的字幕", async () => {
    const { db } = state;
    const { video, note, persisted } = await resolve(db.videos);
    if (!note) return;
    const data = await readMaterials(id);
    const transcript = data.transcript.trim()
      ? undefined
      : await readTranscript(note.id);
    if (transcript?.trim()) {
      await saveVideo(video, { ...data, transcript, source: "手动导入" });
    } else if (!persisted) {
      // Some legacy indexes dropped a header before its materials. Recover
      // those as-is instead of treating the material key as unused.
      if (
        data.transcript ||
        data.digest ||
        data.description ||
        data.frames.length ||
        data.comments.length
      )
        await saveVideo(video, data);
      else await commit({ ...db, videos: [video, ...db.videos] });
    }
  });
  if (!ok) throw Error(state.error || "请等待当前采集任务完成。");
  return current(id);
}

let cancelled = false;
export function cancelQueue() {
  cancelled = true;
  update({ progress: "正在完成当前步骤，随后停止" });
}
async function refresh(automatic: boolean) {
  const { db } = state;
  const now = new Date();
  if (automatic && !isDue(db, now)) return;
  const { keywords, hours, limit, autoCount, aiRevision } = db.prefs;
  if (!desktop || !keywords.length) throw Error("请在桌面版设置关键词。");
  cancelled = false;
  update({ queued: true });
  const groups: { keyword: string; hits: Hit[] }[] = [];
  const failures: string[] = [];
  let restricted = false;
  for (const keyword of keywords) {
    if (cancelled) break;
    update({ progress: "正在搜索「" + keyword + "」" });
    try {
      const hits = await invoke<Hit[]>("search_bili_videos", {
        keyword,
        hours,
        limit,
      });
      groups.push({ keyword, hits });
    } catch (error) {
      failures.push(keyword + " · " + readingError(error));
      if (restrictedMessage.test(readingError(error))) {
        restricted = true;
        break;
      }
    }
  }
  if (cancelled) {
    if (automatic) await commit({ ...db, scheduled: localDay(now) });
    return;
  }
  const result = groups.length ? ranking(db, groups, Date.now()) : {};
  // Reserve today's automatic batch before any model request, even across restarts.
  await commit({
    ...db,
    ...result,
    failures,
    scheduled:
      automatic && (groups.length || restricted) ? localDay(now) : db.scheduled,
  });
  if (
    restricted ||
    !automatic ||
    !groups.length ||
    !autoCount ||
    aiRevision === undefined
  )
    return;
  const service = await invoke<{ configured: boolean; revision: number }>(
    "get_ai_settings",
  );
  if (!service.configured || service.revision !== aiRevision) {
    throw Error(
      "AI 服务已变更，自动总结已暂停。请在「视频来源」的关键词订阅中核对并重新保存。",
    );
  }
  const queue = state.db.latest
    .filter((id) => !current(id).hasData)
    .slice(0, autoCount);
  for (const id of queue) {
    if (cancelled) break;
    const data = emptyMaterials();
    const video = await collect(current(id), data);
    await saveVideo(video, data);
    if (cancelled) break;
    if (data.warnings.some((w) => restrictedMessage.test(w))) {
      await commit({
        ...state.db,
        failures: [
          ...state.db.failures,
          "平台暂时限制访问，已停止本次自动采集。",
        ],
      });
      break;
    }
    try {
      await summarize(video, data, aiRevision, true);
    } catch (error) {
      await commit({
        ...state.db,
        failures: [
          ...state.db.failures,
          video.title + " · " + readingError(error),
        ],
      });
    }
  }
}
export const refreshNow = () => run("刷新榜单", () => refresh(false));
let lastAttempt = 0;
export function checkSchedule() {
  if (
    !desktop ||
    !state.ready ||
    state.progress ||
    !isDue(state.db, new Date()) ||
    Date.now() - lastAttempt < 30 * 60000
  )
    return;
  lastAttempt = Date.now();
  return run("每日更新", () => refresh(true), true);
}
export function startDailyMonitor() {
  let live = true;
  const sync = () => {
    if (!state.progress)
      void reload()
        .then(() => {
          if (live) void checkSchedule();
        })
        .catch((e) => update({ error: readingError(e) }));
  };
  channel = new BroadcastChannel("fishshow.daily");
  channel.onmessage = (event) => {
    sync();
    if (event.data === "removed")
      window.dispatchEvent(new Event("fishshow-readings-changed"));
  };
  sync();
  const timer = window.setInterval(checkSchedule, 60000);
  window.addEventListener("online", sync);
  window.addEventListener("focus", sync);
  return () => {
    live = false;
    channel?.close();
    channel = undefined;
    clearInterval(timer);
    window.removeEventListener("online", sync);
    window.removeEventListener("focus", sync);
  };
}
