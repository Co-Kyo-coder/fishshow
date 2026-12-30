import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";
import {
  longSummary,
  openNotes,
  openSourcesTab,
  transcriptText,
} from "./detail";
const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const count = (page: Page, command: string) =>
  page.evaluate(
    (cmd) =>
      (window as any).__test.requests.filter((r: any) => r.cmd === cmd).length,
    command,
  );
async function setup(page: Page) {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const test = (window as any).__test;
    Object.assign(test.ai, { model: "reader", configured: true });
    const hit = {
      bvid: "BV1xx411c7mD",
      title: "本地运行大模型的三种方法",
      author: "示例作者",
      publishedAt: Math.floor(Date.now() / 1000) - 110,
      views: 123456,
      duration: "11:28",
      cover: "",
    };
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const frame = (seconds: number) => {
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#194f4b";
      ctx.fillRect(0, 0, 320, 180);
      ctx.font = "22px sans-serif";
      ctx.fillStyle = "#fff";
      ctx.fillText("本地测试 · " + seconds + " s", 68, 94);
      return { seconds, src: canvas.toDataURL("image/jpeg") };
    };
    Object.assign(test.defaults, {
      search_bili_videos: [
        {
          ...hit,
          bvid: "BV1xx411c7mE",
          title: "小模型的图像识别",
          views: 4800,
        },
        hit,
      ],
      read_bili_context: {
        description: "官网 https://example.org/p?a=1&x=2",
        comments: [{ text: "请用新版本", likes: 22 }],
        warning: "",
      },
      read_bili_subtitles: {
        title: hit.title,
        sourceUrl: "https://www.bilibili.com/video/" + hit.bvid,
        transcript: "提示词：绘制画面\n  保留文字",
      },
      video_media: {
        frames: [2, 42, 90].map(frame),
        transcript: "",
        warning: "",
      },
      summarize_video: {
        short: "三种不同配置的部署步骤。",
        long: "长总结正文。\n提示词：绘制画面\n  保留文字\nhttps://example.org/p?a=1&x=2",
        links: ["https://example.org/p?a=1&x=2"],
        prompts: ["绘制画面\n  保留文字"],
        model: "reader",
      },
    });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "视频知识库" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "每日精选" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
}
async function search(page: Page) {
  await page.getByLabel("订阅关键词").fill("AI，DeepSeek，ai");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await expect(
    page.getByRole("heading", { name: "本地运行大模型的三种方法" }),
  ).toBeVisible();
}
async function collectAll(page: Page) {
  await click(page, "多选");
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await click(page, "批量采集");
  await click(page, "确定");
}

test("每日精选和全部视频可多选批量采集，仅采集勾选的新条目，不调用 AI", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  const batch = page.getByRole("button", { name: "批量采集", exact: true });
  await click(page, "多选");
  await expect(batch).toBeDisabled();
  await page.getByLabel("选择视频 本地运行大模型的三种方法").check();
  for (const width of [390, 840, 1320]) {
    await page.setViewportSize({ width, height: 820 });
    await batch.scrollIntoViewIfNeeded();
    expect(
      await page
        .locator(".video-list-controls")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (process.env.FISHSHOW_SCREENSHOTS)
      await page.screenshot({ path: `test-results/batch-${width}.png` });
  }
  await batch.click();
  await expect(page.getByRole("dialog")).toContainText(
    "已选 1 条，预计采集 1 条",
  );
  await click(page, "取消");
  expect(await count(page, "read_bili_context")).toBe(0);
  await batch.click();
  await click(page, "确定");
  const report = page.locator(".collection-report");
  await expect(report).toContainText("已采集 1 条，跳过 0 条，失败 0 条");
  expect(await count(page, "read_bili_subtitles")).toBe(1);
  await click(page, "关闭采集结果");
  await page.evaluate(() => {
    (window as any).__test.defaults.read_bili_subtitles.sourceUrl =
      "https://www.bilibili.com/video/BV1xx411c7mE";
  });
  await click(page, "全部视频");
  await collectAll(page);
  await expect(report).toContainText("已采集 1 条，跳过 1 条，失败 0 条");
  expect(await count(page, "read_bili_context")).toBe(2);
  expect(await count(page, "read_bili_subtitles")).toBe(2);
  expect(await count(page, "video_media")).toBe(2);
  expect(await count(page, "summarize_video")).toBe(0);
  await page.reload();
  await click(page, "全部视频");
  await page.getByLabel("采集状态", { exact: true }).selectOption("collected");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await click(page, "多选");
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await expect(batch).toBeDisabled();
});

test("批量采集在未采集筛选下逐条保存，字幕来源错误时继续处理其他视频", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    (window as any).__test.defaults.read_bili_subtitles.sourceUrl =
      "https://www.bilibili.com/video/BV1xx411c7mE";
  });
  await click(page, "全部视频");
  await page.getByLabel("采集状态", { exact: true }).selectOption("pending");
  await collectAll(page);
  const report = page.locator(".collection-report");
  await expect(report).toContainText("已采集 1 条，跳过 0 条，失败 1 条");
  await report.locator("summary").click();
  await expect(report.locator("li")).toContainText("分 P 不一致");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(page.locator(".daily-index>button")).toContainText(
    "本地运行大模型",
  );
  expect(await count(page, "read_bili_subtitles")).toBe(2);
  expect(await count(page, "video_media")).toBe(1);
});

