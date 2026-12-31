import { expect, type Page } from "@playwright/test";
import { game, mockDesktop, test, toolsProject } from "./desktop";

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          (window as any).__test.clip = value;
        },
      },
    });
  });
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
});

async function openSkill(page: Page) {
  await page.getByTitle("项目操作").click();
  await page.getByRole("button", { name: "文档优化技能" }).click();
  return page.getByRole("dialog", { name: "文档优化技能" });
}

test("复制指令和取消不写入项目，确认安装后可查看技能和重复检查登记", async ({
  page,
}) => {
  await page.setViewportSize({ width: 840, height: 600 });
  await page.getByLabel("当前项目", { exact: true }).selectOption(game);
  const dialog = await openSkill(page);
  await expect(dialog).toContainText(
    ".fishshow/skills/fishshow-optimize-docs/SKILL.md",
  );
  await expect(dialog).toContainText("安装本身不会整理文档");
  const install = dialog.getByRole("button", { name: "确认安装并登记" });
  await expect(install).toBeInViewport({ ratio: 1 });
  for (const prompt of [
    "优化 ShowU 文档结构",
    "只检查 ShowU 文档结构，不改文件",
  ]) {
    await dialog.getByRole("button", { name: `复制「${prompt}」` }).click();
    expect(await page.evaluate(() => (window as any).__test.clip)).toBe(prompt);
  }
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(
    await page.evaluate(() =>
      (window as any).__test.requests.some(
        (request: any) => request.cmd === "install_document_skill",
      ),
    ),
  ).toBe(false);
  await openSkill(page);
  await install.click();
  await expect(page.getByRole("status")).toContainText("已安装文档优化技能");
  await openSkill(page);
  await dialog.getByRole("button", { name: "确认补登记" }).click();
  await expect(page.getByRole("status")).toContainText("无需重复登记");
  await openSkill(page);
  await dialog.getByRole("button", { name: "查看技能" }).click();
  await expect(
    page.getByRole("heading", { name: "优化项目文档结构" }),
  ).toBeVisible();
});

test("旧项目保留自定义技能并可补登记，切换到未初始化项目不提供安装", async ({
  page,
}) => {
  await page.evaluate(
    ({ game, toolsProject }) => {
      const mock = (window as any).__test;
      mock.legacyProjects.add(game);
      mock.all.get(game)["skills/showu-optimize-docs/SKILL.md"] = "# 定制版";
      delete mock.all.get(toolsProject)["plans.md"];
      mock.failures.install_document_skill = "AGENTS.md 无法写入";
    },
    { game, toolsProject },
  );
  const current = page.getByLabel("当前项目", { exact: true });
  await current.selectOption(game);
  const dialog = await openSkill(page);
  await expect(dialog).toContainText(
    ".showu/skills/showu-optimize-docs/SKILL.md",
  );
  const register = dialog.getByRole("button", { name: "确认补登记" });
  await register.click();
  await expect(page.getByRole("alert")).toContainText("AGENTS.md 无法写入");
  await page.evaluate(() => {
    delete (window as any).__test.failures.install_document_skill;
  });
  await openSkill(page);
  await register.click();
  await expect(page.getByRole("status")).toContainText(
    "文档优化技能已就绪。已在 AGENTS.md 登记触发语",
  );
  await openSkill(page);
  await dialog.getByRole("button", { name: "查看技能" }).click();
  await expect(page.getByRole("heading", { name: "定制版" })).toBeVisible();
  await current.selectOption(toolsProject);
  await openSkill(page);
  await expect(dialog).toContainText(
    ".fishshow/skills/fishshow-optimize-docs/SKILL.md",
  );
  await expect(dialog).toContainText("请先初始化项目");
  await expect(dialog.getByRole("button", { name: /确认/ })).toHaveCount(0);
});

test("年度索引断链仍可安装并复制检查指令，监听刷新保留安装结果与警告", async ({
  page,
}) => {
  await page.evaluate((path) => {
    const mock = (window as any).__test;
    mock.all.get(path)["plans.md"] += "\n[2025](plans/indexes/2025.md)";
  }, game);
  await page.getByLabel("当前项目", { exact: true }).selectOption(game);
  await expect(
    page.getByRole("heading", { name: "无法读取项目总览" }),
  ).toBeVisible();
  const skill = page.getByRole("button", { name: "文档优化技能" });
  await skill.click();
  await page.getByRole("button", { name: "确认安装并登记" }).click();
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("已安装文档优化技能");
  await expect(notice).toContainText("历史索引缺失：plans/indexes/2025.md");
  const reads = () =>
    page.evaluate(
      () =>
        (window as any).__test.requests.filter(
          (r: any) => r.cmd === "list_files",
        ).length,
    );
  const before = await reads();
  await page.evaluate(() =>
    (window as any).__test.externalEdit("brief.md", "外部更新"),
  );
  await expect.poll(reads).toBeGreaterThan(before);
  await skill.click();
  const prompt = "只检查 ShowU 文档结构，不改文件";
  await page.getByRole("button", { name: `复制「${prompt}」` }).click();
  expect(await page.evaluate(() => (window as any).__test.clip)).toBe(prompt);
  await page.getByRole("button", { name: "取消" }).click();
  await expect(notice).toContainText("已安装文档优化技能");
  await expect(notice).toContainText("历史索引缺失");
  await page.getByRole("button", { name: "查看项目文件" }).click();
  await expect(page.getByRole("button", { name: "添加需求模块" })).toHaveCount(
    0,
  );
});
