import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";

const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const list = (page: Page) => page.locator(".daily-index > button");
const tags = (page: Page) => page.getByRole("group", { name: "自定义标签" });
const filter = (page: Page) => page.getByLabel("按标签筛选");
const dialog = (page: Page) => page.getByRole("dialog");
const calls = (page: Page) =>
  page.evaluate(() =>
    (window as any).__test.requests
      .filter((r: any) => r.cmd === "match_video_tags")
      .map((r: any) => r.args),
  );

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const t = (window as any).__test;
    Object.assign(t.ai, { configured: true, model: "reader" });
    const hit = {
      bvid: "BV1xx411c7mD",
      title: "本地运行大模型",
      author: "测试作者",
      publishedAt: Math.floor(Date.now() / 1000) - 60,
      views: 9000,
      duration: "08:25",
      cover: "",
      tags: [" AI ", "部署", "ai"],
    };
    Object.assign(t.defaults, {
      search_bili_videos: [
        hit,
        {
          ...hit,
          bvid: "BV1xx411c7mE",
          title: "模型发布会",
          tags: ["AI", "资讯"],
          views: 4000,
        },
        {
          ...hit,
          bvid: "BV1xx411c7mF",
          title: "教程预告",
          tags: [],
          views: 2000,
        },
      ],
      read_bili_tags: ["硬件", "安装"],
      read_bili_context: {
        tags: ["部署", "推理"],
        description: "翻译模型",
        comments: [],
        warning: "",
      },
      read_bili_subtitles: {
        sourceUrl: "https://www.bilibili.com/video/" + hit.bvid,
        title: hit.title,
        transcript: "在本机部署",
        tags: ["部署", "推理"],
      },
      video_media: { frames: [], transcript: "", warning: "" },
      match_video_tags: [true, false],
    });
  });
  await page.goto("/");
});

async function search(page: Page) {
  await page.getByLabel("订阅关键词").fill("模型");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await expect(list(page)).toHaveCount(3);
}

test("搜索平台标签、手动添加、重采、刷新与筛选互不覆盖", async ({ page }) => {
  await search(page);
  const platform = page.getByRole("group", { name: "B 站标签" });
  await expect(
    platform.getByRole("button", { name: "AI", exact: true }),
  ).toHaveCount(1);
  await platform.getByText("AI", { exact: true }).click();
  await expect(list(page)).toHaveCount(2);
  await filter(page).selectOption("");
  await click(page, "添加标签");
  await dialog(page).getByLabel("自定义标签").fill("  本地   实操  ");
  await click(page, "确认添加");
  await expect(tags(page)).toContainText("本地 实操");
  await click(page, "仅采集素材");
  await click(page, "确定");
  await expect(platform).toContainText("推理");
  await expect(tags(page)).toContainText("本地 实操");
  await click(page, "更新 B 站标签");
  await expect(platform).toContainText("硬件");
  await page.reload();
  await click(page, "全部视频");
  await filter(page).selectOption({ label: "本地 实操（1）" });
  await expect(list(page)).toHaveCount(1);
  await expect(platform).toContainText("安装");
  await click(page, "清除筛选");
  await page.getByLabel("搜索视频").fill("本地 实操");
  await expect(list(page)).toHaveCount(1);
  await click(page, "移除标签 本地 实操");
  await click(page, "确认移除");
  await expect(list(page)).toHaveCount(0);
  await click(page, "清除筛选");
  await expect(list(page)).toHaveCount(3);
  expect(await calls(page)).toEqual([]);
});

