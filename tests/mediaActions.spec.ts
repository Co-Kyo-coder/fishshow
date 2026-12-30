import { expect, type Locator, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";
import { openNotes, openSourcesTab, transcriptText } from "./detail";

const url = "https://www.bilibili.com/video/BV1xx411c7mD?p=2";
const localPath = "C:/Video/test.mp4";
const title = "地图绘制入门 · 第二讲：拼接瓦片";
const original = "00:04 按边缘颜色拼接地砖。\n00:12 检查地图的接缝。";
const transcript = [
  "1",
  "00:00:04,000 --> 00:00:10,500",
  "先选出边缘颜色相同的地砖，再把它们拼到一起。",
  "",
  "2",
  "00:00:12,000 --> 00:00:17,000",
  "放大地图，检查地砖之间是否留下接缝。",
].join("\n");

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(
    ({ transcript, localPath }) => {
      const state = (window as any).__test;
      Object.assign(state.ai, { model: "reader", configured: true });
      Object.assign(state.defaults, {
        "plugin:dialog|open": localPath,
        video_media_status: {
          ffmpeg: true,
          whisper: true,
          models: ["base", "turbo"],
          defaultModel: "turbo",
        },
        transcribe_video: { transcript, warning: "" },
        download_video: "clip.mp4",
      });
    },
    { transcript, localPath },
  );
  await page.goto("/");
});

async function addVideo(page: Page, subtitles: string) {
  await page.getByRole("button", { name: "添加视频", exact: true }).click();
  const form = page.getByRole("dialog", { name: "添加视频" });
  await form.getByLabel("B 站链接或 BV 号（选填）").fill(url);
  await form.getByLabel("视频标题").fill(title);
  if (subtitles) await form.getByLabel("字幕或逐字稿").fill(subtitles);
  await form.getByRole("button", { name: "保存素材" }).click();
  await expect(page.locator(".daily-detail > header h2")).toHaveText(title);
}

function mediaRequests(page: Page) {
  return page.evaluate(() =>
    (window as any).__test.requests.filter(({ cmd }: { cmd: string }) =>
      [
        "transcribe_video",
        "download_video",
        "video_media",
        "read_bili_subtitles",
        "read_bili_context",
        "summarize_video",
        "analyze_video",
      ].includes(cmd),
    ),
  );
}