test("未采集列表缩短时批量采集仍按原顺序完成，保留已有手写笔记", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await openNotes(page);
  await click(page, "新建笔记");
  const editor = page.getByRole("dialog", { name: "编辑笔记" });
  await editor.getByLabel("摘要").fill("保留我的记录");
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(page.locator(".reading-summary")).toHaveText("保留我的记录");
  await page.evaluate(() => {
    const { defaults, requests } = (window as any).__test;
    const original = defaults.read_bili_subtitles;
    Object.defineProperty(defaults, "read_bili_subtitles", {
      get: () => ({ ...original, sourceUrl: requests.at(-1).args.url }),
    });
  });
  await click(page, "全部视频");
  const status = page.getByLabel("采集状态", { exact: true });
  await status.selectOption("pending");
  await collectAll(page);
  await expect(page.locator(".collection-report")).toContainText(
    "已采集 2 条，跳过 0 条，失败 0 条",
  );
  await expect(page.getByText("没有符合筛选条件的视频")).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).__test.requests
        .filter((r: any) =>
          ["read_bili_context", "read_bili_subtitles", "video_media"].includes(
            r.cmd,
          ),
        )
        .map((r: any) => r.args.url.split("/").at(-1)),
    ),
  ).toEqual([
    "BV1xx411c7mD",
    "BV1xx411c7mD",
    "BV1xx411c7mD",
    "BV1xx411c7mE",
    "BV1xx411c7mE",
    "BV1xx411c7mE",
  ]);
  await status.selectOption("collected");
  await click(page, "有笔记");
  await openNotes(page);
  await expect(page.locator(".reading-summary")).toHaveText("保留我的记录");
  expect(await count(page, "summarize_video")).toBe(0);
});

test("批量采集可停止后续任务，当前视频仍然保存", async ({ page }) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    const result = t.defaults.read_bili_context;
    t.defaults.read_bili_context = new Promise((resolve) => {
      t.finish = () => resolve(result);
    });
  });
  await collectAll(page);
  await expect.poll(() => count(page, "read_bili_context")).toBe(1);
  await expect(page.locator(".daily > .daily-working")).toContainText(
    "批量采集 1 / 2",
  );
  await click(page, "停止后续任务");
  await page.evaluate(() => (window as any).__test.finish());
  const report = page.locator(".collection-report");
  await expect(report).toContainText("批量采集已停止");
  await expect(report).toContainText(
    "已采集 1 条，跳过 0 条，失败 0 条，未处理 1 条",
  );
  expect(await count(page, "read_bili_context")).toBe(1);
  expect(await count(page, "video_media")).toBe(1);
});

test("批量采集遇到平台验证立即停止，失败视频仍可重试", async ({ page }) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    (window as any).__test.failures.read_bili_context = "B 站要求验证";
  });
  await collectAll(page);
  await expect(page.locator(".collection-report")).toContainText(
    "平台限制访问",
  );
  await expect(page.locator(".collection-report")).toContainText(
    "失败 1 条，未处理 1 条",
  );
  expect(await count(page, "read_bili_context")).toBe(1);
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "video_media")).toBe(0);
  await click(page, "全部视频");
  await page.getByLabel("采集状态", { exact: true }).selectOption("pending");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
});

async function summarySelection(page: Page) {
  await click(page, "多选");
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await click(page, "批量总结");
}

async function twoVideos(page: Page) {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    const { defaults, requests } = (window as any).__test;
    Object.defineProperty(defaults, "read_bili_subtitles", {
      get() {
        const url = requests.at(-1).args.url;
        return { sourceUrl: url, transcript: "字幕 " + url.split("/").at(-1) };
      },
    });
  });
}

test("每日精选批量总结确认模型和费用，复用素材并跳过已有总结", async ({
  page,
}) => {
  await twoVideos(page);
  await click(page, "仅采集素材");
  await click(page, "确定");
  await expect(page.getByRole("button", { name: "重新采集" })).toBeVisible();
  await summarySelection(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("已选 2 条，预计总结 2 条");
  await expect(dialog).toContainText("reader（http://127.0.0.1:11434/v1）");
  await expect(dialog).toContainText("14 次");
  await expect(dialog).toContainText("缺少素材");
  await click(page, "取消");
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "read_bili_context")).toBe(1);
  await click(page, "批量总结");
  await click(page, "确定");
  await expect(page.locator(".collection-report")).toContainText(
    "已总结 2 条，跳过 0 条，失败 0 条",
  );
  expect(await count(page, "read_bili_subtitles")).toBe(2);
  expect(await count(page, "video_media")).toBe(2);
  const calls = await page.evaluate(() =>
    (window as any).__test.requests
      .filter((r: any) => r.cmd === "summarize_video")
      .map((r: any) => r.args),
  );
  expect(calls).toMatchObject([
    {
      expectedRevision: 1,
      transcript: "字幕 BV1xx411c7mD",
      title: "本地运行大模型的三种方法",
    },
    {
      expectedRevision: 1,
      transcript: "字幕 BV1xx411c7mE",
      title: "小模型的图像识别",
    },
  ]);
  await page.reload();
  await click(page, "全部视频");
  await click(page, "已总结");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await expect(longSummary(page)).toContainText("长总结正文");
  await click(page, "多选");
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await expect(page.getByRole("button", { name: "批量总结" })).toBeDisabled();
  expect(await count(page, "summarize_video")).toBe(0);
});

