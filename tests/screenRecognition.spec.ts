import { expect, type Page } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import { mockDesktop, test } from "./desktop";
import { openSourcesTab, openSummaryTab, transcriptText } from "./detail";

const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const panel = (page: Page) => page.getByRole("region", { name: "画面识别" });
const calls = (page: Page, command: string) =>
  page.evaluate(
    (cmd) =>
      (window as any).__test.requests
        .filter((r: any) => r.cmd === cmd)
        .map((r: any) => r.args),
    command,
  );
const address = "https://example.org/HiddenLink";

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript((address) => {
    const t = (window as any).__test;
    Object.assign(t.ai, { configured: true, model: "reader" });
    const hit = {
      bvid: "BV1xx411c7mD",
      title: "网址只出现在视频画面",
      author: "测试作者",
      publishedAt: Math.floor(Date.now() / 1000) - 20,
      views: 2048,
      duration: "04:00",
      cover: "",
    };
    const frame = (seconds: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 270;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = seconds === 40 ? "#15202b" : "#125e50";
      ctx.fillRect(0, 0, 480, 270);
      ctx.fillStyle = "white";
      ctx.font = "22px Arial";
      ctx.fillText(address, 16, 100);
      ctx.fillText(String(seconds), 16, 200);
      return { src: canvas.toDataURL("image/jpeg"), seconds };
    };
    t.frame = frame;
    Object.assign(t.defaults, {
      search_bili_videos: [hit],
      read_bili_context: { description: "教程", comments: [], warning: "" },
      read_bili_subtitles: {
        title: hit.title,
        sourceUrl: "https://www.bilibili.com/video/" + hit.bvid,
        transcript: "01:10 下载链接在屏幕上，大家可以扫码。",
      },
      video_media: { frames: [frame(40)], transcript: "", warning: "" },
      capture_recognition_frames: { frames: [frame(70)], warnings: [] },
      screen_ocr: address,
      summarize_video: {
        short: "总结成功",
        long: "教程正文",
        model: "reader",
        prompts: [],
        links: [],
      },
    });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          t.copied = value;
        },
      },
    });
  }, address);
  await page.goto("/");
  await page.getByLabel("订阅关键词").fill("教程");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await click(page, "仅采集素材");
  await click(page, "确定");
  await expect(panel(page)).toContainText(address);
});

test("采集时复用已有截图并取字幕提示附近的画面，总结不重扫也不发送图片", async ({
  page,
}) => {
  const screen = panel(page);
  await expect(screen.getByRole("button", { name: /深度扫描/ })).toBeDisabled();
  await expect(screen.getByRole("link", { name: /example\.org/ })).toHaveCount(
    0,
  );
  await expect(
    screen.getByRole("link", { name: /回看/ }).first(),
  ).toHaveAttribute("href", /[?&]t=\d+/);
  const captures = await calls(page, "capture_recognition_frames");
  expect(captures[0].source).toContain("BV1xx411c7mD");
  expect(captures[0].seconds.some((s: number) => Math.abs(s - 70) <= 5)).toBe(
    true,
  );
  const count = (await calls(page, "screen_ocr")).length;
  expect(count).toBeGreaterThan(0);
  expect(await calls(page, "summarize_video")).toHaveLength(0);
  await page.reload();
  await openSummaryTab(page);
  await click(page, "生成长短总结");
  await click(page, "确定");
  await expect(page.locator(".daily-short")).toContainText("总结成功");
  expect(await calls(page, "screen_ocr")).toHaveLength(0);
  expect(await calls(page, "capture_recognition_frames")).toHaveLength(0);
  const requests = await calls(page, "summarize_video");
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests)).not.toMatch(/HiddenLink|data:image\//);
  await openSourcesTab(page);
  await expect(screen).toContainText(address);
  for (const width of [390, 840, 1320]) {
    await page.setViewportSize({ width, height: 780 });
    expect(
      await screen.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
});

test("启用自动图片模型后总结补查，文字总结失败仍可复用画面结果", async ({
  page,
}) => {
  await page.evaluate(() => {
    const t = (window as any).__test;
    Object.assign(t.vision, {
      mode: "auto",
      configured: true,
      model: "image-reader",
      revision: 4,
      endpoint: "https://vision.example.org/v1",
    });
    t.defaults.recognize_image = "https://example.org/SeenOnScreen";
    t.failures.summarize_video = "模拟文字服务不可用";
  });
  await openSummaryTab(page);
  await click(page, "生成长短总结");
  await click(page, "确定");
  const block = page.getByRole("region", { name: "画面中的链接" });
  await expect(block).toContainText("https://example.org/SeenOnScreen");
  await expect(page.getByText(/模拟文字服务不可用/).first()).toBeVisible();
  const images = await calls(page, "recognize_image");
  expect(images).toHaveLength(2);
  expect(
    images.every(
      (request: any) =>
        request.manualConfirmed === false && request.expectedRevision === 4,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    delete (window as any).__test.failures.summarize_video;
  });
  await click(page, "生成长短总结");
  await click(page, "确定");
  await expect(page.locator(".daily-short")).toContainText("总结成功");
  expect(await calls(page, "recognize_image")).toHaveLength(2);
  expect(JSON.stringify(await calls(page, "summarize_video"))).not.toMatch(
    /SeenOnScreen|data:image/,
  );
});

test("手动选图与定时取帧，纠错、复制、重载和删除保持其他素材不变", async ({
  page,
}) => {
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.screen_ocr = "https://example.org/ChosenFrame";
  });
  const screen = panel(page);
  await click(page, "选取截图");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /识别截图/ })
    .click();
  await expect(screen).toContainText("ChosenFrame");
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.capture_recognition_frames = {
      frames: [t.frame(85)],
      warnings: [],
    };
    t.defaults.screen_ocr = "https://example.org/TimeFrame";
  });
  await click(page, "指定时间");
  const modal = page.getByRole("dialog");
  await modal.getByLabel("开始时间").fill("01:25");
  await modal.getByLabel("结束时间").fill("02:00");
  await modal.getByRole("checkbox").check();
  await click(page, "开始识别");
  await expect(modal.getByRole("alert")).toBeVisible();
  await modal.getByLabel("结束时间").fill("01:28");
  await click(page, "开始识别");
  await expect(screen).toContainText("TimeFrame");
  expect(
    (await calls(page, "capture_recognition_frames")).at(-1).seconds,
  ).toEqual([85, 87, 88]);
  await screen
    .getByRole("listitem")
    .filter({ hasText: "TimeFrame" })
    .getByRole("button", { name: "纠错" })
    .click();
  await expect(modal.getByAltText("识别原图")).toBeVisible();
  const corrected = "https://example.org/Corrected";
  await modal.getByLabel("识别文字").fill(corrected);
  await click(page, "保存纠错");
  const result = screen.getByRole("listitem").filter({ hasText: "Corrected" });
  await result.getByRole("button", { name: "复制链接" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__test.copied))
    .toBe(corrected);
  await page.reload();
  await openSourcesTab(page);
  await expect(result).toContainText("已纠错");
  await result.getByRole("button", { name: "删除" }).click();
  await click(page, "确定");
  await expect(result).toHaveCount(0);
  await expect(screen).toContainText("ChosenFrame");
  await expect(transcriptText(page)).toContainText("下载链接在屏幕上");
});

