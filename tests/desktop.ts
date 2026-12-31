import { test as base, type Page } from "@playwright/test";

// Each case gets its own browser context including an empty IndexedDB.
const endpoint = process.env.FISHSHOW_TEST_CDP;
export const test = endpoint
  ? base.extend({
      browser: async ({ playwright }, use) => {
        const browser = await playwright.chromium.connectOverCDP(endpoint);
        try {
          await use(browser);
        } finally {
          await browser.close();
        }
      },
    })
  : base;

export const game = "C:/Projects/GravelsVengeance";
export const toolsProject = "C:/Projects/PixelBench";
const documents = {
  "brief.md": "# 项目简介\n\n像素地牢游戏，维护各关卡的地图瓦片。",
  "config.json": '{"schemaVersion":1}',
  "plans.md":
    "# 计划登记\n\n| 计划 | 状态 | 任务文件 |\n| --- | --- | --- |\n| 地图拼接 | active | [terrain](plans/terrain.md) |\n",
  "plans/terrain.md":
    "# 地图拼接\n\nstatus: active\n\n## 任务\n\n- [ ] T1 验证文件保存\n- [x] T2 整理地图\n\n## 下一步\n\n检查瓦片边缘。\n",
  "requirements/core.md":
    "# 核心规范\n\n## TILE-001 地砖连接\n\n保持现有像素尺寸。\n",
};

