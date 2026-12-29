import { expect, type Page } from "@playwright/test";
import { game, mockDesktop, test, toolsProject } from "./desktop";

async function portfolio(page: Page) {
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  await expect(page.getByRole("heading", { name: "项目工作台" })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
});

test("跨项目搜索计划标题，按状态筛选并直接打开匹配的文件", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 600 });
  await page.evaluate((path) => {
    const files = (window as any).__test.all.get(path);
    files["plans.md"] += "| 地图导出 | paused | [export](plans/export.md) |\n";
    files["plans/export.md"] = "# 地图导出\n\nstatus: paused";
  }, toolsProject);
  await portfolio(page);
  await page.getByRole("searchbox", { name: "搜索项目" }).fill("地图");
  const matches = page.getByRole("complementary", { name: "匹配的计划" });
  await expect(matches.getByRole("button")).toHaveCount(2);
  await page.getByRole("button", { name: /已暂停的计划/ }).click();
  await expect(matches.getByRole("button")).toHaveCount(1);
  await expect(
    page.getByRole("article", { name: "GravelsVengeance" }),
  ).toHaveCount(0);
  await matches.getByRole("button", { name: /地图导出.*PixelBench/ }).click();
  await expect(
    page.getByRole("heading", { name: "export.md", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("当前项目", { exact: true })).toHaveValue(
    toolsProject,
  );
});

test("最近打开与本机置顶相互独立，重载后可继续上次的项目", async ({ page }) => {
  await portfolio(page);
  const cards = page.getByRole("region", { name: "所有项目" });
  const first = cards.getByRole("article").first();
  await expect(first).toContainText("GravelsVengeance");
  await cards.getByRole("button", { name: /PixelBench/ }).click();
  await expect(
    page.getByRole("heading", { name: "PixelBench", exact: true }),
  ).toBeVisible();
  await portfolio(page);
  await expect(first).toContainText("PixelBench");
  await page.getByLabel("项目排序").selectOption("added");
  await expect(first).toContainText("GravelsVengeance");
  await page.getByLabel("项目排序").selectOption("recent");
  await cards
    .getByRole("article", { name: "GravelsVengeance" })
    .getByRole("button", { name: "置顶项目" })
    .click();
  await expect(first).toContainText("GravelsVengeance");
  await page.reload();
  await portfolio(page);
  await expect(first).toContainText("GravelsVengeance");
  await first.getByRole("button", { name: "取消置顶" }).click();
  await expect(first).toContainText("PixelBench");
  await page
    .getByRole("button", { name: /上次打开.*PixelBench.*继续/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "PixelBench", exact: true }),
  ).toBeVisible();
});

test("忽略失效的最近路径和损坏的置顶偏好", async ({ page }) => {
  await page.evaluate((path) => {
    localStorage.setItem(
      "fishshow.project.recent",
      JSON.stringify(["C:/Removed", 1, path]),
    );
    localStorage.setItem("fishshow.project.pinned", "{broken");
  }, game);
  await portfolio(page);
  await expect(
    page.getByRole("button", { name: /上次打开.*GravelsVengeance/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "置顶项目" })).toHaveCount(2);
});