test("未总结可全选批量总结，成功移出列表，失败留在原分类重试", async ({
  page,
}) => {
  await twoVideos(page);
  await click(page, "全部视频");
  await click(page, "未总结");
  const rows = page.locator(".daily-index>button");
  await expect(rows).toHaveCount(2);
  await page.evaluate(() => {
    const { defaults } = (window as any).__test;
    const result = defaults.summarize_video;
    let calls = 0;
    Object.defineProperty(defaults, "summarize_video", {
      get() {
        if (++calls === 2) throw Error("总结失败");
        return result;
      },
    });
  });
  await summarySelection(page);
  await expect(page.getByRole("dialog")).toContainText(
    "已选 2 条，预计总结 2 条",
  );
  await click(page, "确定");
  await expect(page.locator(".collection-report")).toContainText(
    "已总结 1 条，跳过 0 条，失败 1 条",
  );
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("小模型的图像识别");
  await page.getByLabel("采集状态", { exact: true }).selectOption("collected");
  await expect(rows).toHaveCount(1);
  await click(page, "清除筛选");
  await summarySelection(page);
  await expect(page.getByRole("dialog")).toContainText(
    "已选 1 条，预计总结 1 条",
  );
  await click(page, "确定");
  await expect(page.getByText("暂无待总结的视频")).toBeVisible();
  await click(page, "已总结");
  await expect(rows).toHaveCount(2);
  expect(await count(page, "summarize_video")).toBe(3);
  expect(await count(page, "read_bili_context")).toBe(2);
  await page.reload();
  await click(page, "全部视频");
  await click(page, "未总结");
  await expect(page.getByText("暂无待总结的视频")).toBeVisible();
});

test("全部视频批量总结失败保留新素材，重试只处理未成功的视频", async ({
  page,
}) => {
  await twoVideos(page);
  await click(page, "全部视频");
  await page.getByLabel("采集状态", { exact: true }).selectOption("pending");
  await page.evaluate(() => {
    const t = (window as any).__test;
    const result = t.defaults.summarize_video;
    let first = true;
    Object.defineProperty(t.defaults, "summarize_video", {
      get() {
        if (first) {
          first = false;
          throw Error("模型本次生成失败");
        }
        return result;
      },
    });
  });
  await summarySelection(page);
  await click(page, "确定");
  const report = page.locator(".collection-report");
  await expect(report).toContainText("已总结 1 条，跳过 0 条，失败 1 条");
  await report.locator("summary").click();
  await expect(report.locator("li")).toContainText("模型本次生成失败");
  await expect(page.getByText("没有符合筛选条件的视频")).toBeVisible();
  await click(page, "清除筛选");
  await summarySelection(page);
  await expect(page.getByRole("dialog")).toContainText(
    "已选 2 条，预计总结 1 条",
  );
  await click(page, "确定");
  await expect(report).toContainText("已总结 1 条，跳过 1 条，失败 0 条");
  expect(await count(page, "read_bili_context")).toBe(2);
  expect(await count(page, "summarize_video")).toBe(3);
});

test("批量总结可在生成期间停止，保留当前的结果，不启动下一条", async ({
  page,
}) => {
  await twoVideos(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    const result = t.defaults.summarize_video;
    t.defaults.summarize_video = new Promise((resolve) => {
      t.finish = () => resolve(result);
    });
  });
  await summarySelection(page);
  await click(page, "确定");
  await expect(page.locator(".daily > .daily-working")).toContainText(
    "批量总结 1 / 2 · 生成长短总结",
  );
  await click(page, "停止后续任务");
  await page.evaluate(() => (window as any).__test.finish());
  await expect(page.locator(".collection-report")).toContainText(
    "已总结 1 条，跳过 0 条，失败 0 条，未处理 1 条",
  );
  expect(await count(page, "read_bili_context")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(1);
});

test("批量总结在确认后更换模型时停止，不采集或传送文字", async ({ page }) => {
  await twoVideos(page);
  await summarySelection(page);
  await page.evaluate(() => (window as any).__test.ai.revision++);
  await click(page, "确定");
  await expect(page.locator(".collection-report")).toContainText(
    "AI 设置已变更",
  );
  expect(await count(page, "read_bili_context")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
});

test("批量总结确认时未设置模型会先解释用途，取消不会丢失勾选", async ({
  page,
}) => {
  await twoVideos(page);
  await page.evaluate(() => {
    (window as any).__test.ai.configured = false;
    window.dispatchEvent(new Event("fishshow-ai-settings-saved"));
  });
  await expect(
    page.getByRole("button", { name: "设置总结模型" }),
  ).toBeVisible();
  await summarySelection(page);
  await expect(page.getByRole("dialog")).toContainText(
    "批量总结需要先设置 AI 模型",
  );
  await click(page, "取消");
  await expect(page.getByText("已选 2 / 2")).toBeVisible();
  expect(await count(page, "read_bili_context")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
});

test("批量总结遇到模型限流停止，保留已采集的素材", async ({ page }) => {
  await twoVideos(page);
  await page.evaluate(() => {
    (window as any).__test.failures.summarize_video =
      "模型接口已限流或额度不足（HTTP 429）";
  });
  await summarySelection(page);
  await click(page, "确定");
  const report = page.locator(".collection-report");
  await expect(report).toContainText("批量总结已停止");
  await expect(report).toContainText("失败 1 条，未处理 1 条");
  expect(await count(page, "summarize_video")).toBe(1);
  expect(await count(page, "read_bili_context")).toBe(1);
  await click(page, "全部视频");
  await page.getByLabel("采集状态", { exact: true }).selectOption("collected");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
});

test("批量总结复用独立笔记的字幕和本地资料，无需访问 B 站", async ({
  page,
}) => {
  await setup(page);
  await click(page, "全部视频");
  await click(page, "导入字幕或文本");
  await page.getByLabel("选择字幕文件").setInputFiles({
    name: "第一条.srt",
    mimeType: "application/x-subrip",
    buffer: Buffer.from(
      "1\n00:00:01,000 --> 00:00:05,000\n从独立笔记读取原文。\n",
    ),
  });
  await expect(page.getByLabel("视频标题")).toHaveValue("第一条");
  await click(page, "提取并保存");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await click(page, "添加视频");
  await page.getByLabel("视频标题").fill("本地片段");
  await page.getByLabel("字幕或逐字稿").fill("这是本地导入的字幕。");
  await click(page, "保存素材");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await summarySelection(page);
  await expect(page.getByRole("dialog")).not.toContainText("先采集");
  await click(page, "确定");
  await expect(page.locator(".collection-report")).toContainText("已总结 2 条");
  expect(await count(page, "read_bili_context")).toBe(0);
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "video_media")).toBe(0);
  await click(page, "已总结");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await click(page, "有笔记");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("从独立笔记读取原文");
});

