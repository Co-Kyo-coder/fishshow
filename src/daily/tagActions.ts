import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../api";
import { readTranscript } from "../reading";
import { videoTarget, type Video } from "./domain";
import { editVideoTags } from "./engine";
import { readMaterials } from "./storage";
import { cleanTag, normalizeTags, tagKey } from "./tags";
import { resolveBatch, type VideoRow } from "./videoIndex";

export type TagEdit =
  | { mode: "add" | "remove"; tag: string }
  | { mode: "ai"; tag: string; criteria: string; revision: number };
export const tagBatchSize = 10;
export type TagProgress = { message: string; saving?: boolean };

async function verify(rows: VideoRow[], videos: Video[]) {
  const fresh = await resolveBatch(rows, videos);
  if (!rows.length || fresh.length !== rows.length)
    throw Error("所选视频或笔记已变更，请重新选择。");
  return fresh;
}

export function refreshPlatformTags(row: VideoRow) {
  return editVideoTags("正在获取 B 站标签", async (videos) => {
    if (!desktop) throw Error("请在桌面版中获取 B 站标签。");
    const [{ video }] = await verify([row], videos);
    const { url } = videoTarget(video);
    const tags = normalizeTags(
      await invoke<string[]>("read_bili_tags", { url }),
    );
    if (!tags.length) throw Error("未取得 B 站标签，已保留原有标签。");
    await verify([row], videos);
    return [{ ...video, tags }];
  });
}

function excerpt(text: string, length: number) {
  // Avoid expanding a potentially multi-megabyte transcript into code points.
  return Array.from(text.slice(0, length * 2))
    .slice(0, length)
    .join("");
}

async function evidence({ video, note }: VideoRow) {
  const data = await readMaterials(video.id);
  const summary = video.short?.trim() || data.digest?.short.trim() || "";
  const transcript = summary
    ? ""
    : data.transcript.trim() || (note && (await readTranscript(note.id))) || "";
  return {
    title: excerpt(video.title, 512),
    author: excerpt(video.author, 128),
    tags: (video.tags ?? []).slice(0, 30).map((tag) => excerpt(tag, 80)),
    description: excerpt(data.description, 1000),
    summary: excerpt(summary, 1000),
    transcript: excerpt(transcript, 1500),
  };
}

export function hasCustomTag(video: Video, tag: string) {
  const key = tagKey(tag);
  return !!video.customTags?.some((t) => tagKey(t) === key);
}

// Collect all decisions before saving anything. The writer lock protects
// video headers, but the note store can change during a model request.
export async function applyTags(
  rows: VideoRow[],
  edit: TagEdit,
  signal: AbortSignal,
  progress: (status: TagProgress) => void,
) {
  const tag = cleanTag(edit.tag);
  let changed = 0;
  let skipped = 0;
  const ok = await editVideoTags("正在处理视频标签", async (videos) => {
    if (!tag || Array.from(tag).length > 40 || /\p{Cc}/u.test(tag))
      throw Error("请填写 1 至 40 字的自定义标签。");
    const selected = await verify(rows, videos);
    const candidates = selected.filter(
      ({ video }) => hasCustomTag(video, tag) === (edit.mode === "remove"),
    );
    skipped = rows.length - candidates.length;
    let matches = candidates;
    if (edit.mode === "ai") {
      if (!desktop) throw Error("请在桌面版中使用 AI 打标。");
      const criteria = edit.criteria.trim();
      if (!criteria || Array.from(criteria).length > 1000)
        throw Error("请填写 1 至 1000 字的筛选规则。");
      matches = [];
      for (let i = 0; i < candidates.length; i += tagBatchSize) {
        const batch = candidates.slice(i, i + tagBatchSize);
        progress({
          message: `AI 正在判断第 ${i + 1}–${i + batch.length} 条，共 ${candidates.length} 条`,
        });
        const items = [];
        for (const row of batch) {
          signal.throwIfAborted();
          items.push(await evidence(row));
        }
        await verify(batch, videos);
        signal.throwIfAborted();
        const decisions = await invoke<boolean[]>("match_video_tags", {
          tag,
          criteria,
          videos: items,
          expectedRevision: edit.revision,
        });
        signal.throwIfAborted();
        if (
          !Array.isArray(decisions) ||
          decisions.length !== batch.length ||
          decisions.some((value) => typeof value !== "boolean")
        )
          throw Error("模型返回的标签判断不完整，请重试。");
        matches.push(...batch.filter((_, index) => decisions[index]));
      }
      await verify(rows, videos);
    }
    signal.throwIfAborted();
    changed = matches.length;
    progress({ message: "正在保存标签", saving: true });
    return matches.map(({ video }) => ({
      ...video,
      customTags:
        edit.mode === "remove"
          ? video.customTags?.filter((t) => tagKey(t) !== tagKey(tag))
          : [...(video.customTags ?? []), tag],
    }));
  });
  return { ok, changed, skipped, unmatched: rows.length - skipped - changed };
}
