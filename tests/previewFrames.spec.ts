import { expect, type Locator, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";
import { openSourcesTab, transcriptText } from "./detail";

const bvid = "BV1xx411c7mD";
const url = "https://www.bilibili.com/video/" + bvid;
const transcript = "测试字幕：先检查开头，再对照中段和结尾的画面。";
const description = "预览图裁剪测试简介";
const pinned = "作者补充：最后一段有完整示例。";
const comment = "对照画面后看得更清楚了。";
const samples = [
  { tile: 16, seconds: 96, stamp: "01:36", rgb: [220, 40, 40] },
  { tile: 49, seconds: 294, stamp: "04:54", rgb: [40, 220, 40] },
  { tile: 81, seconds: 486, stamp: "08:06", rgb: [40, 40, 220] },
];

function centerColor(image: Locator) {
  return image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const x = Math.floor(img.naturalWidth / 2);
    const y = Math.floor(img.naturalHeight / 2);
    ctx.drawImage(img, x, y, 1, 1, 0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
}

async function checkCover(page: Page) {
  const cover = page.locator(".daily-index .daily-cover img");
  await expect(cover).toBeVisible();
  // A resized thumbnail and the original frame should both be green.
  const [red, green, blue] = await centerColor(cover);
  expect(green).toBeGreaterThan(160);
  expect(Math.max(red, blue)).toBeLessThan(100);
}

async function checkMaterials(page: Page) {
  await openSourcesTab(page);
  await expect(transcriptText(page)).toHaveText(transcript);
  await expect(page.locator(".daily-sources > pre")).toHaveText(description);
  await expect(page.locator(".daily-pinned pre")).toHaveText(pinned);
  await expect(page.locator(".daily-comments pre")).toHaveText(comment);
  const frames = page.locator(".daily-frames button");
  await expect(frames).toHaveText(samples.map((sample) => sample.stamp));
  for (const [i, sample] of samples.entries()) {
    const image = frames
      .nth(i)
      .getByRole("img", { name: "视频截图 " + (i + 1) });
    const color = await centerColor(image);
    await expect(image).toHaveJSProperty("naturalWidth", 480);
    await expect(image).toHaveJSProperty("naturalHeight", 270);
    // The sheet and each crop are JPEG encoded. Allow minor channel drift.
    sample.rgb.forEach((value, n) => {
      expect(Math.abs(color[n] - value)).toBeLessThan(8);
    });
  }
}

test("预览图裁出三个时刻并支持放大跳转，缺封面时用中间帧，重载和多选后保留", async ({
  page,
}) => {
  await mockDesktop(page);
  await page
    .context()
    .route("https://www.bilibili.com/**", (route) => route.abort());
  await page.goto("/");
  await page.evaluate(
    ({ bvid, url, samples, transcript, description, pinned, comment }) => {
      const sheet = document.createElement("canvas");
      sheet.width = 4800;
      sheet.height = 2700;
      const ctx = sheet.getContext("2d")!;
      const crops = samples.map(({ tile, seconds, rgb }) => {
        const width = 480,
          height = 270;
        const x = (tile % 10) * width,
          y = Math.floor(tile / 10) * height;
        ctx.fillStyle = "rgb(" + rgb.join(",") + ")";
        ctx.fillRect(x, y, width, height);
        return { x, y, width, height, seconds };
      });
      const title = "本地预览图样例";
      Object.assign((window as any).__test.defaults, {
        search_bili_videos: [
          {
            title,
            bvid,
            author: "示例作者",
            views: 20000,
            publishedAt: Math.floor(Date.now() / 1000) - 60,
            duration: "09:45",
            cover: "",
          },
        ],
        read_bili_subtitles: { title, sourceUrl: url, transcript },
        read_bili_context: {
          description,
          comments: [
            { text: pinned, likes: 5, pinned: true },
            { text: comment, likes: 42, pinned: false },
          ],
          warning: "",
        },
        video_media: {
          sheets: [{ src: sheet.toDataURL("image/jpeg"), crops }],
          frames: [],
          transcript: "",
          warning: "",
        },
        open_web: null,
      });
    },
    { bvid, url, samples, transcript, description, pinned, comment },
  );
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("每日精选");
  await page.getByLabel("订阅关键词").fill("预览");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click("保存并搜索");
  await click("仅采集素材");
  await click("确定");
  await expect(page.locator(".daily-frames img")).toHaveCount(3);
  await checkCover(page);
  await checkMaterials(page);

  for (const [i, sample] of samples.entries()) {
    const frame = page.locator(".daily-frames button").nth(i);
    const src = await frame.locator("img").getAttribute("src");
    await frame.click();
    const zoom = page.getByRole("dialog", { name: "画面 · " + sample.stamp });
    await expect(zoom.getByRole("img", { name: "放大画面" })).toHaveAttribute(
      "src",
      src!,
    );
    const jump = zoom.getByRole("link", { name: "跳到视频该时刻" });
    await expect(jump).toHaveAttribute("href", url + "?t=" + sample.seconds);
    await jump.click();
    await zoom.getByRole("button", { name: "关闭" }).click();
  }
  const jumps = await page.evaluate(() =>
    (window as any).__test.requests
      .filter((r: any) => r.cmd === "open_web")
      .map((r: any) => r.args.url),
  );
  expect(jumps).toEqual(samples.map((sample) => url + "?t=" + sample.seconds));

  // The one-time mock responses above disappear with the page.
  await page.reload();
  await checkCover(page);
  await click("多选");
  await expect(
    page.getByRole("checkbox", { name: /^选择视频 / }),
  ).toBeVisible();
  await checkCover(page);
  await click("取消多选");
  await checkMaterials(page);
  const commands = await page.evaluate(() =>
    (window as any).__test.requests.map((r: any) => r.cmd),
  );
  for (const cmd of ["video_media", "read_bili_subtitles", "read_bili_context"])
    expect(commands).not.toContain(cmd);
});