test("每词最多 100 条，刷新只显示新 BV，旧条目仍在全部视频", async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel("每词最多").selectOption("100");
  await page.getByLabel("订阅关键词").fill("AI");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await page.evaluate(() => {
    const { defaults } = (window as any).__test;
    const hit = defaults.search_bili_videos[1];
    defaults.search_bili_videos = Array.from({ length: 100 }, (_, i) => ({
      ...hit,
      bvid: "BV" + String(i).padStart(10, "0"),
      title: "第 " + (i + 1) + " 个",
    }));
  });
  await click(page, "保存并搜索");
  const items = page.locator(".daily-index>button");
  await expect(items).toHaveCount(100);
  await page.reload();
  await expect(items).toHaveCount(100);
  await page.evaluate(() => {
    const { defaults } = (window as any).__test;
    defaults.search_bili_videos.unshift({
      ...defaults.search_bili_videos[1],
      bvid: "BV0000000000",
    });
  });
  await click(page, "刷新榜单");
  await expect(items).toHaveCount(2);
  const request = await page.evaluate(
    () =>
      (window as any).__test.requests.find(
        (r: any) => r.cmd === "search_bili_videos",
      ).args,
  );
  expect(request.limit).toBe(100);
  expect(request.excludeBvids).toHaveLength(100);
  expect(request.excludeBvids).toContain("BV0000000099");
  await click(page, "刷新榜单");
  await expect(page.getByText("暂无上榜视频")).toBeVisible();
  await click(page, "全部视频");
  await expect(items).toHaveCount(102);
});

