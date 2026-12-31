import { expect, type Page } from "@playwright/test";
import { game, mockDesktop, test, toolsProject } from "./desktop";

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

async function openGame(page: Page) {
  await page.getByLabel("当前项目", { exact: true }).selectOption(game);
  await expect(
    page.getByRole("heading", { name: "GravelsVengeance", exact: true }),
  ).toBeVisible();
}

async function openFile(page: Page, path: string) {
  const file = page.getByTitle(path, { exact: true });
  if (!(await file.isVisible()))
    await page.getByRole("button", { name: "项目文件", exact: true }).click();
  await file.click();
}

test("仅旧项目可升级，取消后可切换项目再确认并打开原需求", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 600 });
  await page.evaluate(
    (path) => (window as any).__test.legacyProjects.add(path),
    game,
  );
  await openGame(page);
  const upgrade = page.getByRole("button", { name: "升级到 FishShow" });
  const confirm = page.getByRole("dialog", { name: "确认操作" });
  await expect(upgrade).toBeInViewport({ ratio: 1 });
  await upgrade.click();
  await expect(confirm).toContainText("原 .showu 会保留为备份");
  await expect(confirm).toContainText(".fishshow");
  await expect(confirm).toContainText("AGENTS.md 和 CLAUDE.md");
  await expect(confirm).toContainText("在 AGENTS.md 登记文档优化技能");
  await expect(confirm).toContainText(".fishshow/upgrade-backup/");
  await expect(confirm).toContainText("若缺少 AGENTS.md，将新建一份");
  await expect(confirm.getByRole("button", { name: "确定" })).toBeInViewport({
    ratio: 1,
  });
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(upgrade).toBeEnabled();
  await page.getByLabel("当前项目", { exact: true }).selectOption(toolsProject);
  await expect(
    page.getByRole("heading", { name: "PixelBench", exact: true }),
  ).toBeVisible();
  await expect(upgrade).toHaveCount(0);
  await openGame(page);
  await upgrade.click();
  await confirm.getByRole("button", { name: "确定" }).click();
  await expect(page.getByRole("status")).toContainText(
    "已复制 5 个文件到 .fishshow",
  );
  await expect(upgrade).toHaveCount(0);
  const requests = await page.evaluate(() =>
    (window as any).__test.requests.filter(
      (r: any) => r.cmd === "upgrade_project",
    ),
  );
  expect(requests).toEqual([{ cmd: "upgrade_project", args: { path: game } }]);
  await openFile(page, "requirements/core.md");
  await expect(page.getByText("保持现有像素尺寸。")).toBeVisible();
});

test("旧项目缺少配置也能升级，失败可重试，成功后保留警告并刷新文件", async ({
  page,
}) => {
  await page.evaluate((path) => {
    const mock = (window as any).__test;
    mock.legacyProjects.add(path);
    delete mock.all.get(path)["config.json"];
    mock.failures.upgrade_project = "磁盘空间不足";
  }, game);
  await openGame(page);
  const upgrade = page.getByRole("button", { name: "升级到 FishShow" });
  const confirm = page.getByRole("dialog", { name: "确认操作" });
  await expect(page.getByRole("button", { name: "初始化项目" })).toBeVisible();
  await upgrade.click();
  await confirm.getByRole("button", { name: "确定" }).click();
  await expect(page.getByRole("alert")).toContainText("磁盘空间不足");
  await expect(upgrade).toBeEnabled();
  await page.evaluate(() => {
    const mock = (window as any).__test;
    delete mock.failures.upgrade_project;
    mock.upgradeWarning = "请检查 AGENTS.md";
  });
  await upgrade.click();
  await confirm.getByRole("button", { name: "确定" }).click();
  await expect(page.getByRole("alert")).toContainText("已升级到 FishShow");
  await expect(page.getByRole("alert")).toContainText("请检查 AGENTS.md");
  await expect(upgrade).toHaveCount(0);
  await expect(page.getByRole("button", { name: /地图拼接/ })).toBeVisible();
});

test("项目工作台按名称筛选，再用键盘进入选中的项目", async ({ page }) => {
  const portfolio = page.getByRole("region", { name: "所有项目" });
  const search = page.getByRole("searchbox", { name: "搜索项目" });
  await expect(portfolio).toContainText("GravelsVengeance");
  await expect(portfolio).toContainText("PixelBench");
  await search.fill("pixelbench");
  await expect(portfolio).not.toContainText("GravelsVengeance");
  const card = portfolio.getByRole("button", { name: /PixelBench/ });
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "PixelBench", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "当前项目", exact: true }),
  ).toHaveValue(toolsProject);
});

