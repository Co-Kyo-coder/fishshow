import { invoke } from "@tauri-apps/api/core";
import type { ReadingItem } from "./reading";

export type ToolInput = ReadingItem["tools"][number];
export type ToolSource = {
  id: string;
  title: string;
  url: string;
  mentions?: string[];
};
export type CatalogTool = ToolInput & { sources: ToolSource[] };
export type CatalogChange =
  { action: "update"; tool: ToolInput } | { action: "remove" };
export const readingActions = {
  catalog: () => invoke<CatalogTool[]>("reading_catalog"),
  changeTool: (expected: CatalogTool, change: CatalogChange) =>
    invoke<CatalogTool[]>("change_catalog_tool", { expected, change }),
  register: (tool: ToolInput, source: ToolSource) =>
    invoke<CatalogTool[]>("register_reading_tool", { tool, source }),
};