test("全部视频按采集状态和本地日期筛选，可组合搜索、重置和切换分类", async ({
  page,
}) => {
  await setup(page);
  const previous = await page.evaluate(() => {
    const day = new Date();
    day.setDate(day.getDate() - 2);
    day.setHours(23, 59, 59, 0);
    (window as any).__test.defaults.search_bili_videos[1].publishedAt =
      day.getTime() / 1000;
    return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
      .map((n) => String(n).padStart(2, "0"))
      .join("-");
  });
  await page.getByLabel("发布时间").selectOption("168");
  await search(page);
  await click(page, "仅采集素材");
  await click(page, "确定");
  await expect(page.getByRole("button", { name: "重新采集" })).toBeVisible();
  await click(page, "全部视频");
  const items = page.locator(".daily-index>button");
  const status = page.getByLabel("采集状态", { exact: true });
  const start = page.getByLabel("开始日期");
  const end = page.getByLabel("结束日期");
  await expect(items).toHaveCount(2);
  await status.selectOption({ label: "未采集" });
  await expect(items).toHaveCount(1);
  await expect(items).toContainText("小模型的图像识别");
  await status.selectOption({ label: "已采集" });
  await expect(items).toHaveCount(1);
  await expect(items).toContainText("本地运行大模型的三种方法");
  await end.fill(previous);
  await expect(page.getByText("没有符合筛选条件的视频")).toBeVisible();
  await page.getByLabel("时间类型").selectOption({ label: "发布时间" });
  await start.fill(previous);
  await expect(items).toHaveCount(1);
  await expect(items).toContainText("本地运行大模型的三种方法");
  for (const width of [1320, 840, 390]) {
    await page.setViewportSize({ width, height: 820 });
    expect(
      await page
        .locator("main")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (process.env.FISHSHOW_SCREENSHOTS)
      await page.screenshot({ path: `test-results/filters-${width}.png` });
  }
  await page.getByLabel("搜索视频").fill("图像");
  await expect(items).toHaveCount(0);
  await click(page, "清除筛选");
  await expect(items).toHaveCount(2);
  await expect(start).toHaveValue("");
  await expect(end).toHaveValue("");
  await expect(status).toHaveValue("all");
  await click(page, "多选");
  await page.getByLabel("全选筛选结果（2）").check();
  await status.selectOption("pending");
  await expect(page.getByText("已选 0 / 1")).toBeVisible();
  await click(page, "每日精选");
  await expect(status).toHaveCount(0);
  await click(page, "全部视频");
  await expect(status).toHaveValue("all");
  await expect(page.getByText("已选 0 / 2")).toBeVisible();
  await click(page, "取消多选");
  await expect(items).toHaveCount(2);
});

test("只存分 P 链接算未采集，未知发布时间不匹配日期，同 BV 不再上榜", async ({
  page,
}) => {
  await setup(page);
  await click(page, "添加视频");
  await page
    .getByLabel(/B 站链接或 BV 号/)
    .fill("https://www.bilibili.com/video/BV1xx411c7mD?p=2");
  await page.getByLabel("视频标题").fill("单独保存的第二集");
  await click(page, "保存素材");
  await page.getByLabel("采集状态", { exact: true }).selectOption("pending");
  await expect(page.locator(".daily-index>button")).toContainText(
    "单独保存的第二集",
  );
  await page.getByLabel("开始日期").fill("2000-01-01");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await page.getByLabel("时间类型").selectOption("published");
  await expect(page.getByText("没有符合筛选条件的视频")).toBeVisible();
  await click(page, "每日精选");
  await page.getByLabel("订阅关键词").fill("AI");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(page.locator(".daily-index>button")).toContainText(
    "小模型的图像识别",
  );
  await click(page, "全部视频");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
});

test("仅搜索不发给模型，确认后带齐三种文字，生成图文可重开，无项目写入", async ({
  page,
}) => {
  await setup(page);
  if (process.env.FISHSHOW_SCREENSHOTS)
    await page.screenshot({ path: "test-results/onboard.png" });
  await search(page);
  expect(await count(page, "search_bili_videos")).toBe(2);
  expect(await count(page, "filter_video_titles")).toBe(0);
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await expect(page.locator(".daily-detail .daily-tag")).toHaveCount(2);
  expect(await count(page, "summarize_video")).toBe(0);
  await click(page, "采集并总结");
  await click(page, "取消");
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(page.locator(".daily-detail pre")).toContainText("长总结正文");
  await expect(page.getByRole("img", { name: /视频截图/ })).toHaveCount(3);
  const sent = await page.evaluate(
    () =>
      (window as any).__test.requests.find(
        (r: any) => r.cmd === "summarize_video",
      ).args,
  );
  expect(
    await page
      .locator(".daily-frames img")
      .first()
      .evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBe(320);
  expect(sent).toEqual({
    title: "本地运行大模型的三种方法",
    transcript: "提示词：绘制画面\n  保留文字",
    description: "官网 https://example.org/p?a=1&x=2",
    comments: ["请用新版本"],
    expectedRevision: 1,
  });
  await click(page, "收藏视频");
  await expect(page.getByRole("button", { name: "取消收藏" })).toBeVisible();
  await page.reload();
  await click(page, "本地收藏");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await click(page, "总结");
  await expect(page.locator(".daily-detail .daily-short")).toContainText(
    "三种不同配置的部署步骤。",
  );
  await expect(page.locator(".daily-detail pre")).toContainText("保留文字");
  await expect(page.getByRole("link", { name: /example.org/ })).toHaveAttribute(
    "href",
    "https://example.org/p?a=1&x=2",
  );
  if (process.env.FISHSHOW_SCREENSHOTS) {
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: "test-results/detail.png",
      animations: "disabled",
    });
  }
  await click(page, "原始资料 · 1 条评论");
  await expect(page.locator(".daily-comment")).toContainText("请用新版本");
  await expect(page.getByText(/旧版保存的评论没有置顶标记/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /置顶评论/ })).toHaveCount(0);
  expect(await count(page, "save_file")).toBe(0);
  expect(await count(page, "save_reading_proposal")).toBe(0);
});
async function checkUnifiedViews(page: Page) {
  const initial = page.viewportSize();
  const detail = page.locator(".daily-detail");
  await click(page, "全部视频");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  for (const [width, height] of [
    [1320, 860],
    [840, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const [tab, name, content] of [
      ["总结", "summary", ".daily-short"],
      ["原始资料 · 1 条评论", "transcript", ".reading-source pre"],
      ["笔记", "notes", ".reading-summary"],
    ]) {
      const button = detail.getByRole("button", { name: tab, exact: true });
      if (tab === "笔记") {
        await openNotes(page);
      } else {
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
      }
      await expect(detail.locator(content)).toBeVisible();
      await page.mouse.move(0, 0);
      const overflow = await detail.evaluate(async (el) => {
        await document.fonts.ready;
        el.scrollIntoView({ block: "start", behavior: "instant" });
        return [
          document.documentElement,
          el.closest("main")!,
          el.closest(".daily-columns")!,
          el,
        ]
          .filter((box) => box.scrollWidth > box.clientWidth)
          .map((box) => ({
            element: box.className || box.tagName,
            excess: box.scrollWidth - box.clientWidth,
          }));
      });
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(overflow, `${tab} · ${width} × ${height}`).toEqual([]);
      if (process.env.FISHSHOW_SCREENSHOTS === "1")
        await page.screenshot({
          path: `test-results/flat/unified-${name}-${width}.png`,
          animations: "disabled",
        });
      if (tab === "笔记") {
        await button.click();
        await expect(button).toHaveAttribute("aria-expanded", "false");
        await expect(detail.locator(content)).toBeHidden();
        await expect(detail.locator(".daily-short")).toBeVisible();
      }
    }
  }
  if (initial) await page.setViewportSize(initial);
}

test("同一视频的总结、字幕、笔记和评论共用详情，切换筛选和重载都不重复入库", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  const title = "本地运行大模型的三种方法";
  const transcript = [
    "00:02 先看电脑的内存和显存，再选择合适的模型大小。",
    "00:42 用图形界面下载模型，先输入一条简短的问题，确认可以正常回答。",
    "01:30 如果经常切换模型，可以用命令行列出已经下载的模型。",
    "03:15 需要接入自己的应用时，启动本地服务，检查接口地址和模型名称。",
    "05:08 用同一段文本比较三种方式的响应时间和内存占用。",
  ].join("\n");
  const short =
    "图形界面适合快速试用，命令行方便切换模型，本地接口可以接入自己的应用。";
  const long =
    "运行前先核对内存和显存。用同一段文本分别测试三种运行方式，记录响应时间和内存占用。";
  await page.evaluate(
    ({ transcript, short, long }) => {
      const { defaults } = (window as any).__test;
      defaults.read_bili_subtitles.transcript = transcript;
      Object.assign(defaults.summarize_video, { short, long, prompts: [] });
    },
    { transcript, short, long },
  );
  const detail = page.locator(".daily-detail");
  const rows = page.locator(".daily-index>button");
  const activeVideo = async () => {
    await expect(
      page.getByRole("heading", { name: "视频知识库", level: 1 }),
    ).toBeVisible();
    await expect(rows.filter({ hasText: title })).toHaveCount(1);
    await expect(rows.filter({ hasText: title })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(detail.locator(":scope > header h2")).toHaveText(title);
  };
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(detail.locator(".daily-short")).toContainText(short);
  await activeVideo();
  await expect(
    detail.getByRole("group", { name: "视频内容" }).getByRole("button"),
  ).toHaveText(["总结", "原始资料 · 1 条评论"]);
  await expect(
    detail.getByRole("button", { name: "笔记", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await openSourcesTab(page);
  await expect(transcriptText(page)).toHaveText(transcript);
  await expect(detail.locator(".daily-comment")).toContainText("请用新版本");
  await expect(
    detail.getByRole("button", { name: "笔记", exact: true }),
  ).toBeHidden();
  await activeVideo();
  await openNotes(page);
  await click(page, "保存为笔记");
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await activeVideo();
  await checkUnifiedViews(page);
  await activeVideo();
  await click(page, "原始资料 · 1 条评论");
  await expect(detail.locator(".daily-comment")).toContainText("请用新版本");
  await activeVideo();
  await click(page, "总结");
  await expect(longSummary(page)).toContainText(long);
  await click(page, "全部视频");
  for (const scope of ["有笔记", "已总结", "全部", "每日精选"]) {
    await click(page, scope);
    await expect(rows).toHaveCount(
      scope === "已总结" || scope === "有笔记" ? 1 : 2,
    );
    await activeVideo();
  }
  expect(await count(page, "read_bili_subtitles")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(1);
  expect(await count(page, "analyze_video")).toBe(0);
  await page.reload();
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: title }).click();
  await openNotes(page);
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await click(page, "总结");
  await expect(longSummary(page)).toContainText(long);
  await activeVideo();
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
});

test("旧版截图失败可以只补采画面，保留字幕、简介、评论和原有总结", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.oldFrames = t.defaults.video_media.frames;
    t.defaults.video_media.frames = [];
    t.defaults.video_media.warning =
      "未取得完整媒体，请稍后重试或选择本地视频。 该视频没有可用的 B 站预览帧。";
  });
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(longSummary(page)).toContainText("长总结正文");
  const cover = page.locator(
    ".daily-index > button[aria-pressed='true'] .daily-cover img",
  );
  await expect(cover).toHaveCount(0);
  await click(page, "仅补采画面");
  await click(page, "取消");
  expect(await count(page, "video_media")).toBe(1);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.video_media = {
      frames: t.oldFrames,
      warning: "",
      transcript: "",
    };
  });
  await click(page, "仅补采画面");
  await click(page, "确定");
  await expect(page.locator(".daily-frames img")).toHaveCount(3);
  await expect(cover).toHaveAttribute(
    "src",
    (await page.locator(".daily-frames img").nth(1).getAttribute("src"))!,
  );
  await expect(page.locator(".daily-warnings")).toHaveCount(0);
  await expect(longSummary(page)).toContainText("长总结正文");
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("提示词：绘制画面");
  await expect(page.locator(".daily-sources > pre")).toContainText("官网");
  await expect(page.locator(".daily-comment")).toContainText("请用新版本");
  expect(await count(page, "video_media")).toBe(2);
  for (const cmd of [
    "read_bili_context",
    "read_bili_subtitles",
    "summarize_video",
  ])
    expect(await count(page, cmd)).toBe(1);
  await page.reload();
  await expect(page.locator(".daily-frames img")).toHaveCount(3);
  await expect(longSummary(page)).toContainText("长总结正文");
});