test("最小桌面窗口可以切换两个工作区并开始导入", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 600 });
  await expect(page.getByRole("heading", { name: "项目工作台" })).toBeVisible();
  await page.getByRole("button", { name: "视频知识", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "视频知识库", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "每日精选", exact: true }).click();
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
  const start = page.getByRole("button", { name: "导入字幕或文本" });
  await start.scrollIntoViewIfNeeded();
  const bounds = await start.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(840);
  await start.click();
  await expect(page.getByLabel("字幕或逐字稿")).toBeVisible();
});

test("每日精选订阅草稿可返回继续填写，切换工作区前须确认放弃", async ({
  page,
}) => {
  await page.getByRole("button", { name: "视频知识", exact: true }).click();
  await page.getByRole("button", { name: "每日精选", exact: true }).click();
  const keywords = page.getByLabel("订阅关键词");
  await keywords.fill("地图，瓦片");
  await page.getByRole("button", { name: "AI 设置", exact: true }).click();
  await page.getByRole("button", { name: "返回知识库" }).click();
  await expect(keywords).toHaveValue("地图，瓦片");
  const projects = page.getByRole("button", { name: "项目管理", exact: true });
  const confirm = page.getByRole("dialog", { name: "确认操作" });
  await projects.click();
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(keywords).toHaveValue("地图，瓦片");
  await projects.click();
  await confirm.getByRole("button", { name: "确定" }).click();
  await expect(page.getByRole("heading", { name: "项目工作台" })).toBeVisible();
});

test("项目计划、任务状态和 Markdown 编辑使用同一个文件", async ({ page }) => {
  await openGame(page);
  await openFile(page, "plans/terrain.md");
  const select = page.getByLabel("T1 验证文件保存 状态");
  await select.selectOption("blocked");
  await expect
    .poll(() =>
      page.evaluate(
        (path) => (window as any).__test.all.get(path)["plans/terrain.md"],
        game,
      ),
    )
    .toContain("status: blocked");
  await select.selectOption("done");
  await expect
    .poll(() =>
      page.evaluate(
        (path) => (window as any).__test.all.get(path)["plans/terrain.md"],
        game,
      ),
    )
    .toContain("- [x] T1");
});

test("外部修改会保留草稿并提示重新读取，切换主导航可取消", async ({ page }) => {
  await openGame(page);
  await openFile(page, "requirements/core.md");
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const field = page.getByLabel("文件内容");
  await field.fill("# 尚未保存的草稿");
  await page.evaluate(() =>
    (window as any).__test.externalEdit(
      "requirements/core.md",
      "# 更新后的需求",
    ),
  );
  await expect(page.getByText(/磁盘内容已变化/)).toBeVisible();
  await expect(field).toHaveValue("# 尚未保存的草稿");
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "视频知识", exact: true }).click();
  await page
    .getByRole("dialog", { name: "确认操作" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect(field).toHaveValue("# 尚未保存的草稿");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await page
    .getByRole("dialog", { name: "确认操作" })
    .getByRole("button", { name: "确定" })
    .click();
  await expect(field).toHaveValue("# 更新后的需求");
});

test("计划筛选与需求冲突检查", async ({ page }) => {
  await openGame(page);
  const filters = page.getByRole("group", { name: "计划状态筛选" });
  await filters.getByRole("button", { name: /已完成/ }).click();
  await expect(page.getByRole("button", { name: /地图拼接/ })).toHaveCount(0);
  await filters.getByRole("button", { name: /进行中/ }).click();
  await expect(page.getByRole("button", { name: /地图拼接/ })).toBeVisible();
  await page.getByRole("button", { name: "新建计划" }).click();
  const modal = page.getByRole("dialog", { name: "新建计划" });
  const submit = modal.getByRole("button", { name: "创建计划", exact: true });
  await expect(submit).toBeDisabled();
  await modal.getByLabel("冲突检查结论").selectOption("conflict");
  await expect(modal).toContainText("停止创建和开发");
  await expect(submit).toBeDisabled();
  const requests = await page.evaluate(() => (window as any).__test.requests);
  expect(requests.some((r: any) => r.cmd === "create_plan")).toBe(false);
});