async function checkTranscriptionDialog(page: Page, dialog: Locator) {
  const initial = page.viewportSize();
  await page.mouse.move(0, 0);
  for (const [width, height] of [
    [1320, 860],
    [840, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    const overflow = await dialog.evaluate(async (el) => {
      await document.fonts.ready;
      el.scrollTo(0, 0);
      return [document.documentElement, el].some(
        (box) => box.scrollWidth > box.clientWidth,
      );
    });
    expect(overflow, `本地转录 · ${width} × ${height}`).toBe(false);
    await expect(
      dialog.getByRole("heading", { name: "本地转录", exact: true }),
    ).toBeInViewport();
    if (process.env.FISHSHOW_SCREENSHOTS === "1")
      await page.screenshot({
        path: `test-results/flat/transcribe-${width}.png`,
        animations: "disabled",
      });
  }
  if (initial) await page.setViewportSize(initial);
}

test("每日精选就地提示补全，检查不触发下载且保留订阅草稿", async ({ page }) => {
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.install_media_tools = t.defaults.video_media_status;
    t.defaults.video_media_status = {
      ffmpeg: false,
      whisper: false,
      models: [],
    };
  });
  await page.getByRole("button", { name: "每日精选" }).click();
  const words = page.getByLabel("订阅关键词");
  await words.fill("木工教程");
  await page.getByRole("button", { name: "检查转录工具" }).click();
  const dialog = page.getByRole("dialog", { name: "本地语音转录" });
  await expect(dialog.getByText("请补全本地转录组件")).toBeVisible();
  await expect(dialog.getByText("缺少", { exact: true })).toHaveCount(4);
  await expect(page.getByLabel("模型名称")).toHaveCount(0);
  for (const [width, height] of [
    [1320, 860],
    [840, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (process.env.FISHSHOW_SCREENSHOTS)
      await dialog.screenshot({ path: `test-results/tools-${width}.png` });
  }
  const installs = () =>
    page.evaluate(
      () =>
        (window as any).__test.requests.filter(
          (r: any) => r.cmd === "install_media_tools",
        ).length,
    );
  expect(await installs()).toBe(0);
  await dialog.getByRole("button", { name: /下载并补全.*277 MB/ }).click();
  await expect(dialog.getByText("本地转录已就绪")).toBeVisible();
  await expect(dialog.getByText("Whisper Turbo · 多语言")).toBeVisible();
  expect(await installs()).toBe(1);
  await page.keyboard.press("Escape");
  await expect(words).toHaveValue("木工教程");
  await expect(
    page.getByRole("button", { name: "本地转录已就绪" }),
  ).toBeVisible();
});

test("转录本地文件时可直接补全，失败后可重试并继续选文件", async ({ page }) => {
  await addVideo(page, original);
  await openSourcesTab(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.install_media_tools = t.defaults.video_media_status;
    t.defaults.video_media_status = {
      ffmpeg: false,
      encoder: true,
      probe: false,
      whisper: true,
      models: ["base"],
    };
    t.failures.install_media_tools = "网络连接失败，请重试。";
  });
  await page.getByRole("button", { name: "转录本地文件" }).click();
  const dialog = page.getByRole("dialog", { name: "本地转录" });
  await expect(dialog.getByText("缺少", { exact: true })).toHaveCount(1);
  await expect(
    dialog.getByRole("listitem").filter({ hasText: "ffprobe" }),
  ).toContainText("缺少");
  await expect(
    dialog.getByRole("button", { name: "选择本地文件" }),
  ).toHaveCount(0);
  const download = dialog.getByRole("button", { name: /下载并补全.*119 MB/ });
  await download.click();
  await expect(dialog.getByRole("alert")).toContainText("网络连接失败");
  await page.evaluate(() => {
    delete (window as any).__test.failures.install_media_tools;
  });
  await download.click();
  await expect(
    dialog.getByRole("button", { name: "选择本地文件" }),
  ).toBeVisible();
  await expect(dialog.getByLabel("转录模型")).toHaveValue("turbo");
  await expect(dialog.getByRole("checkbox")).not.toBeChecked();
  expect(await mediaRequests(page)).toEqual([]);
});

test("只缺模型时仍可直接获取站内字幕", async ({ page }) => {
  await addVideo(page, "");
  await openSourcesTab(page);
  await page.evaluate(
    ({ title, url, original }) => {
      const { defaults } = (window as any).__test;
      defaults.video_media_status = {
        ffmpeg: true,
        whisper: false,
        whisperCli: true,
        models: [],
      };
      defaults.read_bili_subtitles = {
        title,
        sourceUrl: url,
        transcript: original,
      };
    },
    { title, url, original },
  );
  await page.getByRole("button", { name: "获取字幕", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "获取字幕" });
  await expect(
    dialog.getByRole("button", { name: /下载并补全.*148 MB/ }),
  ).toBeVisible();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "开始获取" }).click();
  await expect(transcriptText(page)).toHaveText(original);
  expect(await mediaRequests(page)).toEqual([
    expect.objectContaining({ cmd: "read_bili_subtitles" }),
  ]);
});

test("已有字幕时可补充转录本地文件，对照原文不改写当前版本", async ({
  page,
}) => {
  await addVideo(page, original);
  const detail = page.locator(".daily-detail");
  const text = transcriptText(page);
  await openSourcesTab(page);
  await expect(text).toHaveText(original);
  await expect(
    detail.getByRole("button", { name: "获取字幕", exact: true }),
  ).toHaveCount(0);
  await detail
    .getByRole("button", { name: "转录本地文件", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "本地转录", exact: true });
  await dialog
    .getByRole("button", { name: "选择本地文件", exact: true })
    .click();
  const language = dialog.getByRole("combobox", { name: "转录语言" });
  const model = dialog.getByRole("combobox", { name: "转录模型" });
  const rights = dialog.getByRole("checkbox");
  await language.selectOption("zh");
  await model.selectOption("base");
  await expect(rights).not.toBeChecked();
  await checkTranscriptionDialog(page, dialog);
  expect(await mediaRequests(page)).toEqual([]);
  await rights.check();
  await dialog.getByRole("button", { name: "开始转录" }).click();
  await expect(dialog).toBeHidden();
  const version = detail.getByRole("combobox", { name: "字幕版本" });
  await expect(version).toHaveValue("current");
  await expect(text).toHaveText(transcript);
  await version.selectOption("0");
  await expect(text).toHaveText(original);
  await version.selectOption("current");
  await expect(text).toHaveText(transcript);
  await version.selectOption("0");
  await expect(text).toHaveText(original);
  expect(await mediaRequests(page)).toEqual([
    {
      cmd: "transcribe_video",
      args: {
        url,
        localPath,
        rightsConfirmed: true,
        language: "zh",
        model: "base",
      },
    },
  ]);
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await openSourcesTab(page);
  await expect(version).toHaveValue("current");
  await expect(text).toHaveText(transcript);
  await version.selectOption("0");
  await expect(text).toHaveText(original);
  expect(await mediaRequests(page)).toEqual([]);
});