test("未取得字幕时转录，AI 失败仍保存文字，重试免重复采集", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.read_bili_subtitles = {
      title: "示例",
      sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
      transcript: "",
      missing: true,
    };
    t.defaults.video_media.transcript = "本地转录文字";
    t.failures.summarize_video = "模型暂不可用";
  });
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(page.getByText("模型暂不可用")).toBeVisible();
  await openSourcesTab(page);
  await expect(
    page.locator(".daily-detail").getByText("本地转录", { exact: true }),
  ).toBeVisible();
  await expect(transcriptText(page)).toHaveText("本地转录文字");
  await expect(
    page.locator(".daily-detail").getByLabel("搜索字幕原文"),
  ).toBeVisible();
  await click(page, "总结");
  await page.evaluate(() => {
    delete (window as any).__test.failures.summarize_video;
  });
  await click(page, "生成长短总结");
  await click(page, "确定");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "video_media")).toBe(1);
  const args = await page.evaluate(
    () =>
      (window as any).__test.requests.find((r: any) => r.cmd === "video_media")
        .args,
  );
  expect(args).toMatchObject({
    transcribe: true,
    rightsConfirmed: true,
    localPath: null,
  });
});
test("未配置模型时提示先配置，清空条件后仍可订阅", async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await click(page, "视频来源");
  await click(page, "关键词订阅");
  const form = page.getByRole("region", { name: "每日精选订阅" });
  await form.getByLabel("订阅关键词").fill("AI");
  await form.getByLabel("每天自动更新榜单").uncheck();
  await form.getByLabel("AI 标题筛选条件").fill("仅教程");
  await click(page, "保存并搜索");
  await expect(page.getByRole("alert")).toContainText("请先在「AI 设置」");
  expect(await count(page, "search_bili_videos")).toBe(0);
  await form.getByLabel("AI 标题筛选条件").fill("");
  await click(page, "保存订阅");
  await expect(page.getByRole("button", { name: "刷新榜单" })).toBeVisible();
});

