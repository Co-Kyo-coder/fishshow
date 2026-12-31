import { invoke } from "@tauri-apps/api/core";
import { locator, videoTarget } from "./daily/domain";
import { readMaterials, readLibrary } from "./daily/storage";
import { listReadings, readTranscript, transcriptExcerpts } from "./reading";
import { findVideoNote } from "./daily/notes";

export type BiliSubtitle = {
  title: string;
  sourceUrl: string;
  transcript: string;
  tags?: string[];
  missing?: boolean;
  transcribed?: boolean;
};
export type SpeechOptions = { language: string; model: string };
export type MediaStatus = {
  ffmpeg: boolean;
  whisper: boolean;
  encoder?: boolean;
  probe?: boolean;
  whisperCli?: boolean;
  ffmpegOverride?: boolean;
  models?: string[];
  defaultModel?: string;
};
export const modelNames: Record<string, string> = {
  turbo: "Whisper Turbo · 多语言",
  base: "Whisper Base · 轻量",
  custom: "自定义 Whisper 模型",
};
type Request = {
  url: string;
  rightsConfirmed: boolean;
  sessdata: string | null;
  expectedUserId?: string;
};

export async function recognize(
  input: {
    url: string;
    localPath: string | null;
    rightsConfirmed: boolean;
    expectedUserId?: string;
    sessdata?: string;
  },
  options?: SpeechOptions,
) {
  const result = await invoke<{
    transcript: string;
    warning: string;
    embedded?: boolean;
  }>("transcribe_video", { ...input, ...options });
  if (
    !result.transcript?.trim() ||
    !transcriptExcerpts(result.transcript).some((p) => p.time && p.text.trim())
  )
    throw Error(result.warning || "未识别到带时间轴的语音，请检查音轨后重试。");
  return result;
}

export class SubtitleMismatchError extends Error {
  constructor() {
    super("字幕来源与所选视频或分 P 不一致，已拒绝这次结果。");
  }
}

// Check the result before interpreting even an empty track: a different
// video's "missing" reply cannot authorize speech fallback for this video.
export async function fetchBiliSubtitle(args: Request) {
  const target = locator(args.url);
  const result = await invoke<BiliSubtitle>("read_bili_subtitles", args);
  let returned;
  try {
    returned = locator(result.sourceUrl);
  } catch {
    throw new SubtitleMismatchError();
  }
  if (returned.id !== target.id) throw new SubtitleMismatchError();
  return { ...result, sourceUrl: target.url };
}

async function cachedBiliText(
  args: Request,
): Promise<BiliSubtitle | undefined> {
  const target = locator(args.url);
  const saved = await readMaterials(target.id);
  if (saved.transcript.trim()) {
    const header = (await readLibrary()).videos.find((v) => v.id === target.id);
    if (header) videoTarget(header);
    return {
      title: header?.title || target.id,
      sourceUrl: target.url,
      transcript: saved.transcript,
      tags: header?.tags,
      transcribed: saved.source === "本地转录",
    };
  }
  // Repeated single-link imports can refer to a note created before its
  // material header existed. Batch readers already checked the note index.
  if (args.expectedUserId === undefined) {
    const note = findVideoNote(target, await listReadings());
    const transcript = note && (await readTranscript(note.id));
    if (note && transcript?.trim()) {
      return {
        title: note.item.title,
        sourceUrl: target.url,
        transcript,
        tags: note.tags,
      };
    }
  }
}

// Only an explicit refresh bypasses both the materials and note caches.
export async function readBiliText(
  { refresh, ...args }: Request & { refresh?: boolean },
  options?: SpeechOptions,
  canContinue?: () => Promise<boolean>,
  onSpeech?: () => void,
): Promise<BiliSubtitle> {
  if (!args.rightsConfirmed) throw Error("请先确认有权读取此视频。");
  if (!refresh) {
    const saved = await cachedBiliText(args);
    if (saved) return saved;
  }
  if (canContinue && !(await canContinue())) throw Error("已停止读取。");
  const result = await fetchBiliSubtitle(args);
  if (result.transcript?.trim()) return result;
  if (result.missing !== true) throw Error("字幕响应异常，请重试。");
  if (canContinue && !(await canContinue())) throw Error("已停止读取。");
  onSpeech?.();
  const { transcript } = await recognize(
    {
      url: result.sourceUrl,
      localPath: null,
      rightsConfirmed: true,
      ...(args.expectedUserId !== undefined
        ? { expectedUserId: args.expectedUserId }
        : {}),
      ...(args.sessdata ? { sessdata: args.sessdata } : {}),
    },
    options,
  );
  return { ...result, missing: false, transcribed: true, transcript };
}
