import { expect } from "@playwright/test";
import { game, mockDesktop, test } from "./desktop";
test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  await page.getByLabel("当前项目").selectOption(game);
  await expect(
    page.getByRole("heading", { name: "GravelsVengeance", exact: true }),
  ).toBeVisible();
});
test("快速记录原话再从任务或需求中检索", async ({ page }) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  if (process.env.FISHSHOW_SCREENSHOTS)
    await page.screenshot({ path: "test-results/project.png" });
  await button("记录与搜索").click();
  await button("记一条").click();
  await page
    .getByLabel("记录原文")
    .fill("保留所有跳转地址。\n  不要移除查询参数。");
  await page.getByLabel("信息来源（选填）").fill("讨论记录");
  await button("保存记录").click();
  const modal = page.getByRole("dialog", { name: "项目记录与搜索" });
  await expect(modal).toContainText("保留所有跳转地址");
  await modal.getByLabel("项目全文搜索").fill("TILE-001 地砖");
  await modal.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(modal).toContainText("requirements/core.md");
  await modal.getByLabel("项目全文搜索").fill("讨论 查询参数");
  await modal.getByRole("button", { name: "搜索", exact: true }).click();
  await modal.locator(".record-row").first().click();
  await button("编辑").click();
  await expect(page.getByLabel("文件内容")).toHaveValue(
    /保留所有跳转地址。\n  不要移除查询参数。/,
  );
});
test("在总览直接标注阻塞、更新任务状态、保留备注，改动进入历史", async ({
  page,
}) => {
  await page.getByRole("button", { name: /任务清单/ }).click();
  const task = page.getByLabel("T1 验证文件保存 状态");
  await task.selectOption("blocked");
  await page.getByLabel("任务备注").fill("等待接口文档");
  await page.getByRole("button", { name: "保存任务" }).click();
  await expect(task).toHaveValue("blocked");
  await expect(page.locator(".task-attention")).toContainText("等待接口文档");
  await task.selectOption("doing");
  await expect(task).toHaveValue("doing");
  await page.getByLabel("搜索任务").fill("接口");
  await expect(page.locator(".board-row")).toHaveCount(1);
  await page.getByRole("button", { name: "交接摘要" }).click();
  await expect(page.getByLabel("交接内容")).toHaveValue(
    /进行中 · T1 验证文件保存（等待接口文档）/,
  );
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.locator(".board-row strong").first().click();
  await page.getByRole("button", { name: "版本历史" }).click();
  await expect(
    page.getByRole("region", { name: "版本历史" }).getByRole("option"),
  ).toHaveCount(2);
});

test("项目文件和总览共享项目记录，全文搜索不受文件名筛选限制", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("项目文件").click();
  await page.getByLabel("筛选文件").fill("config.json");
  await button("记录与搜索").click();
  await button("记一条").click();
  await page.getByLabel("记录原文").fill("导出地图时保留透明度");
  await button("保存记录").click();
  const modal = page.getByRole("dialog", { name: "项目记录与搜索" });
  await expect(modal).toContainText("导出地图时保留透明度");
  await button("关闭").click();
  await expect(page.getByLabel("筛选文件")).toHaveValue("config.json");
  await button("项目总览").click();
  await button("记录与搜索").click();
  await modal.getByLabel("项目全文搜索").fill("透明度");
  await button("搜索").click();
  await expect(modal.locator(".record-row")).toHaveCount(1);
  await modal.locator(".record-row").click();
  await expect(page.locator(".markdown")).toContainText("导出地图时保留透明度");
});

test("任务文件可直接标记受阻和编辑备注，任务清单共用同一份备注", async ({
  page,
}) => {
  await page.getByTitle("plans/terrain.md").click();
  const status = page.getByLabel("T1 验证文件保存 状态");
  const edit = page.getByRole("button", { name: "备注 T1 验证文件保存" });
  await status.selectOption("blocked");
  await expect(status).toHaveValue("blocked");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await edit.click();
  await page.getByLabel("任务备注", { exact: true }).fill("等待测试数据");
  await page.getByRole("button", { name: "保存任务" }).click();
  await expect(page.locator(".task-panel")).toContainText("等待测试数据");
  await page.getByRole("button", { name: "返回项目总览" }).click();
  await page.getByRole("button", { name: /任务清单/ }).click();
  await expect(status).toHaveValue("blocked");
  await edit.click();
  await expect(page.getByLabel("任务备注", { exact: true })).toHaveValue(
    "等待测试数据",
  );
  await page.getByLabel("任务备注", { exact: true }).fill("已拿到测试数据");
  await page.getByRole("button", { name: "保存任务" }).click();
  await page
    .locator(".board-row")
    .filter({ hasText: "已拿到测试数据" })
    .locator("strong")
    .click();
  await expect(page.locator(".task-panel")).toContainText("已拿到测试数据");
});

test("打开备注期间任务被外部修改，保存被阻止并保留备注草稿", async ({
  page,
}) => {
  await page.getByTitle("plans/terrain.md").click();
  await page.getByRole("button", { name: "备注 T1 验证文件保存" }).click();
  await page.getByLabel("任务备注", { exact: true }).fill("请核对分支");
  await page.evaluate(() =>
    (window as any).__test.externalEdit(
      "plans/terrain.md",
      "# 地图拼接\n\nstatus: active\n\n## 任务\n\n- [ ] T3 新任务",
    ),
  );
  await expect(page.getByRole("dialog")).toContainText(
    "任务在编辑期间发生变化",
  );
  await expect(page.getByRole("button", { name: "保存任务" })).toBeDisabled();
  await expect(page.getByLabel("任务备注", { exact: true })).toHaveValue(
    "请核对分支",
  );
});
