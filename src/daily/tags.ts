import type { Video } from "./domain";

export function cleanTag(tag: string) {
  return tag.trim().replace(/\s+/gu, " ");
}

export function tagKey(tag: string) {
  return cleanTag(tag).toLowerCase();
}

export function normalizeTags(tags: readonly string[] = []) {
  const unique = new Map<string, string>();
  for (const raw of tags) {
    const tag = cleanTag(raw);
    const key = tagKey(tag);
    if (tag && !unique.has(key)) unique.set(key, tag);
  }
  return [...unique.values()];
}

// A missing or temporarily unavailable platform response must not erase
// previously fetched tags. User labels live in a separate field.
export function withPlatformTags(video: Video, tags?: string[]): Video {
  const next = normalizeTags(tags);
  return next.length ? { ...video, tags: next } : video;
}

export type TagSource = "tags" | "customTags";

export function filterId(source: TagSource, tag: string) {
  return source + ":" + tagKey(tag);
}

export function matchesTag(video: Video, filter: string) {
  if (!filter) return true;
  if (filter === "untagged")
    return !video.tags?.length && !video.customTags?.length;
  const source = filter.startsWith("tags:") ? "tags" : "customTags";
  return !!video[source]?.some((tag) => filterId(source, tag) === filter);
}

export function tagOptions(
  rows: readonly { video: Video }[],
  source: TagSource,
) {
  const options = new Map<string, { id: string; tag: string; count: number }>();
  for (const { video } of rows) {
    for (const tag of video[source] ?? []) {
      const id = filterId(source, tag);
      const option = options.get(id);
      if (option) option.count++;
      else options.set(id, { id, tag, count: 1 });
    }
  }
  return [...options.values()].sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"),
  );
}
