import { expect, type Page } from "@playwright/test";
import { game, mockDesktop, test, toolsProject } from "./desktop";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const history = (page: Page) => page.getByRole("region", { name: "版本历史" });
async function openFile(page: Page, project: string, path: string) {
  await page.getByLabel("当前项目", { exact: true }).selectOption(project);
  await button(page, "项目文件").click();
  await page.getByTitle(path, { exact: true }).click();
}
async function edit(page: Page) {
  await openFile(page, game, "requirements/core.md");
  await button(page, "编辑").click();
  await page.getByLabel("文件内容").fill("# 新的规范\n\n更新地砖尺寸。");
  await button(page, "保存").click();
  await button(page, "版本历史").click();
}

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await button(page, "项目管理").click();
});

test("历史版本按项目区分，可对比和确认恢复，恢复本身也能撤销", async ({
  page,
}) => {
  await edit(page);
  await expect(history(page).getByLabel("版本差异")).toContainText(
    "− # 新的规范",
  );
  await expect(history(page).getByLabel("版本差异")).toContainText(
    "+ # 核心规范",
  );
  await button(page, "恢复此版本").click();
  await button(page, "取消").click();
  await expect(page.getByLabel("文件内容")).toHaveValue(/新的规范/);
  await button(page, "恢复此版本").click();
  await button(page, "确定").click();
  await expect(page.getByLabel("文件内容")).toHaveValue(/核心规范/);
  await openFile(page, toolsProject, "requirements/core.md");
  await button(page, "版本历史").click();
  await expect(history(page)).toContainText("还没有历史版本");
  await openFile(page, game, "requirements/core.md");
  await button(page, "版本历史").click();
  await expect(history(page).getByRole("option")).toHaveCount(2);
  await expect(history(page).getByRole("option").first()).toContainText(
    "恢复版本前",
  );
  await button(page, "全文").click();
  await expect(history(page).getByLabel("历史版本全文")).toContainText(
    "更新地砖尺寸",
  );
  await button(page, "清除此文件历史").click();
  await button(page, "确定").click();
  await expect(history(page)).toContainText("还没有历史版本");
});

test("确认过程中发生外部修改时拒绝覆盖，保存失败不会创建版本", async ({
  page,
}) => {
  await edit(page);
  await button(page, "恢复此版本").click();
  await page.evaluate(() =>
    (window as any).__test.externalEdit("requirements/core.md", "# 外部更新"),
  );
  await expect(page.getByLabel("文件内容")).toHaveValue("# 外部更新");
  await button(page, "确定").click();
  await expect(page.getByRole("alert")).toContainText("文件已被外部修改");
  await expect(page.getByLabel("文件内容")).toHaveValue("# 外部更新");
  await button(page, "关闭版本历史").click();
  await button(page, "版本历史").click();
  await expect(history(page).getByRole("option")).toHaveCount(1);
});

test("任务状态可回退，外部更改了计划状态后只能查看原版本", async ({ page }) => {
  await openFile(page, game, "plans/terrain.md");
  const task = page.getByLabel("T1 验证文件保存 状态");
  await task.selectOption("blocked");
  await button(page, "版本历史").click();
  await expect(history(page).getByRole("option")).toContainText("更新任务前");
  await button(page, "恢复此版本").click();
  await button(page, "确定").click();
  await expect(task).toHaveValue("todo");
  await button(page, "版本历史").click();
  await page.evaluate(() =>
    (window as any).__test.externalEdit(
      "plans/terrain.md",
      "# 外部更新\nstatus: paused",
    ),
  );
  await expect(history(page)).toContainText("请先通过计划状态菜单同步索引");
  await expect(button(page, "恢复此版本")).toBeDisabled();
});

test("历史在重新打开应用后保留，每份文件最多 20 版且未保存草稿不会被覆盖", async ({
  page,
}) => {
  await openFile(page, game, "brief.md");
  await button(page, "编辑").click();
  const field = page.getByLabel("文件内容");
  for (let i = 1; i <= 21; i++) {
    await field.fill("# 版本 " + i);
    await button(page, "保存").click();
  }
  await expect(button(page, "版本历史")).toBeEnabled();
  await page.reload();
  await button(page, "项目管理").click();
  await openFile(page, game, "brief.md");
  await button(page, "编辑").click();
  await field.fill("草稿");
  await button(page, "版本历史").click();
  await expect(history(page).getByRole("option")).toHaveCount(20);
  await expect(button(page, "恢复此版本")).toBeDisabled();
  await button(page, "全文").click();
  await expect(history(page).getByLabel("历史版本全文")).toHaveText(
    "# 版本 20",
  );
  await history(page).getByLabel("选择历史版本").selectOption({ index: 19 });
  await expect(history(page).getByLabel("历史版本全文")).toHaveText("# 版本 1");
  await expect(field).toHaveValue("草稿");
});