test("视频来源按条件筛选去重后的标题，保存条件并允许清空", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    (window as any).__test.defaults.filter_video_titles = [false, true];
  });
  await click(page, "视频来源");
  await click(page, "关键词订阅");
  const form = page.getByRole("region", { name: "每日精选订阅" });
  const filter = form.getByLabel("AI 标题筛选条件");
  const criteria = "只保留图像识别教程\n略过部署类视频";
  await form.getByLabel("订阅关键词").fill("AI，大模型");
  await form.getByLabel("每天自动更新榜单").uncheck();
  await filter.fill(criteria);
  await click(page, "保存并搜索");
  await expect(form).toContainText("AI 筛选保留 1 条，略过 1 条");
  await expect(page.getByLabel("选择视频 小模型的图像识别")).toBeVisible();
  await expect(
    page.getByLabel("选择视频 本地运行大模型的三种方法"),
  ).toHaveCount(0);
  expect(await count(page, "filter_video_titles")).toBe(1);
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
  const sent = await page.evaluate(
    () =>
      (window as any).__test.requests.find(
        (r: any) => r.cmd === "filter_video_titles",
      ).args,
  );
  expect(sent).toEqual({
    criteria,
    titles: ["本地运行大模型的三种方法", "小模型的图像识别"],
    expectedRevision: 1,
  });
  await page.reload();
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await click(page, "视频来源");
  await click(page, "关键词订阅");
  await expect(filter).toHaveValue(criteria);
  await filter.fill("   ");
  await click(page, "保存并搜索");
  await expect(
    page.getByLabel("选择视频 本地运行大模型的三种方法"),
  ).toBeVisible();
  expect(await count(page, "filter_video_titles")).toBe(0);
});

test("筛选未完成时保留上次榜单，模型变更后不向新服务发送标题", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as any).__test.defaults.filter_video_titles = [true, false];
  });
  await page.getByLabel("AI 标题筛选条件").fill("只看本地部署");
  await search(page);
  await click(page, "收藏视频");
  await expect(page.getByRole("button", { name: "取消收藏" })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__test.defaults.filter_video_titles = [];
  });
  await click(page, "刷新榜单");
  await expect(page.getByRole("alert")).toContainText("筛选结果不完整");
  expect(
    await page.evaluate(
      () =>
        (window as any).__test.requests
          .filter((r: any) => r.cmd === "filter_video_titles")
          .at(-1).args.titles,
    ),
  ).toEqual(["小模型的图像识别"]);
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await page.evaluate(() => {
    (window as any).__test.defaults.filter_video_titles = [false];
  });
  await click(page, "刷新榜单");
  await expect(page.getByText("AI 筛选保留 0 条，略过 1 条")).toBeVisible();
  await expect(page.getByText("暂无上榜视频")).toBeVisible();
  await page.evaluate(() => {
    (window as any).__test.ai.revision++;
  });
  await click(page, "刷新榜单");
  await expect(page.getByRole("alert")).toContainText("AI 服务已变更");
  expect(await count(page, "filter_video_titles")).toBe(3);
  await click(page, "本地收藏");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
});

test("每日补查只采集和总结筛选通过的标题", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    const { defaults } = (window as any).__test;
    const kept = defaults.search_bili_videos[0];
    defaults.filter_video_titles = [false, true];
    defaults.read_bili_subtitles.title = kept.title;
    defaults.read_bili_subtitles.sourceUrl =
      "https://www.bilibili.com/video/" + kept.bvid;
  });
  await page.getByLabel("订阅关键词").fill("AI");
  await page.getByLabel("AI 标题筛选条件").fill("只看图像识别的内容");
  await page.getByLabel("本地时间").selectOption("0");
  await page
    .getByRole("combobox", { name: "自动总结", exact: true })
    .selectOption("2");
  await page.getByLabel(/我有权读取这些视频/).check();
  await click(page, "保存订阅");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "filter_video_titles")).toBe(1);
  expect(await count(page, "read_bili_subtitles")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(1);
  await expect(page.locator(".daily-detail > header h2")).toHaveText(
    "小模型的图像识别",
  );
  await page.reload();
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "filter_video_titles")).toBe(0);
});

test("每日补查限制自动总结条数，重载和手动刷新均不重复调用模型", async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel("订阅关键词").fill("AI");
  await page.getByLabel("本地时间").selectOption("0");
  await page
    .getByRole("combobox", { name: "自动总结", exact: true })
    .selectOption("1");
  await page.getByLabel(/我有权读取这些视频/).check();
  await click(page, "保存订阅");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "summarize_video")).toBe(1);
  await page.reload();
  await expect(page.getByLabel("订阅关键词")).toHaveCount(0);
  await expect(page.locator(".daily-short")).toBeVisible();
  await click(page, "刷新榜单");
  await expect.poll(() => count(page, "search_bili_videos")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(0);
});
test("遇到验证停止后续搜索，保留历史，手动导入字幕不联网", async ({ page }) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    (window as any).__test.failures.search_bili_videos = "B 站要求验证";
  });
  await click(page, "刷新榜单");
  await expect(page.getByRole("alert")).toContainText("B 站要求验证");
  expect(await count(page, "search_bili_videos")).toBe(3);
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await click(page, "添加视频");
  await page.getByLabel("视频标题").fill("本地视频");
  await page.getByLabel("字幕或逐字稿").fill("提示词：\n写一个短故事");
  await click(page, "保存素材");
  await expect(page.getByRole("heading", { name: "本地视频" })).toBeVisible();
  await click(page, "总结");
  await click(page, "生成长短总结");
  await click(page, "确定");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "read_bili_context")).toBe(0);
});
test("最小窗口内使用 DeepSeek 预设，返回每日精选", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 600 });
  await setup(page);
  await click(page, "AI 设置");
  await expect(
    page.getByRole("heading", { name: "本地截图和语音转录" }),
  ).toBeVisible();
  await click(page, "使用 DeepSeek 预设");
  await expect(page.getByLabel("模型名称")).toHaveValue("deepseek-flash");
  await expect(page.getByLabel("接口地址")).toHaveValue(
    "https://api.deepseek.com/chat/completions",
  );
  await click(page, "添加密钥");
  await page.getByLabel("新 API 密钥").fill("fake-test-value");
  await click(page, "保存设置");
  await expect(page.getByText("AI 设置已保存。")).toBeVisible();
  await click(page, "返回知识库");
  await search(page);
  expect(
    await page
      .locator("main")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await click(page, "全部视频");
  await click(page, "AI 设置");
  await expect(
    page.getByRole("heading", { name: "本地截图和语音转录" }),
  ).toBeVisible();
  await expect(page.getByLabel("模型名称")).toHaveValue("deepseek-flash");
});