test("粘贴真实二维码截图，解码后只显示内容并可复制", async ({ page }) => {
  const value = "https://example.org/OnlyInQR";
  const svg = renderToStaticMarkup(
    createElement(QRCodeSVG, {
      xmlns: "http://www.w3.org/2000/svg",
      value,
      size: 320,
      marginSize: 4,
    }),
  );
  await click(page, "粘贴截图");
  await page.evaluate(async (svg) => {
    const image = new Image();
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!)),
    );
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([blob], "code.png", { type: "image/png" }),
    );
    (window as any).__test.defaults.screen_ocr = "";
    document.activeElement!.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true }),
    );
  }, svg);
  await expect(panel(page)).toContainText(value);
  await click(page, "复制二维码内容");
  await expect
    .poll(() => page.evaluate(() => (window as any).__test.copied))
    .toBe(value);
  expect(await calls(page, "open_web")).toEqual([]);
});

test("手动图片模型每次发送前明确确认，取消不发送，确认后只发送对应截图", async ({
  page,
}) => {
  await page.evaluate(() => {
    const t = (window as any).__test;
    Object.assign(t.vision, {
      mode: "manual",
      configured: true,
      model: "vision",
      endpoint: "http://localhost:1234/v1",
      revision: 3,
    });
    t.defaults.recognize_image = "https://example.org/VisionOnly";
  });
  const picker = page.getByRole("dialog", { name: "选取截图" });
  const consent = page.getByRole("dialog", { name: "确认操作" });
  const select = async () => {
    if (!(await picker.isVisible())) await click(page, "选取截图");
    await picker.getByRole("button", { name: /识别截图/ }).click();
    await expect(consent).toContainText("vision");
    await expect(consent).toContainText("http://localhost:1234/v1");
  };
  await select();
  await click(page, "取消");
  await expect(consent).toBeHidden();
  expect(await calls(page, "recognize_image")).toHaveLength(0);
  await select();
  await click(page, "确定");
  const result = panel(page)
    .getByRole("listitem")
    .filter({ hasText: "VisionOnly" });
  await expect(result).toContainText("vision");
  expect(await calls(page, "recognize_image")).toEqual([
    {
      image: await page
        .locator(".daily-frames img")
        .first()
        .getAttribute("src"),
      expectedRevision: 3,
      manualConfirmed: true,
    },
  ]);
});