test("多选 AI 只处理已勾选的视频，并且只标记命中项", async ({ page }) => {
  await search(page);
  await click(page, "多选");
  await page.getByLabel("选择视频 教程预告").check();
  await filter(page).selectOption("tags:ai");
  await expect(page.getByText("已选 0 / 2")).toBeVisible();
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await click(page, "批量打标");
  await dialog(page).getByRole("button", { name: "AI 打标" }).click();
  await dialog(page).getByLabel("自定义标签").fill("动手做");
  await expect(
    dialog(page).getByRole("button", { name: "按规则打标" }),
  ).toBeDisabled();
  await dialog(page).getByLabel("筛选规则").fill("只保留部署实操");
  await expect(dialog(page)).toContainText("reader");
  await expect(dialog(page)).toContainText("最多 1 次请求");
  for (const width of [390, 840, 1320]) {
    await page.setViewportSize({ width, height: 860 });
    for (const el of [
      dialog(page),
      page.getByRole("main", { includeHidden: true }),
      page.locator(".video-list-controls"),
    ])
      expect(
        await el.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    if (process.env.FISHSHOW_SCREENSHOTS)
      await page.screenshot({ path: `test-results/tags-ai-${width}.png` });
  }
  await click(page, "按规则打标");
  await expect(page.getByText(/AI 打标完成/)).toContainText("未命中 1 条");
  await expect(tags(page)).toContainText("动手做");
  expect(await calls(page)).toEqual([
    {
      tag: "动手做",
      criteria: "只保留部署实操",
      expectedRevision: 1,
      videos: [
        {
          title: "本地运行大模型",
          author: "测试作者",
          tags: ["AI", "部署"],
          description: "",
          summary: "",
          transcript: "",
        },
        {
          title: "模型发布会",
          author: "测试作者",
          tags: ["AI", "资讯"],
          description: "",
          summary: "",
          transcript: "",
        },
      ],
    },
  ]);
  await filter(page).selectOption("");
  await expect(list(page).filter({ hasText: "动手做" })).toHaveCount(1);
  if (process.env.FISHSHOW_SCREENSHOTS)
    await page.screenshot({ path: "test-results/tags-library.png" });
  await click(page, "多选");
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await click(page, "批量打标");
  await dialog(page).getByLabel("自定义标签").fill("动手做");
  await expect(dialog(page)).toContainText("已有 1 条视频");
  await click(page, "确认添加");
  await expect(list(page).filter({ hasText: "动手做" })).toHaveCount(3);
  expect(await calls(page)).toHaveLength(1);
});

test("多选模式下的详情入口只发勾选项，支持过滤及批量移除", async ({ page }) => {
  await search(page);
  await click(page, "多选");
  await expect(
    page.getByRole("button", { name: "AI 批量打标" }),
  ).toBeDisabled();
  await page.getByLabel("选择视频 模型发布会").check();
  await page.getByLabel("选择视频 教程预告").check();
  await page.evaluate(() => {
    (window as any).__test.defaults.match_video_tags = [true, true];
  });
  await click(page, "AI 批量打标");
  await dialog(page).getByLabel("自定义标签").fill("看预告");
  await dialog(page).getByLabel("筛选规则").fill("只看预告和发布会");
  await click(page, "按规则打标");
  await expect(list(page).filter({ hasText: "看预告" })).toHaveCount(2);
  expect((await calls(page))[0].videos.map((v: any) => v.title)).toEqual([
    "模型发布会",
    "教程预告",
  ]);
  await filter(page).selectOption("customTags:看预告");
  await click(page, "多选");
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await click(page, "批量打标");
  await click(page, "移除标签");
  await dialog(page).getByLabel("自定义标签").selectOption("看预告");
  await click(page, "确认移除");
  await expect(page.getByText("没有符合筛选条件的视频")).toBeVisible();
  await filter(page).selectOption("untagged");
  await expect(list(page)).toHaveCount(1);
  await expect(list(page)).toContainText("教程预告");
});

test("单条字幕笔记可按规则打标，异常响应与停止都不写入标签", async ({
  page,
}) => {
  await click(page, "全部视频");
  await click(page, "读取 B 站视频");
  await page.getByLabel("视频链接或 BV 号").fill("BV1xx411c7mD");
  await page.getByLabel("允许联网读取这个视频的字幕").check();
  await click(page, "读取并保存");
  await expect(page.getByRole("group", { name: "B 站标签" })).toContainText(
    "推理",
  );
  await click(page, "AI 打标");
  await dialog(page).getByLabel("自定义标签").fill("自学");
  await dialog(page).getByLabel("筛选规则").fill("包含部署步骤");
  await click(page, "按规则打标");
  await expect(dialog(page).getByRole("alert")).toContainText("未更改标签");
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.match_video_tags = new Promise((resolve) => {
      t.complete = () => resolve([true]);
    });
  });
  await click(page, "按规则打标");
  await expect.poll(async () => (await calls(page)).length).toBe(2);
  await click(page, "停止打标");
  await page.evaluate(() => (window as any).__test.complete());
  await expect(dialog(page)).toHaveCount(0);
  await expect(tags(page)).not.toContainText("自学");
  await click(page, "AI 打标");
  await dialog(page).getByLabel("自定义标签").fill("自学");
  await dialog(page).getByLabel("筛选规则").fill("包含部署步骤");
  await click(page, "按规则打标");
  await expect(tags(page)).toContainText("自学");
  expect((await calls(page))[2].videos[0].transcript).toBe("在本机部署");
  await page.reload();
  await click(page, "全部视频");
  await click(page, "有笔记");
  await expect(list(page)).toHaveCount(1);
  await expect(tags(page)).toContainText("自学");
});

test("添加分 P 链接时同步标签，收藏中可筛选，获取失败保留原值", async ({
  page,
}) => {
  await click(page, "添加视频");
  await page
    .getByLabel("B 站链接或 BV 号")
    .fill("https://www.bilibili.com/video/BV1xx411c7mD?p=2");
  await click(page, "保存素材");
  const platform = page.getByRole("group", { name: "B 站标签" });
  await expect(platform).toContainText("硬件");
  await click(page, "收藏视频");
  await expect(page.getByRole("button", { name: "取消收藏" })).toBeVisible();
  await click(page, "本地收藏");
  await filter(page).selectOption("tags:安装");
  await expect(list(page)).toHaveCount(1);
  await page.evaluate(() => {
    (window as any).__test.failures.read_bili_tags = "网络异常";
  });
  await click(page, "更新 B 站标签");
  await expect(page.getByRole("alert")).toContainText("网络异常");
  await expect(platform).toContainText("硬件");
});
