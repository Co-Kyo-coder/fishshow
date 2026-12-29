import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";

const title = "本地运行大模型的三种方法";
const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const contextRequests = (page: Page) =>
  page.evaluate(
    () =>
      (window as any).__test.requests.filter(
        ({ cmd }: { cmd: string }) => cmd === "read_bili_context",
      ).length,
  );

async function setup(page: Page) {
  await mockDesktop(page);
  await page.addInitScript((title) => {
    const bvid = "BV1xx411c7mD";
    Object.assign((window as any).__test.defaults, {
      search_bili_videos: [
        {
          bvid,
          title,
          author: "示例作者",
          duration: "11:28",
          publishedAt: Math.floor(Date.now() / 1000) - 110,
          views: 123456,
          cover: "",
        },
      ],
      read_bili_context: {
        description: "本地模型安装指南",
        comments: [{ text: "请用新版本", likes: 22, pinned: false }],
        warning: "",
      },
      read_bili_subtitles: {
        title,
        sourceUrl: "https://www.bilibili.com/video/" + bvid,
        transcript: "先检查电脑的内存和显存。",
      },
      video_media: { frames: [], transcript: "", warning: "" },
    });
  }, title);
  await page.goto("/");
  await click(page, "每日精选");
  await page.getByLabel("订阅关键词").fill("AI");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

test("置顶评论单列、可复制并持久保存，重新采集失败保留，成功取消置顶后移除", async ({
  page,
}) => {
  await setup(page);
  const pinned =
    "作者补充：请先备份配置。\n  下载地址 https://example.org/files";
  await page.evaluate((text) => {
    const state = (window as any).__test;
    state.defaults.read_bili_context.comments.push({
      text,
      likes: 1,
      pinned: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          state.copied = value;
        },
      },
    });
  }, pinned);
  const detail = page.locator(".daily-detail");
  const heading = detail.getByRole("heading", { name: /置顶评论/ });
  const original = detail.locator("pre").filter({ hasText: "作者补充" });
  const showComments = async () => {
    await click(page, "原始资料 · 2 条评论");
    await expect(heading).toBeVisible();
    await expect(original).toHaveCount(1);
    await expect(original).toHaveJSProperty("textContent", pinned);
    await expect(detail.getByText("请用新版本", { exact: true })).toHaveCount(
      1,
    );
  };

  await click(page, "仅采集素材");
  await click(page, "确定");
  await showComments();
  if (process.env.FISHSHOW_SCREENSHOTS)
    await detail.screenshot({ path: "test-results/flat/pinned-source.png" });
  await original.locator("..").getByRole("button", { name: /复制/ }).click();
  expect(await page.evaluate(() => (window as any).__test.copied)).toBe(pinned);

  await page.reload();
  await page.locator(".daily-index>button").filter({ hasText: title }).click();
  await showComments();
  expect(await contextRequests(page)).toBe(0);

  await page.evaluate(() => {
    const context = (window as any).__test.defaults.read_bili_context;
    context.comments = [];
    context.warning = "评论暂时无法读取";
  });
  await click(page, "重新采集");
  await click(page, "确定");
  await expect.poll(() => contextRequests(page)).toBe(1);
  await showComments();
  await expect(detail.getByText(/评论暂时无法读取/)).toBeVisible();

  await page.evaluate(() => {
    const context = (window as any).__test.defaults.read_bili_context;
    context.comments = [{ text: "普通评论已更新", likes: 32, pinned: false }];
    context.warning = "";
  });
  await click(page, "重新采集");
  await click(page, "确定");
  await click(page, "原始资料 · 1 条评论");
  await expect(
    detail.getByText("普通评论已更新", { exact: true }),
  ).toBeVisible();
  await expect(heading).toHaveCount(0);
  await expect(original).toHaveCount(0);
});