test("重新获取绕过旧笔记的字幕缓存，保留笔记并能恢复原来的字幕", async ({
  page,
}) => {
  await page.evaluate(
    (result) => {
      (window as any).__test.defaults.read_bili_subtitles = result;
    },
    { title, sourceUrl: url, transcript: original },
  );
  await page.getByRole("button", { name: "读取 B 站视频" }).click();
  await page.getByLabel("视频链接或 BV 号").fill(url);
  await page.locator("form.reading-form").getByRole("checkbox").check();
  await page.getByRole("button", { name: "读取并保存" }).click();
  const detail = page.locator(".daily-detail");
  const memo = detail.locator(".reading-summary");
  await expect(memo).toBeVisible();
  const saved = await memo.innerText();
  await page.evaluate((value) => {
    (window as any).__test.defaults.read_bili_subtitles.transcript = value;
  }, transcript);
  await openSourcesTab(page);
  const text = transcriptText(page);
  await expect(text).toHaveText(original);
  await detail.getByRole("button", { name: "重新获取字幕" }).click();
  const dialog = page.getByRole("dialog", { name: "重新获取字幕" });
  await expect(dialog.getByText(/跳过本机缓存/)).toBeVisible();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "开始获取" }).click();
  await expect(text).toHaveText(transcript);
  await expect(detail.getByText("BV1xx411c7mD · P2")).toBeVisible();
  const request = {
    cmd: "read_bili_subtitles",
    args: { url, rightsConfirmed: true, sessdata: null },
  };
  expect(await mediaRequests(page)).toEqual([request, request]);
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await openSourcesTab(page);
  await expect(text).toHaveText(transcript);
  await detail.getByLabel("字幕版本").selectOption("0");
  await expect(text).toHaveText(original);
  await detail.getByRole("button", { name: "设为当前字幕" }).click();
  await page.getByRole("button", { name: "确定", exact: true }).click();
  await expect(detail.getByLabel("字幕版本")).toHaveValue("current");
  await expect(text).toHaveText(original);
  await openNotes(page);
  await expect(memo).toHaveText(saved);
  expect(await mediaRequests(page)).toEqual([]);
});

test("本机查重支持笔记和素材，跳转到指定分 P，重取后忽略历史版本", async ({
  page,
}) => {
  await addVideo(page, original);
  await page.evaluate(
    (result) => {
      (window as any).__test.defaults.read_bili_subtitles = result;
    },
    {
      title: "另一个视频",
      sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mE",
      transcript: original,
    },
  );
  await page.getByRole("button", { name: "读取 B 站视频" }).click();
  await page.getByLabel("视频链接或 BV 号").fill("BV1xx411c7mE");
  await page.getByLabel("允许联网读取这个视频的字幕").check();
  await page.getByRole("button", { name: "读取并保存" }).click();
  const detail = page.locator(".daily-detail");
  await expect(detail.locator("header h2").first()).toHaveText("另一个视频");
  const check = async () => {
    await page.getByLabel("更多", { exact: true }).click();
    await page.getByRole("button", { name: "检查重复字幕" }).click();
    return page.getByRole("dialog", { name: "检查重复字幕" });
  };
  const result = await check();
  await expect(result.getByRole("status")).toContainText("发现 1 组相同字幕");
  await expect(
    result.getByRole("button", { name: /另一个视频/ }),
  ).toBeVisible();
  await result.getByRole("button", { name: /BV1xx411c7mD\?p=2/ }).click();
  await expect(transcriptText(page)).toHaveText(original);
  await expect(detail.locator("header h2").first()).toHaveText(title);
  expect(await mediaRequests(page)).toHaveLength(1);
  await page.evaluate(
    (result) => {
      (window as any).__test.defaults.read_bili_subtitles = result;
    },
    { title, sourceUrl: url, transcript },
  );
  await detail.getByRole("button", { name: "重新获取字幕" }).click();
  const dialog = page.getByRole("dialog", { name: "重新获取字幕" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "开始获取" }).click();
  await expect(transcriptText(page)).toHaveText(transcript);
  await expect((await check()).getByRole("status")).toContainText(
    "未发现相同字幕",
  );
  expect(await mediaRequests(page)).toHaveLength(2);
});

