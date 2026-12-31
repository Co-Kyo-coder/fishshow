import { expect, type Page } from "@playwright/test";
import { game, mockDesktop, test, toolsProject } from "./desktop";
import {
  longSummary,
  openNotes,
  openSourcesTab,
  openSummaryTab,
  transcriptText,
} from "./detail";

const title = "王氏瓦片与地砖接缝";
const videoUrl = "https://www.bilibili.com/video/BV1xx411c7mD";
const source = [
  "1",
  "00:00:04,000 --> 00:00:11,000",
  "王氏瓦片为每条边标记颜色，只拼接相同颜色的边，就能改善相邻地砖的接缝。",
  "",
  "2",
  "00:00:12,000 --> 00:00:19,000",
  "使用 [Tiled](https://www.mapeditor.org/) 可以绘制和检查地砖的边缘。",
  "",
].join("\n");

test.beforeEach(async ({ page }) => {
  await mockDesktop(page, [toolsProject, game]);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "视频知识库", level: 1 }),
  ).toBeVisible();
});

const rows = (page: Page) => page.locator(".daily-index>button");
const detail = (page: Page) => page.locator(".daily-detail");
const summary = (page: Page) => detail(page).locator(".reading-summary");
const notesToggle = (page: Page) =>
  detail(page).getByRole("button", { name: "笔记", exact: true });

