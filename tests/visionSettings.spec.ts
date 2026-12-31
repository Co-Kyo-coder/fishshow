import { expect } from "@playwright/test";
import { mockDesktop, test } from "./desktop";

test("图片 AI 独立于文字配置，自动发送需要明确授权且更换模型时重置", async ({
  page,
}) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.getByRole("button", { name: "AI 设置", exact: true }).click();
  const form = page.locator(".vision-settings");
  await expect(form.locator("summary")).toContainText("仅本机");
  await form.locator("summary").click();
  const save = form.getByRole("button", { name: "保存图片识别设置" });
  const mode = form.getByLabel("图片识别方式");
  await mode.selectOption("auto");
  await form.getByLabel("图片服务地址").fill("https://example.org/v1");
  await form.getByLabel("图片模型名").fill("vision-test");
  await form.getByRole("button", { name: "添加密钥" }).click();
  await form.getByLabel("新图片 API 密钥").fill("fixture-vision-only");
  const consent = form.getByRole("checkbox");
  await expect(save).toBeDisabled();
  await consent.check();
  await expect(save).toBeEnabled();
  await form.getByLabel("图片模型名").fill("vision-new");
  await expect(consent).not.toBeChecked();
  await consent.check();
  await save.click();
  await expect(form.locator("summary")).toContainText("自动调用");
  await expect(form.getByRole("button", { name: "更换密钥" })).toBeVisible();
  await expect(page.getByLabel("模型名称", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("接口地址", { exact: true })).toHaveValue(
    "http://127.0.0.1:11434/v1",
  );
  await mode.selectOption("local");
  await save.click();
  await expect(form.locator("summary")).toContainText("仅本机");
  await page.getByRole("button", { name: "返回知识库" }).click();
  await page.getByRole("button", { name: "AI 设置", exact: true }).click();
  await form.locator("summary").click();
  await expect(mode).toHaveValue("local");
  await expect(form.getByLabel("图片模型名")).toHaveValue("vision-new");
  const requests = await page.evaluate(() =>
    (window as any).__test.requests.filter((r: any) =>
      r.cmd.startsWith("save_"),
    ),
  );
  expect(requests.map((r: any) => r.cmd)).toEqual([
    "save_vision_settings",
    "save_vision_settings",
  ]);
  expect(requests[0].args).toMatchObject({
    keyAction: "replace",
    autoConfirmed: true,
    mode: "auto",
    expectedRevision: 1,
  });
  expect(requests[1].args).toMatchObject({
    keyAction: "keep",
    autoConfirmed: false,
    mode: "local",
    expectedRevision: 2,
  });
  expect(JSON.stringify(requests)).not.toContain("fixture-vision-only");
});
