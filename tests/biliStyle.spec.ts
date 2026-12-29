import { expect } from "@playwright/test";
import { mockDesktop, test } from "./desktop";

test("扫码登录支持键盘、反色与减少动效，最小窗口完整显示二维码", async ({
  page,
}) => {
  await mockDesktop(page);
  await page.setViewportSize({ width: 1320, height: 860 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "视频知识库" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "视频来源", exact: true }).click();
  await page.mouse.move(0, 0);

  const login = page.getByRole("button", { name: "扫码登录", exact: true });
  const black = "rgb(0, 0, 0)";
  const white = "rgb(255, 255, 255)";
  const pink = "rgb(255, 51, 102)";
  async function checkButton(background: string, text: string) {
    await expect(login).toHaveCSS("background-color", background);
    await expect(login).toHaveCSS("color", text);
    await expect(login).toHaveCSS("border-radius", "0px");
    await expect(login).toHaveCSS("box-shadow", "none");
  }
  await checkButton(black, white);
  await expect(login).toHaveCSS("border-top", "2px solid " + black);
  await login.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(login).toBeFocused();
  expect(await login.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  await expect(login).not.toHaveCSS("outline-width", "0px");

  await login.hover();
  await checkButton(white, black);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await login.evaluate((el) => {
      const style = getComputedStyle(el);
      return (
        style.transitionProperty === "none" ||
        style.transitionDuration.split(",").every((s) => parseFloat(s) <= 0.001)
      );
    }),
  ).toBe(true);
  await page.mouse.down();
  await checkButton(pink, white);
  await expect(login).toHaveCSS("border-top-color", pink);
  await page.mouse.up();

  const qr = page.getByRole("img", { name: "B 站登录二维码" });
  for (const viewport of [
    { width: 1320, height: 860 },
    { width: 840, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(qr).toBeVisible();
    await expect(qr).toBeInViewport({ ratio: 1 });
    expect(
      await page
        .getByRole("main")
        .evaluate((main) =>
          [document.documentElement, main].every(
            (el) => el.scrollWidth <= el.clientWidth,
          ),
        ),
    ).toBe(true);
  }
  await page.getByRole("button", { name: "取消扫码" }).click();
  await expect(qr).toHaveCount(0);
  await expect(login).toBeVisible();
});
