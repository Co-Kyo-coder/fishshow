import { invoke } from "@tauri-apps/api/core";
import { webUrl, type ReadingItem } from "./reading";

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

export class LegacyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(request: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>("legacy_request", { request });
  } catch (e) {
    if (record(e))
      throw new LegacyError(
        text(e.message) || "旧视频库请求失败。",
        Number(e.status) || 0,
      );
    throw new LegacyError(String(e), 0);
  }
}

export function fromLegacy(value: unknown): ReadingItem {
  if (!record(value) || !text(value.id) || !text(value.title))
    throw new Error("旧摘要缺少编号或标题。");
  const sourceUrl = webUrl(text(value.canonical_url));
  const summary = text(value.summary);
  const points = array(value.points).map(text).filter(Boolean);
  const tools = array(value.entities)
    .filter(record)
    .filter(
      (entity) =>
        ["工具", "产品", "平台"].includes(text(entity.type)) &&
        text(entity.name),
    )
    .map((entity) => ({
      name: text(entity.name),
      description: text(entity.description),
      url: "",
    }));
  const seen = new Set<string>();
  for (const link of array(value.links).filter(record)) {
    const url = webUrl(text(link.url));
    if (!url || url === sourceUrl || seen.has(url)) continue;
    seen.add(url);
    const label = text(link.label) || "视频引用";
    const matches = tools.filter(
      (tool) => tool.name.toLowerCase() === label.toLowerCase(),
    );
    if (matches.length === 1 && !matches[0].url) {
      matches[0].url = url;
    } else {
      const name =
        /^(官网|官方|链接|仓库|下载|项目|其他|视频引用|项目地址)$/.test(label)
          ? label + " · " + new URL(url).hostname
          : label;
      tools.push({ name, description: "视频材料中引用的链接", url });
    }
  }
  return {
    id: "fishingnet:" + text(value.id),
    title: text(value.title),
    sourceUrl,
    summary,
    points,
    tools,
  };
}

export const legacyReading = {
  status: () => call<{ initialized: boolean }>({ op: "status" }),
  me: () => call<{ username: string }>({ op: "me" }),
  login: (username: string, password: string) =>
    call({ op: "login", username, password }),
  logout: () => call({ op: "logout" }),
  async feed(query: string, offset: number) {
    const response = await call<unknown>({ op: "feed", query, offset });
    if (!record(response) || !Array.isArray(response.items))
      throw new Error("当前服务未返回可读的 FishingNet 摘要列表。");
    const next = response.next_offset;
    return {
      items: response.items.map(fromLegacy),
      next:
        typeof next === "number" && Number.isSafeInteger(next) && next > offset
          ? next
          : null,
    };
  },
};
