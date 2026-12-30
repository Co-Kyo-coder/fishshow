import { expect, type Page } from "@playwright/test";
import { game, mockDesktop, test } from "./desktop";

async function checkLayout(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  const main = page.getByRole("main");
  await expect(main).toBeVisible();
  expect(
    await main.evaluate((el) =>
      [el, document.documentElement].every(
        (box) => box.scrollWidth <= box.clientWidth,
      ),
    ),
    name,
  ).toBe(true);
  const modal = page.getByRole("dialog");
  if (await modal.isVisible()) {
    expect(
      await modal.evaluate(
        (dialog) => dialog.scrollWidth <= dialog.clientWidth,
      ),
      name,
    ).toBe(true);
  }
  if (process.env.FISHSHOW_SCREENSHOTS) {
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: `test-results/flat/${name}-${page.viewportSize()!.width}.png`,
      animations: "disabled",
    });
  }
}

for (const [width, height] of [
  [1320, 860],
  [840, 600],
  [390, 844],
]) {
  test(`工作区布局与键盘操作 · ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockDesktop(page);
    await page.goto("/");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await expect(button("每日精选")).toHaveAttribute("aria-pressed", "true");
    await button("全部视频").click();
    await expect(button("导入字幕或文本")).toBeVisible();
    await checkLayout(page, "library");
    const more = page.getByLabel("更多", { exact: true });
    await more.click();
    const menu = page.locator(".reading-menu > div");
    await expect(menu).toBeInViewport({ ratio: 1 });
    expect(
      await menu.evaluate((panel) =>
        [panel, ...panel.querySelectorAll("button")].every(
          (item) => item.scrollWidth <= item.clientWidth,
        ),
      ),
      "更多菜单的图标和文字应完整显示在边框内",
    ).toBe(true);
    await checkLayout(page, "library-menu");
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await button("每日精选").click();
    await expect(page.getByLabel("订阅关键词")).toBeVisible();
    await checkLayout(page, "daily");
    await page
      .getByRole("combobox", { name: "本地时间", exact: true })
      .selectOption("16");
    await expect(page.getByLabel("订阅预览").getByText("16:00")).toBeVisible();
    await button("添加视频").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await checkLayout(page, "dialog");
    await page.keyboard.press("Escape");
    await expect(button("添加视频")).toBeFocused();
    await button("AI 设置").click();
    await expect(page.getByLabel("模型名称")).toBeVisible();
    await checkLayout(page, "ai");
    await button("视频知识").click();
    await expect(page.getByRole("dialog")).toContainText("有未保存的修改");
    await button("确定").click();
    await expect(button("导入字幕或文本")).toBeVisible();
    await button("视频来源").click();
    await expect(button("扫码登录")).toBeVisible();
    await checkLayout(page, "inbox");
    await button("扫码登录").click();
    await expect(
      page.getByRole("img", { name: "B 站登录二维码" }),
    ).toBeVisible();
    await checkLayout(page, "qr");
    await button("取消扫码").click();
    await page.evaluate(() => {
      const state = (window as any).__test;
      Object.assign(state.account, { loggedIn: true, userId: "74400123" });
      Object.assign(state.feed, {
        enabledMentions: true,
        enabledFavorites: true,
        folders: [
          { id: "102", name: "美术" },
          { id: "208", name: "编程" },
        ],
      });
      state.feed.items = [
        {
          bvid: "BV1xx411c7mD",
          title: "制作调色板",
          url: "https://www.bilibili.com/video/BV1xx411c7mD",
          sources: ["收藏夹 · 美术", "@ 我的消息"],
          folderIds: ["102"],
          updatedAt: 1798412700,
        },
        {
          bvid: "BV1xx411c7mF",
          title: "用脚本生成地图",
          url: "https://www.bilibili.com/video/BV1xx411c7mF",
          sources: ["收藏夹 · 编程"],
          folderIds: ["208"],
          updatedAt: 1798409100,
        },
        {
          bvid: "BV1xx411c7mE",
          title: "自动拼接瓦片",
          url: "https://www.bilibili.com/video/BV1xx411c7mE",
          sources: ["@ 我的消息"],
          folderIds: [],
          updatedAt: 1798405100,
        },
      ];
      window.dispatchEvent(new Event("fishshow-bili-account"));
    });
    await expect(button("阅读视频")).toHaveCount(3);
    await page.getByLabel("选择视频 制作调色板").check();
    await page.getByLabel("自动读取收藏夹 编程").uncheck();
    await page.getByLabel("仅自动读取勾选的视频").check();
    await page.getByRole("main").evaluate((el) => el.scrollTo(0, 0));
    await checkLayout(page, "feed");
    await page
      .locator(width >= 1150 ? ".bili-connected" : ".bili-sources")
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "start" }));
    await expect(page.getByLabel("自动读取收藏夹 美术")).toBeInViewport();
    await checkLayout(page, "scope");
    await page.getByRole("main").evaluate((el) => el.scrollTo(0, 0));
    await button("关键词订阅").click();
    await expect(page.getByRole("textbox", { name: "订阅关键词" })).toBeVisible();
    await checkLayout(page, "keywords");
    await button("取消").click();
    await button("项目管理").click();
    await expect(
      page.getByRole("button", { name: /PixelBench/ }).first(),
    ).toBeVisible();
    await checkLayout(page, "portfolio");
    await page.getByLabel("当前项目").selectOption(game);
    await expect(
      page.getByRole("heading", { name: "GravelsVengeance", exact: true }),
    ).toBeVisible();
    await checkLayout(page, "overview");
    await button("项目文件").click();
    await expect(
      page.getByTitle("plans/terrain.md", { exact: true }),
    ).toBeVisible();
    await checkLayout(page, "files");
    await button("记录与搜索").click();
    await expect(page.getByLabel("项目全文搜索")).toBeVisible();
    await checkLayout(page, "records");
    await button("关闭").click();
    await page.getByTitle("plans/terrain.md", { exact: true }).click();
    await expect(page.getByLabel("T1 验证文件保存 状态")).toBeVisible();
    await expect(page.locator(".markdown")).toBeVisible();
    await checkLayout(page, "editor");
    await button("备注 T1 验证文件保存").click();
    await expect(page.getByLabel("任务备注", { exact: true })).toBeVisible();
    await checkLayout(page, "task-note");
    await button("取消").click();
  });
}

test("极简扁平风使用本地 Inter 字体、黑白反转且交互不改变卡片位置", async ({
  page,
}) => {
  await mockDesktop(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "视频知识库" })).toBeVisible();
  expect(
    await page.evaluate(
      async () =>
        (await document.fonts.load("900 24px Inter", "FishShow")).length,
    ),
  ).toBeGreaterThan(0);
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  const card = page
    .getByRole("region", { name: "所有项目" })
    .getByRole("button", { name: /PixelBench/ });
  await card.scrollIntoViewIfNeeded();
  await expect(card).toHaveCSS("padding", "32px");
  await expect(card).toHaveCSS("border", "2px solid rgb(0, 0, 0)");
  await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
  const box = await card.boundingBox();
  await card.hover();
  await expect(card).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(card).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(card).toHaveCSS("box-shadow", "none");
  await expect(card).toHaveCSS("border-radius", "0px");
  expect(await card.boundingBox()).toEqual(box);
});