test("视频知识库首次打开和重载都默认选中每日精选，各分类共用搜索框", async ({
  page,
}) => {
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav.getByRole("button")).toHaveCount(2);
  await expect(nav.getByRole("button", { name: "视频知识" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.getByRole("button", { name: "项目管理" })).toBeVisible();
  const tabs = page
    .getByRole("group", { name: "视频分类" })
    .getByRole("button");
  await expect(tabs).toHaveText(["每日精选", "全部视频", "本地收藏"]);
  const categories = page.getByRole("group", { name: "全部视频子分类" });
  await expect(categories).toHaveCount(0);
  const toolFilter = page.getByRole("button", { name: "有工具线索" });
  await expect(toolFilter).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "全部视频", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "每日精选", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("heading", { name: "视频知识库", level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("搜索视频", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(toolFilter).toHaveCount(0);
  await expect(categories.getByRole("button")).toHaveText([
    "全部",
    "已总结",
    "未总结",
    "有笔记",
  ]);
  await categories.getByRole("button", { name: "已总结" }).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("还没有生成总结")).toBeVisible();
  await tabs.last().click();
  await expect(categories).toHaveCount(0);
  await expect(toolFilter).toHaveCount(0);
  await expect(page.getByLabel("订阅关键词")).toHaveCount(0);
  await expect(page.getByLabel("搜索视频", { exact: true })).toHaveCount(1);
  await page.reload();
  await expect(tabs.first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
});

async function captureLibrary(page: Page, name: string) {
  if (!process.env.FISHSHOW_SCREENSHOTS) return;
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: `test-results/flat/${name}-${page.viewportSize()!.width}.png`,
    animations: "disabled",
  });
}

async function importSubtitles(
  page: Page,
  expectedTitle = title,
  transcript = source,
  capture = false,
) {
  await page.getByRole("button", { name: "导入字幕或文本" }).click();
  await page.getByLabel("选择字幕文件").setInputFiles({
    name: title + ".srt",
    mimeType: "application/x-subrip",
    buffer: Buffer.from(transcript, "utf8"),
  });
  await expect(page.getByLabel("视频标题")).toHaveValue(title);
  await page.getByLabel("视频来源链接（选填）").fill(videoUrl);
  if (capture) await captureLibrary(page, "import");
  await page.getByRole("button", { name: "提取并保存" }).click();
  await expect(detail(page).locator(":scope > header h2")).toHaveText(
    expectedTitle,
  );
  await expect(notesToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(
    detail(page).getByRole("button", { name: "编辑笔记" }),
  ).toBeVisible();
}

test("读取 B 站视频需要用户授权，返回的字幕在本机知识库中可核对", async ({
  page,
}) => {
  await page.evaluate(
    ({ title, sourceUrl, transcript }) => {
      (window as any).__test.defaults.read_bili_subtitles = {
        title,
        sourceUrl,
        transcript,
      };
    },
    { title, sourceUrl: videoUrl, transcript: source },
  );
  await page.getByRole("button", { name: "读取 B 站视频" }).click();
  await page.getByLabel("视频链接或 BV 号").fill(videoUrl);
  const submit = page.getByRole("button", { name: "读取并保存" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("允许联网读取这个视频的字幕").check();
  await captureLibrary(page, "bili-import");
  await submit.click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await expect(
    detail(page).getByRole("button", { name: "编辑笔记" }),
  ).toBeVisible();
  await expect(page.getByText(/知识点/)).toHaveCount(0);
  await captureLibrary(page, "note");
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("00:00:04,000");
  const requests = await page.evaluate(() => (window as any).__test.requests);
  expect(
    requests.filter((r: any) => r.cmd === "read_bili_subtitles"),
  ).toHaveLength(1);
  expect(requests).toContainEqual({
    cmd: "read_bili_subtitles",
    args: { url: videoUrl, rightsConfirmed: true, sessdata: null },
  });
  expect(requests.some((r: any) => r.cmd === "legacy_request")).toBe(false);
});

test("显式导入旧库摘要后可在独立知识库中打开", async ({ page }) => {
  await page.evaluate(() => {
    const w = window as any;
    const native = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args: any) => {
      if (cmd !== "legacy_request") return native(cmd, args);
      const op = args.request.op;
      if (op === "status") return Promise.resolve({ initialized: true });
      if (op === "me") return Promise.resolve({ username: "test-reader" });
      if (op === "feed")
        return Promise.resolve({
          items: [
            {
              id: "synthetic-summary",
              title: "历史工具笔记",
              summary: "检查拼接处的边缘。",
              points: [],
              links: [],
              entities: [
                { name: "Tiled", type: "工具", description: "地图编辑器" },
              ],
            },
          ],
          next_offset: null,
        });
      throw new Error("意外的旧库请求 " + op);
    };
  });
  await page.getByLabel("更多", { exact: true }).click();
  await page.getByRole("button", { name: "导入旧摘要" }).click();
  await page.getByRole("button", { name: "导入这条摘要" }).click();
  await expect(
    page.getByRole("heading", { name: "历史工具笔记" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await expect(page.getByRole("button", { name: "用于项目" })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await page.getByLabel("搜索视频", { exact: true }).fill("tiled 地图编辑器");
  await rows(page).filter({ hasText: "历史工具笔记" }).click();
  await expect(notesToggle(page)).toHaveAttribute("aria-expanded", "false");
  await openNotes(page);
  await expect(
    page.getByRole("listitem").filter({ hasText: "Tiled" }),
  ).toContainText("登记工具");
});

test("AI 输出先经过预览，再由用户添加到已有笔记", async ({ page }) => {
  await importSubtitles(page);
  await page.getByRole("button", { name: "AI 提取" }).click();
  await detail(page).getByRole("button", { name: "配置分析模型" }).click();
  await expect(page.getByRole("heading", { name: "AI 设置" })).toBeVisible();
  await page.getByLabel("接口地址").fill("http://127.0.0.1:11434/v1");
  await page.getByLabel("模型名称").fill("test-reader");
  await page.getByRole("button", { name: "添加密钥" }).click();
  const key = page.getByLabel("新 API 密钥");
  await expect(key).toHaveAttribute("type", "password");
  const fixtureKey = "fishshow-test-key-for-this-case";
  await key.fill(fixtureKey);
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect(page.getByRole("button", { name: "更换密钥" })).toBeVisible();
  await page.getByRole("button", { name: "返回知识库" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const recommendation = "以匹配的边缘组合铺设相邻地砖";
  await page.evaluate((text) => {
    (window as any).__test.defaults.analyze_video = {
      points: [{ text, quote: "只拼接相同颜色的边", time: "00:00:04" }],
      tools: [],
      discarded: 0,
    };
  }, recommendation);
  await expect(
    detail(page).getByRole("button", { name: "AI 提取" }),
  ).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "发送并提取" }).click();
  await expect(page.getByText("核对提取结果", { exact: true })).toBeVisible();
  await openSourcesTab(page);
  await detail(page).getByLabel("搜索字幕原文").fill("拼接");
  await openSummaryTab(page);
  await expect(notesToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("核对提取结果", { exact: true })).toBeVisible();
  await notesToggle(page).click();
  await expect(page.getByText("核对提取结果", { exact: true })).toBeHidden();
  await notesToggle(page).click();
  await expect(page.getByText("核对提取结果", { exact: true })).toBeVisible();
  await openSourcesTab(page);
  await expect(detail(page).getByLabel("搜索字幕原文")).toHaveValue("拼接");
  await openSummaryTab(page);
  await expect(page.getByText("核对提取结果", { exact: true })).toBeVisible();
  const sent = await page.evaluate(() =>
    (window as any).__test.requests
      .filter((r: any) => r.cmd === "analyze_video")
      .map((r: any) => r.args),
  );
  expect(sent).toHaveLength(1);
  expect(sent[0].title).toBe(title);
  expect(sent[0].excerpts.map((part: string) => part.trim())).toEqual([
    source.trim(),
  ]);
  expect(sent[0]).not.toHaveProperty("apiKey");
  expect(sent[0]).not.toHaveProperty("model");
  expect(sent[0]).not.toHaveProperty("endpoint");
  expect(
    await page.evaluate(
      (key) => JSON.stringify(localStorage).includes(key),
      fixtureKey,
    ),
  ).toBe(false);
  await expect(summary(page)).not.toContainText(recommendation);
  const original = await summary(page).innerText();
  await page.getByRole("button", { name: "将所选内容加入笔记" }).click();
  await expect(summary(page)).toHaveText(
    `${original}\n\n${recommendation} · [00:00:04] 「只拼接相同颜色的边」`,
  );
  await expect(page.getByLabel("旧版摘录", { exact: false })).toHaveCount(0);
});

test("模型请求失败可以重试，已保存的字幕与摘要仍可使用", async ({ page }) => {
  await importSubtitles(page);
  await page.evaluate(() => {
    Object.assign((window as any).__test.ai, {
      model: "test-reader",
      configured: true,
    });
    (window as any).__test.failures.analyze_video = "模型暂时无法连接";
  });
  await page.getByRole("button", { name: "AI 提取" }).click();
  await page.getByRole("button", { name: "发送并提取" }).click();
  await expect(page.getByText(/模型暂时无法连接/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "将所选内容加入笔记" }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    const state = (window as any).__test;
    delete state.failures.analyze_video;
    state.defaults.analyze_video = { points: [], tools: [], discarded: 0 };
  });
  await page.getByRole("button", { name: "发送并提取" }).click();
  await expect(page.getByText("核对提取结果", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await rows(page).filter({ hasText: title }).click();
  await openNotes(page);
  await expect(summary(page)).toContainText("只拼接相同颜色的边");
});

test("AI 设置更改模型时保留密钥，清除后重新打开仍显示无密钥", async ({
  page,
}) => {
  await page.evaluate(() =>
    Object.assign((window as any).__test.ai, {
      model: "test-reader",
      hasKey: true,
      configured: true,
    }),
  );
  await page.getByRole("button", { name: "AI 设置" }).click();
  await page.getByRole("button", { name: "更换密钥" }).click();
  await expect(page.getByLabel("新 API 密钥")).toHaveValue("");
  await page.getByRole("button", { name: "取消输入" }).click();
  await page.getByLabel("模型名称").fill("second-reader");
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__test.ai.model))
    .toBe("second-reader");
  await page.getByRole("button", { name: "清空密钥" }).click();
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect(page.getByRole("button", { name: "添加密钥" })).toBeVisible();
  const updates = await page.evaluate(() =>
    (window as any).__test.requests
      .filter((r: any) => r.cmd === "save_ai_settings")
      .map((r: any) => r.args),
  );
  expect(updates.map((args: any) => args.keyAction)).toEqual(["keep", "clear"]);
  expect(updates.every((args: any) => args.apiKey === null)).toBe(true);
  await page.getByRole("button", { name: "返回知识库" }).click();
  await page.getByRole("button", { name: "AI 设置" }).click();
  await expect(page.getByLabel("模型名称")).toHaveValue("second-reader");
  await expect(page.getByRole("button", { name: "添加密钥" })).toBeVisible();
});

test("长字幕仅向模型发送用户选择的片段", async ({ page }) => {
  const first = "本段讲述调色方法。".repeat(2100);
  const second = "第二段说明如何检查瓦片边缘。";
  await importSubtitles(page, title, first + "\n" + second);
  await page.evaluate(() => {
    const state = (window as any).__test;
    Object.assign(state.ai, { model: "test-reader", configured: true });
    state.defaults.analyze_video = { points: [], tools: [], discarded: 0 };
  });
  await page.getByRole("button", { name: "AI 提取" }).click();
  await page.getByLabel("字幕片段").selectOption({ index: 1 });
  const preview = page.locator(".ai-source");
  await preview.locator("summary").click();
  const excerpt = await preview.locator("pre").innerText();
  expect(excerpt).toContain(second);
  expect(excerpt.length).toBeLessThan(first.length);
  await page.getByRole("button", { name: "发送并提取" }).click();
  await expect(
    page.getByRole("heading", { name: "核对提取结果" }),
  ).toBeVisible();
  const args = await page.evaluate(
    () =>
      (window as any).__test.requests.find(
        (r: any) => r.cmd === "analyze_video",
      ).args,
  );
  expect(args).toEqual({ title, excerpts: [excerpt], expectedRevision: 1 });
});

test("恢复旧笔记后可按知识点查找，重复备份不会产生第二份笔记", async ({
  page,
}) => {
  const id = "local-archive-test";
  const backup = {
    format: "fishshow.video-library",
    version: 1,
    entries: [
      {
        record: {
          id,
          origin: "local",
          revision: 1,
          updated: 1778400000000,
          edited: true,
          item: {
            id,
            title: "旧版地图笔记",
            sourceUrl: videoUrl,
            summary: "导入的原文",
            points: ["用边缘标签表达王氏瓦片的拼接条件"],
            tools: [],
          },
        },
        transcript: source,
      },
    ],
  };
  const file = {
    name: "知识库.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  };
  const upload = page.getByLabel("选择笔记备份");
  await upload.setInputFiles(file);
  await expect(page.getByText(/已恢复 1 份笔记/)).toBeVisible();
  await upload.setInputFiles(file);
  await expect(page.getByText(/跳过 1 份重复记录/)).toBeVisible();
  await page.evaluate(() => {
    const w = window as any;
    w.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async (blob: Blob) => {
          w.__exported = JSON.parse(await blob.text());
        },
        close: async () => {},
      }),
    });
  });
  await page.getByLabel("更多", { exact: true }).click();
  await page.getByRole("button", { name: "导出笔记备份" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__exported))
    .toEqual(backup);
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  const search = page.getByLabel("搜索视频", { exact: true });
  await search.fill("边缘标签");
  const entry = rows(page).filter({ hasText: "旧版地图笔记" });
  await expect(entry).toHaveCount(1);
  await search.fill("边缘标签 地图编辑器");
  await expect(entry).toHaveCount(0);
  await search.fill("边缘标签");
  await expect(entry).toHaveCount(1);
  await page.getByRole("button", { name: "有笔记", exact: true }).click();
  await entry.click();
  await openNotes(page);
  await expect(page.getByText(/知识点/)).toHaveCount(0);
  await expect(detail(page)).not.toContainText("用边缘标签表达");
  await page.getByRole("button", { name: "编辑笔记" }).click();
  await expect(page.getByLabel("旧版摘录")).toHaveValue(
    backup.entries[0].record.item.points[0],
  );
  await page.getByRole("button", { name: "取消编辑" }).click();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText(source);
});

test("删除笔记需要确认，项目管理保持独立", async ({ page }) => {
  await importSubtitles(page);
  await page.getByRole("button", { name: "有笔记", exact: true }).click();
  await openNotes(page);
  const remove = page.getByRole("button", { name: "移除笔记" });
  await remove.click();
  await page
    .getByRole("dialog", { name: "确认操作" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await remove.click();
  await page
    .getByRole("dialog", { name: "确认操作" })
    .getByRole("button", { name: "确定" })
    .click();
  await expect(
    page.getByRole("button", { name: new RegExp(title) }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  await page.getByLabel("当前项目").selectOption(game);
  await expect(page.getByRole("heading", { name: "待跟进任务" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).__test.requests.some((r: any) =>
        r.cmd.includes("proposal"),
      ),
    ),
  ).toBe(false);
});

test("视频工具经确认登记，目录保留来源且笔记重新打开后仍在", async ({
  page,
}) => {
  await importSubtitles(page, title, source, true);
  await page.getByRole("button", { name: "登记工具", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "登记工具" });
  await expect(dialog.getByLabel("工具名称")).toHaveValue("Tiled");
  await dialog.getByLabel("用途").fill("编辑地图并验证地砖拼接");
  await dialog.getByRole("button", { name: "确认登记" }).click();
  await expect(page.getByRole("button", { name: "已登记" })).toBeDisabled();
  await expect(rows(page).filter({ hasText: title })).toBeVisible();
  await page.getByLabel("搜索视频", { exact: true }).fill("Tiled");
  await expect(rows(page)).toHaveCount(1);
  await captureLibrary(page, "shelf");
  await page.getByRole("button", { name: "工具目录" }).click();
  const entry = page
    .getByRole("listitem")
    .filter({ hasText: "编辑地图并验证地砖拼接" });
  await expect(entry).toContainText("Tiled");
  await expect(entry).toContainText(title);
  await captureLibrary(page, "catalog");
  const registered = await page.evaluate(() =>
    (window as any).__test.requests.filter(
      (r: any) => r.cmd === "register_reading_tool",
    ),
  );
  expect(registered).toHaveLength(1);
  expect(registered[0].args).toMatchObject({
    tool: { name: "Tiled", url: "https://www.mapeditor.org/" },
    source: { title, url: videoUrl },
  });
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await rows(page).filter({ hasText: title }).click();
  await openNotes(page);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(summary(page)).toContainText("只拼接相同颜色的边");
});

test("编辑笔记可取消离开，同一视频再次导入保留用户修改", async ({ page }) => {
  await importSubtitles(page);
  const revised = "冰原地砖的边缘匹配笔记";
  await page.getByRole("button", { name: "编辑笔记" }).click();
  const editor = page
    .getByRole("dialog")
    .filter({ has: page.getByLabel("笔记标题") });
  await expect(editor.getByLabel(/旧版摘录|知识点/)).toHaveCount(0);
  await editor.getByLabel("笔记标题").fill(revised);
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "确认操作" });
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(page.getByLabel("笔记标题")).toHaveValue(revised);
  await page.getByRole("button", { name: "保存笔记" }).click();
  await expect(detail(page).locator(":scope > header h2")).toHaveText(revised);
  await expect(editor).toHaveCount(0);
  await importSubtitles(page, revised);
  await expect(rows(page)).toHaveCount(1);
  await expect(
    page.getByText("已打开此前保存的笔记，保留了你编辑的内容。"),
  ).toBeVisible();
});

test("同屏查找已保存的字幕，只有在确认后才使用本机原文生成总结", async ({
  page,
}) => {
  await importSubtitles(page);
  await openSummaryTab(page);
  await expect(
    page.getByRole("heading", { name: "视频知识库", level: 1 }),
  ).toBeVisible();
  await expect(detail(page).locator(":scope > header h2")).toHaveText(title);
  await expect(rows(page)).toHaveCount(1);
  await expect(
    detail(page).getByRole("button", { name: "设置总结模型" }),
  ).toBeVisible();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("只拼接相同颜色的边");
  await expect(
    detail(page).getByRole("link", { name: "00:00:04", exact: true }),
  ).toHaveAttribute("href", videoUrl + "?t=4");
  await detail(page).getByLabel("搜索字幕原文").fill("Tiled");
  const matches = detail(page).locator(".reading-source").getByRole("listitem");
  await expect(matches).toHaveCount(1);
  await expect(matches).toContainText("Tiled");
  await expect(
    matches.getByRole("link", { name: "00:12", exact: true }),
  ).toHaveAttribute("href", videoUrl + "?t=12");
  await openNotes(page);
  await expect(
    detail(page).getByRole("button", { name: "编辑笔记" }),
  ).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  const mediaCalls = () =>
    page.evaluate(() =>
      (window as any).__test.requests.filter(({ cmd }: { cmd: string }) =>
        [
          "summarize_video",
          "analyze_video",
          "read_bili_context",
          "read_bili_subtitles",
          "video_media",
        ].includes(cmd),
      ),
    );
  expect(await mediaCalls()).toHaveLength(0);
  await page.evaluate(() => {
    const state = (window as any).__test;
    Object.assign(state.ai, { configured: true, model: "test-reader" });
    state.defaults.summarize_video = {
      short: "拼接同色边缘。",
      long: "使用地图工具检查瓦片边缘。",
      prompts: [],
      links: [],
      model: "test-reader",
    };
    window.dispatchEvent(new Event("fishshow-ai-settings-saved"));
  });
  await openSummaryTab(page);
  const generate = detail(page).getByRole("button", {
    name: "生成长短总结",
    exact: true,
  });
  const confirmation = page.getByRole("dialog", { name: "确认操作" });
  await generate.click();
  await confirmation.getByRole("button", { name: "取消" }).click();
  expect(await mediaCalls()).toHaveLength(0);
  await generate.click();
  await confirmation.getByRole("button", { name: "确定" }).click();
  await expect(detail(page).locator(".daily-short")).toContainText(
    "拼接同色边缘。",
  );
  await expect(longSummary(page)).toContainText("使用地图工具检查瓦片边缘。");
  const calls = await mediaCalls();
  expect(calls).toHaveLength(1);
  expect(calls[0].cmd).toBe("summarize_video");
  expect(calls[0].args.transcript.trim()).toBe(source.trim());
  await expect(rows(page)).toHaveCount(1);
  await openNotes(page);
  await expect(summary(page)).toContainText("只拼接相同颜色的边");
});
