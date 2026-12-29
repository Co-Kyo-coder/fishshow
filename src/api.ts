import { invoke, isTauri } from "@tauri-apps/api/core";
import type { NewPlan, Settings } from "./domain";
export const desktop = isTauri();
export const api = {
  openWeb: (url: string) => invoke<void>("open_web", { url }),
  summary: (path: string) => invoke<{ brief: string | null; plans: string | null }>("project_summary", { path }),
  settings: () => invoke<Settings>("get_settings"),
  select: (path: string) => invoke<string>("select_project", { path }),
  remove: (path: string) => invoke<void>("remove_project", { path }),
  initialize: () => invoke<string[]>("initialize_project"),
  files: () => invoke<string[]>("list_files"),
  read: (path: string) => invoke<string>("read_file", { path }),
  save: (path: string, content: string, expected: string | null) =>
    invoke<void>("save_file", { path, content, expected }),
  createPlan: (plan: NewPlan, expectedIndex: string) =>
    invoke<string>("create_plan", { plan, expectedIndex }),
  changePlan: (
    path: string,
    expected: string,
    expectedIndex: string,
    status: string,
  ) => invoke<void>("change_plan", { path, expected, expectedIndex, status }),
};