test("将已有字幕保存为笔记，来回打开保留修改且不重采集或发送模型", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await click(page, "仅采集素材");
  await click(page, "确定");
  await expect(
    page
      .locator(".daily-detail")
      .getByRole("button", { name: "原始资料 · 1 条评论", exact: true }),
  ).toBeVisible();
  await openNotes(page);
  await click(page, "保存为笔记");
  await click(page, "编辑笔记");
  const title = "我整理的本地部署方法";
  await page.getByLabel("笔记标题").fill(title);
  await click(page, "保存笔记");
  const detail = page.locator(".daily-detail");
  await expect(detail.locator(":scope > header h2")).toHaveText(title);
  await click(page, "总结");
  await expect(
    detail.getByRole("button", { name: "生成长短总结" }),
  ).toBeVisible();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("提示词：绘制画面");
  await openNotes(page);
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await click(page, "全部视频");
  await click(page, "有笔记");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(detail.locator(":scope > header h2")).toHaveText(title);
  await click(page, "全部");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await page.getByLabel("搜索视频", { exact: true }).fill(title);
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(detail.locator(":scope > header h2")).toHaveText(title);
  expect(await count(page, "read_bili_subtitles")).toBe(1);
  expect(await count(page, "video_media")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "analyze_video")).toBe(0);
});

test("重新采集可对照新版字幕和笔记原文，提取预览使用已保存版本", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await click(page, "仅采集素材");
  await click(page, "确定");
  const detail = page.locator(".daily-detail");
  const original = "提示词：绘制画面\n  保留文字";
  const revised = "新版字幕加入了新的部署方法。";
  await expect(transcriptText(page)).toHaveText(original);
  await openNotes(page);
  await click(page, "保存为笔记");
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await page.evaluate((text) => {
    (window as any).__test.defaults.read_bili_subtitles.transcript = text;
  }, revised);
  await click(page, "重新采集");
  await click(page, "确定");
  await expect(transcriptText(page)).toHaveText(revised);
  await click(page, "查看笔记保存的原文");
  await expect(transcriptText(page)).toHaveText(original);
  await click(page, "查看当前素材字幕");
  await expect(transcriptText(page)).toHaveText(revised);
  await openNotes(page);
  await click(page, "AI 提取");
  await expect(detail).toContainText(
    "使用笔记保存的字幕，与视频素材中的原文不同。",
  );
  await detail.locator(".ai-source summary").click();
  await expect(detail.locator(".ai-source pre")).toHaveText(original);
  expect(await count(page, "read_bili_subtitles")).toBe(2);
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "analyze_video")).toBe(0);
});

test("每日精选尚无字幕的视频可以直接手写笔记，保留原榜单视频且不采集", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await openNotes(page);
  await click(page, "新建笔记");
  const editor = page.getByRole("dialog", { name: "编辑笔记" });
  await expect(editor.getByLabel("笔记标题")).toHaveValue(
    "本地运行大模型的三种方法",
  );
  const memo = "先在本地测试部署，再做性能比较。";
  await editor.getByLabel("摘要").fill(memo);
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(page.locator(".daily-detail .reading-summary")).toHaveText(memo);
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  for (const command of [
    "read_bili_subtitles",
    "video_media",
    "summarize_video",
    "analyze_video",
  ])
    expect(await count(page, command)).toBe(0);
  await page.reload();
  await click(page, "全部视频");
  await click(page, "有笔记");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await openNotes(page);
  await expect(page.locator(".daily-detail .reading-summary")).toHaveText(memo);
  await page.getByLabel("采集状态", { exact: true }).selectOption("collected");
  await expect(page.getByText("没有符合筛选条件的视频")).toBeVisible();
  await page.getByLabel("采集状态", { exact: true }).selectOption("pending");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await click(page, "清除筛选");
  await expect(
    page.getByRole("button", { name: "有笔记", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await click(page, "全部");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "video_media")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "analyze_video")).toBe(0);
});

test("本地视频和不同分 P 各自关联原笔记，切换总结和笔记不会复制记录", async ({
  page,
}) => {
  await setup(page);
  const url = "https://www.bilibili.com/video/BV1xx411c7mD";
  for (const [index, link] of ["", url, url + "?p=2"].entries()) {
    const title = index ? "部署示例 P" + index : "本地转录";
    await click(page, "添加视频");
    if (link) await page.getByLabel("B 站链接或 BV 号（选填）").fill(link);
    await page.getByLabel("视频标题").fill(title);
    await page.getByLabel("字幕或逐字稿").fill(title + "的逐字稿。");
    await click(page, "保存素材");
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await openNotes(page);
    await click(page, "保存为笔记");
    await expect(page.getByRole("button", { name: "编辑笔记" })).toBeVisible();
    if (link)
      await expect(page.getByRole("link", { name: /原视频/ })).toHaveAttribute(
        "href",
        link,
      );
    await click(page, "总结");
    await expect(page.locator(".daily-index>button")).toHaveCount(index + 1);
    await openNotes(page);
    await expect(page.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  }
  await click(page, "有笔记");
  const rows = page.locator(".daily-index>button");
  await expect(rows).toHaveCount(3);
  for (const title of ["本地转录", "部署示例 P1", "部署示例 P2"]) {
    await rows.filter({ hasText: title }).click();
    await openSourcesTab(page);
    await expect(transcriptText(page)).toHaveText(title + "的逐字稿。");
  }
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
});