test.describe("无原文时优先获取 B 站字幕", () => {
  const read = {
    cmd: "read_bili_subtitles",
    args: { url, rightsConfirmed: true, sessdata: null },
  };

  test.beforeEach(async ({ page }) => {
    await addVideo(page, "");
    await openSourcesTab(page);
  });

  async function start(page: Page) {
    await page
      .locator(".daily-detail")
      .getByRole("button", { name: "获取字幕", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "获取字幕", exact: true });
    const authorization = dialog.getByRole("checkbox");
    await expect(authorization).not.toBeChecked();
    expect(await mediaRequests(page)).toEqual([]);
    await authorization.check();
    await dialog.getByRole("button", { name: "开始获取", exact: true }).click();
  }

  test("读取成功直接展示原字幕，不取音轨或调用模型", async ({ page }) => {
    await page.evaluate(
      (result) => {
        (window as any).__test.defaults.read_bili_subtitles = result;
      },
      { title, sourceUrl: url, transcript: original },
    );
    await start(page);
    await expect(transcriptText(page)).toHaveText(original);
    expect(await mediaRequests(page)).toEqual([read]);
  });

  test("等到 B 站明确返回没有字幕，才转录同一分 P 的音轨", async ({ page }) => {
    await page.evaluate(() => {
      const state = (window as any).__test;
      state.defaults.read_bili_subtitles = new Promise((resolve) => {
        state.finishSubtitleRead = resolve;
      });
    });
    await start(page);
    await expect.poll(() => mediaRequests(page)).toEqual([read]);
    await page.evaluate(
      (result) => (window as any).__test.finishSubtitleRead(result),
      {
        missing: true,
        transcript: "",
        title,
        sourceUrl: url,
      },
    );
    await expect(transcriptText(page)).toHaveText(transcript);
    expect(await mediaRequests(page)).toEqual([
      read,
      {
        cmd: "transcribe_video",
        args: expect.objectContaining({
          url,
          localPath: null,
          rightsConfirmed: true,
        }),
      },
    ]);
  });

  test("无权读取字幕时显示错误，不尝试获取视频音轨", async ({ page }) => {
    const reason = "当前账号没有权限读取此视频的字幕";
    await page.evaluate((message) => {
      (window as any).__test.failures.read_bili_subtitles = message;
    }, reason);
    await start(page);
    await expect(page.getByText(reason).first()).toBeVisible();
    await expect(transcriptText(page)).toHaveCount(0);
    expect(await mediaRequests(page)).toEqual([read]);
  });
});

test("取消下载不发起请求，确认后只下载当前分 P 并显示保存的文件名", async ({
  page,
}) => {
  await addVideo(page, original);
  const download = page
    .locator(".daily-detail")
    .getByRole("button", { name: "下载视频", exact: true });
  const confirm = page.getByRole("dialog", { name: "确认操作" });
  await download.click();
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(confirm).toBeHidden();
  expect(await mediaRequests(page)).toEqual([]);
  await download.click();
  await confirm.getByRole("button", { name: "确定" }).click();
  await expect(page.getByText(/clip\.mp4/)).toBeVisible();
  expect(await mediaRequests(page)).toEqual([
    { cmd: "download_video", args: { url, rightsConfirmed: true } },
  ]);
});