export async function mockDesktop(page: Page, projects = [game, toolsProject]) {
  // The application remains real down to its calls into the native shell.
  await page.addInitScript(
    ({ documents, projects }) => {
      const w = window as any;
      const callbacks = new Map<number, (e: unknown) => void>();
      const listeners = new Map<string, Set<number>>();
      let lastId = 0;
      let selected = "";
      const all = new Map<string, Record<string, string>>(
        projects.map((p, i) => [
          p,
          i === 0
            ? { ...documents }
            : {
                ...documents,
                "brief.md": "# 美术工具\n\n维护像素图集和资源预览工具。",
                "plans.md": "# 计划登记\n",
              },
        ]),
      );
      const requests: { cmd: string; args: any }[] = [];
      const settings = { projects };
      const legacyProjects = new Set<string>();
      const skillRegistrations = new Set<string>();
      const catalog: any[] = [];
      const defaults: Record<string, unknown> = {};
      const failures: Record<string, string> = {};
      const ai = {
        endpoint: "http://127.0.0.1:11434/v1",
        model: "",
        hasKey: false,
        configured: false,
        revision: 1,
      };
      const vision = { ...ai, mode: "local" };
      const account = { loggedIn: false, userId: null as string | null };
      const qr = { id: "", outcome: "waiting", count: 0 };
      const feed = {
        enabledMentions: false,
        enabledFavorites: false,
        items: [] as {
          bvid: string;
          title: string;
          url: string;
          sources: string[];
          updatedAt: number;
        }[],
        lastChecked: null as number | null,
        notices: [] as string[],
        hasMore: false,
      };
      function externalEdit(file: string, text: string) {
        all.get(selected)![file] = text;
        listeners
          .get("fishshow-changed")
          ?.forEach((id) => callbacks.get(id)?.({ payload: selected }));
      }
      w.__test = {
        requests,
        defaults,
        failures,
        all,
        legacyProjects,
        externalEdit,
        ai,
        vision,
        account,
        qr,
        feed,
      };
      w.isTauri = true;
      w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      w.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main", windowLabel: "main" },
        },
        transformCallback(fn: (e: unknown) => void) {
          callbacks.set(++lastId, fn);
          return lastId;
        },
        async invoke(cmd: string, args: any = {}) {
          const recorded =
            (cmd === "save_ai_settings" || cmd === "save_vision_settings") && args.apiKey
              ? { ...args, apiKey: "[provided]" }
              : args;
          requests.push({ cmd, args: recorded });
          if (cmd in failures) throw new Error(failures[cmd]);
          if (
            args.expectedRevision !== undefined &&
            [
              "save_ai_settings",
              "analyze_video",
              "summarize_video",
              "filter_video_titles",
              "match_video_tags",
            ].includes(cmd) &&
            args.expectedRevision !== ai.revision
          )
            throw new Error("字幕 AI 设置已更改");
          if (
            args.expectedUserId !== undefined &&
            args.expectedUserId !== (account.userId ?? "")
          )
            throw new Error("当前 B 站账号已更改");
          if (cmd in defaults) return defaults[cmd];
          const files = all.get(selected) ?? {};
          switch (cmd) {
            case "plugin:event|listen":
              if (!listeners.has(args.event))
                listeners.set(args.event, new Set());
              listeners.get(args.event)!.add(args.handler);
              return args.handler;
            case "plugin:event|unlisten":
              return listeners.get(args.event)?.delete(args.eventId);
            case "get_settings":
              return settings;
            case "video_media_status":
              return { ffmpeg: false, whisper: false };
            case "read_bili_tags":
              return [];
            case "get_ai_settings":
              return { ...ai };
            case "get_vision_settings":
              return { ...vision };
            case "save_vision_settings":
              if (args.expectedRevision !== vision.revision) throw Error("图片 AI 设置已更改");
              if (args.mode === "auto" && !args.autoConfirmed) throw Error("未授权自动识别");
              vision.endpoint = args.endpoint;
              vision.model = args.model;
              vision.mode = args.mode;
              vision.configured = Boolean(vision.model && vision.endpoint);
              vision.revision++;
              if (args.keyAction === "clear") vision.hasKey = false;
              if (args.keyAction === "replace") vision.hasKey = Boolean(args.apiKey);
              return { ...vision };
            case "screen_ocr":
              return "";
            case "save_ai_settings":
              ai.endpoint = args.endpoint;
              ai.model = args.model;
              ai.configured = Boolean(ai.model && ai.endpoint);
              ai.revision++;
              if (args.keyAction === "clear") ai.hasKey = false;
              if (args.keyAction === "replace")
                ai.hasKey = Boolean(args.apiKey);
              return { ...ai };
            case "bili_account_status":
              return { ...account };
            case "bili_qr_start": {
              qr.id = "qr-session-" + ++qr.count;
              return {
                id: qr.id,
                url: "https://passport.bilibili.com/h5-app/passport/login/scan?test=demo",
                expiresIn: 180,
              };
            }
            case "bili_qr_poll":
              if (args.id !== qr.id) throw new Error("未知扫码会话");
              if (qr.outcome === "confirmed") {
                account.loggedIn = true;
                account.userId = "74400123";
              }
              return { status: qr.outcome, userId: account.userId };
            case "bili_qr_cancel":
              if (args.id === qr.id) qr.id = "";
              return;
            case "bili_logout":
              account.loggedIn = false;
              account.userId = null;
              feed.enabledFavorites = false;
              feed.enabledMentions = false;
              feed.items = [];
              return;
            case "bili_feed_options":
              feed.enabledMentions = args.mentions;
              feed.enabledFavorites = args.favorites;
              return structuredClone(feed);
            case "bili_feed_sync":
              feed.lastChecked = Math.floor(Date.now() / 1000);
              return structuredClone(feed);
            case "bili_feed_state":
              return structuredClone(feed);
            case "project_summary": {
              const docs = all.get(args.path)!;
              return { brief: docs["brief.md"], plans: docs["plans.md"] };
            }
            case "select_project":
              if (!all.has(args.path)) throw new Error("未登记的测试项目");
              return (selected = args.path);
            case "list_files":
              return {
                paths: Object.keys(files),
                legacy: legacyProjects.has(selected),
              };
            case "install_document_skill": {
              if (args.path !== selected || !files["config.json"])
                throw new Error("请选择已初始化的项目");
              const prefix = legacyProjects.has(selected)
                ? "showu"
                : "fishshow";
              const path = `skills/${prefix}-optimize-docs/SKILL.md`;
              const created = !(path in files);
              const registered = !skillRegistrations.has(selected);
              files[path] ??= "# 优化项目文档结构";
              skillRegistrations.add(selected);
              return { created, registered };
            }
            case "upgrade_project":
              if (args.path !== selected || !legacyProjects.delete(selected))
                throw new Error("当前项目无法升级");
              all.set(selected, {
                "config.json": documents["config.json"],
                "plans.md": "# 计划登记\n",
                ...files,
              });
              return {
                copied: Object.keys(files).length,
                warning: w.__test.upgradeWarning ?? null,
              };
            case "read_file":
              if (!(args.path in files)) throw new Error("找不到测试文件");
              return files[args.path];
            case "save_file":
              if ((files[args.path] ?? null) !== args.expected)
                throw new Error("文件已被外部修改");
              files[args.path] = args.content;
              return;
            case "reading_catalog":
              return catalog;
            case "register_reading_tool":
              catalog.push({ ...args.tool, sources: [args.source] });
              return catalog;
            default:
              throw new Error("Unexpected native command: " + cmd);
          }
        },
      };
    },
    { documents, projects },
  );
}
