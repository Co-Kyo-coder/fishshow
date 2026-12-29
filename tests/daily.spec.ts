import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";
import {
  longSummary,
  openNotes,
  openSourcesTab,
  transcriptText,
} from "./detail";
const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const count = (page: Page, command: string) =>
  page.evaluate(
    (cmd) =>
      (window as any).__test.requests.filter((r: any) => r.cmd === cmd).length,
    command,
  );
async function setup(page: Page) {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const test = (window as any).__test;
    Object.assign(test.ai, { model: "reader", configured: true });
    const hit = {
      bvid: "BV1xx411c7mD",
      title: "本地运行大模型的三种方法",
      author: "示例作者",
      publishedAt: Math.floor(Date.now() / 1000) - 110,
      views: 123456,
      duration: "11:28",
      cover: "",
    };
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const frame = (seconds: number) => {
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#194f4b";
      ctx.fillRect(0, 0, 320, 180);
      ctx.font = "22px sans-serif";
      ctx.fillStyle = "#fff";
      ctx.fillText("本地测试 · " + seconds + " s", 68, 94);
      return { seconds, src: canvas.toDataURL("image/jpeg") };
    };
    Object.assign(test.defaults, {
      search_bili_videos: [
        {
          ...hit,
          bvid: "BV1xx411c7mE",
          title: "小模型的图像识别",
          views: 4800,
        },
        hit,
      ],
      read_bili_context: {
        description: "官网 https://example.org/p?a=1&x=2",
        comments: [{ text: "请用新版本", likes: 22 }],
        warning: "",
      },
      read_bili_subtitles: {
        title: hit.title,
        sourceUrl: "https://www.bilibili.com/video/" + hit.bvid,
        transcript: "提示词：绘制画面\n  保留文字",
      },
      video_media: {
        frames: [2, 42, 90].map(frame),
        transcript: "",
        warning: "",
      },
      summarize_video: {
        short: "三种不同配置的部署步骤。",
        long: "长总结正文。\n提示词：绘制画面\n  保留文字\nhttps://example.org/p?a=1&x=2",
        links: ["https://example.org/p?a=1&x=2"],
        prompts: ["绘制画面\n  保留文字"],
        model: "reader",
      },
    });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "视频知识库" }),
  ).toBeVisible();
  await expect(page.getByLabel("订阅关键词")).toHaveCount(0);
  await click(page, "每日精选");
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
}
async function search(page: Page) {
  await page.getByLabel("订阅关键词").fill("AI，DeepSeek，ai");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await expect(
    page.getByRole("heading", { name: "本地运行大模型的三种方法" }),
  ).toBeVisible();
}
test("仅搜索不发给模型，确认后带齐三种文字，生成图文可重开，无项目写入", async ({
  page,
}) => {
  await setup(page);
  if (process.env.FISHSHOW_SCREENSHOTS)
    await page.screenshot({ path: "test-results/onboard.png" });
  await search(page);
  expect(await count(page, "search_bili_videos")).toBe(2);
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await expect(page.locator(".daily-detail .daily-tag")).toHaveCount(2);
  expect(await count(page, "summarize_video")).toBe(0);
  await click(page, "采集并总结");
  await click(page, "取消");
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(page.locator(".daily-detail pre")).toContainText("长总结正文");
  await expect(page.getByRole("img", { name: /视频截图/ })).toHaveCount(3);
  const sent = await page.evaluate(
    () =>
      (window as any).__test.requests.find(
        (r: any) => r.cmd === "summarize_video",
      ).args,
  );
  expect(
    await page
      .locator(".daily-frames img")
      .first()
      .evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBe(320);
  expect(sent).toEqual({
    title: "本地运行大模型的三种方法",
    transcript: "提示词：绘制画面\n  保留文字",
    description: "官网 https://example.org/p?a=1&x=2",
    comments: ["请用新版本"],
    expectedRevision: 1,
  });
  await click(page, "收藏视频");
  await expect(page.getByRole("button", { name: "取消收藏" })).toBeVisible();
  await page.reload();
  await click(page, "本地收藏");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await click(page, "总结");
  await expect(page.locator(".daily-detail .daily-short")).toContainText(
    "三种不同配置的部署步骤。",
  );
  await expect(page.locator(".daily-detail pre")).toContainText("保留文字");
  await expect(page.getByRole("link", { name: /example.org/ })).toHaveAttribute(
    "href",
    "https://example.org/p?a=1&x=2",
  );
  if (process.env.FISHSHOW_SCREENSHOTS) {
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: "test-results/detail.png",
      animations: "disabled",
    });
  }
  await click(page, "原始资料 · 1 条评论");
  await expect(page.locator(".daily-comment")).toContainText("请用新版本");
  await expect(page.getByText(/旧版保存的评论没有置顶标记/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /置顶评论/ })).toHaveCount(0);
  expect(await count(page, "save_file")).toBe(0);
  expect(await count(page, "save_reading_proposal")).toBe(0);
});
async function checkUnifiedViews(page: Page) {
  const initial = page.viewportSize();
  const detail = page.locator(".daily-detail");
  await click(page, "全部视频");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  for (const [width, height] of [
    [1320, 860],
    [840, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const [tab, name, content] of [
      ["总结", "summary", ".daily-short"],
      ["原始资料 · 1 条评论", "transcript", ".reading-source pre"],
      ["笔记", "notes", ".reading-summary"],
    ]) {
      const button = detail.getByRole("button", { name: tab, exact: true });
      if (tab === "笔记") {
        await openNotes(page);
      } else {
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
      }
      await expect(detail.locator(content)).toBeVisible();
      await page.mouse.move(0, 0);
      const overflow = await detail.evaluate(async (el) => {
        await document.fonts.ready;
        el.scrollIntoView({ block: "start", behavior: "instant" });
        return [
          document.documentElement,
          el.closest("main")!,
          el.closest(".daily-columns")!,
          el,
        ]
          .filter((box) => box.scrollWidth > box.clientWidth)
          .map((box) => ({
            element: box.className || box.tagName,
            excess: box.scrollWidth - box.clientWidth,
          }));
      });
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(overflow, `${tab} · ${width} × ${height}`).toEqual([]);
      if (process.env.FISHSHOW_SCREENSHOTS === "1")
        await page.screenshot({
          path: `test-results/flat/unified-${name}-${width}.png`,
          animations: "disabled",
        });
      if (tab === "笔记") {
        await button.click();
        await expect(button).toHaveAttribute("aria-expanded", "false");
        await expect(detail.locator(content)).toBeHidden();
        await expect(detail.locator(".daily-short")).toBeVisible();
      }
    }
  }
  if (initial) await page.setViewportSize(initial);
}

test("同一视频的总结、字幕、笔记和评论共用详情，切换筛选和重载都不重复入库", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  const title = "本地运行大模型的三种方法";
  const transcript = [
    "00:02 先看电脑的内存和显存，再选择合适的模型大小。",
    "00:42 用图形界面下载模型，先输入一条简短的问题，确认可以正常回答。",
    "01:30 如果经常切换模型，可以用命令行列出已经下载的模型。",
    "03:15 需要接入自己的应用时，启动本地服务，检查接口地址和模型名称。",
    "05:08 用同一段文本比较三种方式的响应时间和内存占用。",
  ].join("\n");
  const short =
    "图形界面适合快速试用，命令行方便切换模型，本地接口可以接入自己的应用。";
  const long =
    "运行前先核对内存和显存。用同一段文本分别测试三种运行方式，记录响应时间和内存占用。";
  await page.evaluate(
    ({ transcript, short, long }) => {
      const { defaults } = (window as any).__test;
      defaults.read_bili_subtitles.transcript = transcript;
      Object.assign(defaults.summarize_video, { short, long, prompts: [] });
    },
    { transcript, short, long },
  );
  const detail = page.locator(".daily-detail");
  const rows = page.locator(".daily-index>button");
  const activeVideo = async () => {
    await expect(
      page.getByRole("heading", { name: "视频知识库", level: 1 }),
    ).toBeVisible();
    await expect(rows.filter({ hasText: title })).toHaveCount(1);
    await expect(rows.filter({ hasText: title })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(detail.locator(":scope > header h2")).toHaveText(title);
  };
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(detail.locator(".daily-short")).toContainText(short);
  await activeVideo();
  await expect(
    detail.getByRole("group", { name: "视频内容" }).getByRole("button"),
  ).toHaveText(["总结", "原始资料 · 1 条评论"]);
  await expect(
    detail.getByRole("button", { name: "笔记", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await openSourcesTab(page);
  await expect(transcriptText(page)).toHaveText(transcript);
  await expect(detail.locator(".daily-comment")).toContainText("请用新版本");
  await expect(
    detail.getByRole("button", { name: "笔记", exact: true }),
  ).toBeHidden();
  await activeVideo();
  await openNotes(page);
  await click(page, "保存为笔记");
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await activeVideo();
  await checkUnifiedViews(page);
  await activeVideo();
  await click(page, "原始资料 · 1 条评论");
  await expect(detail.locator(".daily-comment")).toContainText("请用新版本");
  await activeVideo();
  await click(page, "总结");
  await expect(longSummary(page)).toContainText(long);
  for (const scope of ["有笔记", "已总结", "全部视频", "每日精选"]) {
    await click(page, scope);
    await expect(rows).toHaveCount(
      scope === "已总结" || scope === "有笔记" ? 1 : 2,
    );
    await activeVideo();
  }
  expect(await count(page, "read_bili_subtitles")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(1);
  expect(await count(page, "analyze_video")).toBe(0);
  await page.reload();
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: title }).click();
  await openNotes(page);
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await click(page, "总结");
  await expect(longSummary(page)).toContainText(long);
  await activeVideo();
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
});

test("旧版截图失败可以只补采画面，保留字幕、简介、评论和原有总结", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.oldFrames = t.defaults.video_media.frames;
    t.defaults.video_media.frames = [];
    t.defaults.video_media.warning =
      "未取得完整媒体，请稍后重试或选择本地视频。 该视频没有可用的 B 站预览帧。";
  });
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(longSummary(page)).toContainText("长总结正文");
  const cover = page.locator(
    ".daily-index > button[aria-pressed='true'] .daily-cover img",
  );
  await expect(cover).toHaveCount(0);
  await click(page, "仅补采画面");
  await click(page, "取消");
  expect(await count(page, "video_media")).toBe(1);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.video_media = {
      frames: t.oldFrames,
      warning: "",
      transcript: "",
    };
  });
  await click(page, "仅补采画面");
  await click(page, "确定");
  await expect(page.locator(".daily-frames img")).toHaveCount(3);
  await expect(cover).toHaveAttribute(
    "src",
    (await page.locator(".daily-frames img").nth(1).getAttribute("src"))!,
  );
  await expect(page.locator(".daily-warnings")).toHaveCount(0);
  await expect(longSummary(page)).toContainText("长总结正文");
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("提示词：绘制画面");
  await expect(page.locator(".daily-sources > pre")).toContainText("官网");
  await expect(page.locator(".daily-comment")).toContainText("请用新版本");
  expect(await count(page, "video_media")).toBe(2);
  for (const cmd of [
    "read_bili_context",
    "read_bili_subtitles",
    "summarize_video",
  ])
    expect(await count(page, cmd)).toBe(1);
  await page.reload();
  await expect(page.locator(".daily-frames img")).toHaveCount(3);
  await expect(longSummary(page)).toContainText("长总结正文");
});

test("未取得字幕时转录，AI 失败仍保存文字，重试免重复采集", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.defaults.read_bili_subtitles = {
      title: "示例",
      sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
      transcript: "",
      missing: true,
    };
    t.defaults.video_media.transcript = "本地转录文字";
    t.failures.summarize_video = "模型暂不可用";
  });
  await click(page, "采集并总结");
  await click(page, "确定");
  await expect(page.getByText("模型暂不可用")).toBeVisible();
  await openSourcesTab(page);
  await expect(
    page.locator(".daily-detail").getByText("本地转录", { exact: true }),
  ).toBeVisible();
  await expect(transcriptText(page)).toHaveText("本地转录文字");
  await expect(
    page.locator(".daily-detail").getByLabel("搜索字幕原文"),
  ).toBeVisible();
  await click(page, "总结");
  await page.evaluate(() => {
    delete (window as any).__test.failures.summarize_video;
  });
  await click(page, "生成长短总结");
  await click(page, "确定");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "video_media")).toBe(1);
  const args = await page.evaluate(
    () =>
      (window as any).__test.requests.find((r: any) => r.cmd === "video_media")
        .args,
  );
  expect(args).toMatchObject({
    transcribe: true,
    rightsConfirmed: true,
    localPath: null,
  });
});
test("每日补查限制自动总结条数，重载和手动刷新均不重复调用模型", async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel("订阅关键词").fill("AI");
  await page.getByLabel("本地时间").selectOption("0");
  await page
    .getByRole("combobox", { name: "自动总结", exact: true })
    .selectOption("1");
  await page.getByLabel(/我有权读取这些视频/).check();
  await click(page, "保存订阅");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "summarize_video")).toBe(1);
  await page.reload();
  await click(page, "每日精选");
  await expect(page.getByLabel("订阅关键词")).toHaveCount(0);
  await expect(page.locator(".daily-short")).toBeVisible();
  await click(page, "刷新榜单");
  await expect.poll(() => count(page, "search_bili_videos")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(0);
});
test("遇到验证停止后续搜索，保留历史，手动导入字幕不联网", async ({ page }) => {
  await setup(page);
  await search(page);
  await page.evaluate(() => {
    (window as any).__test.failures.search_bili_videos = "B 站要求验证";
  });
  await click(page, "刷新榜单");
  await expect(page.getByRole("alert")).toContainText("B 站要求验证");
  expect(await count(page, "search_bili_videos")).toBe(3);
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await click(page, "添加视频");
  await page.getByLabel("视频标题").fill("本地视频");
  await page.getByLabel("字幕或逐字稿").fill("提示词：\n写一个短故事");
  await click(page, "保存素材");
  await expect(page.getByRole("heading", { name: "本地视频" })).toBeVisible();
  await click(page, "总结");
  await click(page, "生成长短总结");
  await click(page, "确定");
  await expect(page.locator(".daily-short")).toBeVisible();
  expect(await count(page, "read_bili_context")).toBe(0);
});
test("最小窗口内使用 DeepSeek 预设，返回每日精选", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 600 });
  await setup(page);
  await click(page, "AI 设置");
  await expect(
    page.getByRole("heading", { name: "本地截图和语音转录" }),
  ).toBeVisible();
  await click(page, "使用 DeepSeek 预设");
  await expect(page.getByLabel("模型名称")).toHaveValue("deepseek-flash");
  await expect(page.getByLabel("接口地址")).toHaveValue(
    "https://api.deepseek.com/chat/completions",
  );
  await click(page, "添加密钥");
  await page.getByLabel("新 API 密钥").fill("fake-test-value");
  await click(page, "保存设置");
  await expect(page.getByText("AI 设置已保存。")).toBeVisible();
  await click(page, "返回知识库");
  await search(page);
  expect(
    await page
      .locator("main")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await click(page, "全部视频");
  await click(page, "AI 设置");
  await expect(
    page.getByRole("heading", { name: "本地截图和语音转录" }),
  ).toBeVisible();
  await expect(page.getByLabel("模型名称")).toHaveValue("deepseek-flash");
});

test("将已有字幕保存为笔记，来回打开保留修改且不重采集或发送模型", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await click(page, "仅采集素材");
  await click(page, "确定");
  await expect(
    page
      .locator(".daily-detail")
      .getByRole("button", { name: "原始资料 · 1 条评论", exact: true }),
  ).toBeVisible();
  await openNotes(page);
  await click(page, "保存为笔记");
  await click(page, "编辑笔记");
  const title = "我整理的本地部署方法";
  await page.getByLabel("笔记标题").fill(title);
  await click(page, "保存笔记");
  const detail = page.locator(".daily-detail");
  await expect(detail.locator(":scope > header h2")).toHaveText(title);
  await click(page, "总结");
  await expect(
    detail.getByRole("button", { name: "生成长短总结" }),
  ).toBeVisible();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("提示词：绘制画面");
  await openNotes(page);
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await click(page, "有笔记");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(detail.locator(":scope > header h2")).toHaveText(title);
  await click(page, "全部视频");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  await page.getByLabel("搜索视频", { exact: true }).fill(title);
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(detail.locator(":scope > header h2")).toHaveText(title);
  expect(await count(page, "read_bili_subtitles")).toBe(1);
  expect(await count(page, "video_media")).toBe(1);
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "analyze_video")).toBe(0);
});

test("重新采集可对照新版字幕和笔记原文，提取预览使用已保存版本", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await click(page, "仅采集素材");
  await click(page, "确定");
  const detail = page.locator(".daily-detail");
  const original = "提示词：绘制画面\n  保留文字";
  const revised = "新版字幕加入了新的部署方法。";
  await expect(transcriptText(page)).toHaveText(original);
  await openNotes(page);
  await click(page, "保存为笔记");
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await page.evaluate((text) => {
    (window as any).__test.defaults.read_bili_subtitles.transcript = text;
  }, revised);
  await click(page, "重新采集");
  await click(page, "确定");
  await expect(transcriptText(page)).toHaveText(revised);
  await click(page, "查看笔记保存的原文");
  await expect(transcriptText(page)).toHaveText(original);
  await click(page, "查看当前素材字幕");
  await expect(transcriptText(page)).toHaveText(revised);
  await openNotes(page);
  await click(page, "AI 提取");
  await expect(detail).toContainText(
    "使用笔记保存的字幕，与视频素材中的原文不同。",
  );
  await detail.locator(".ai-source summary").click();
  await expect(detail.locator(".ai-source pre")).toHaveText(original);
  expect(await count(page, "read_bili_subtitles")).toBe(2);
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "analyze_video")).toBe(0);
});

test("每日精选尚无字幕的视频可以直接手写笔记，保留原榜单视频且不采集", async ({
  page,
}) => {
  await setup(page);
  await search(page);
  await openNotes(page);
  await click(page, "新建笔记");
  const editor = page.getByRole("dialog", { name: "编辑笔记" });
  await expect(editor.getByLabel("笔记标题")).toHaveValue(
    "本地运行大模型的三种方法",
  );
  const memo = "先在本地测试部署，再做性能比较。";
  await editor.getByLabel("摘要").fill(memo);
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(page.locator(".daily-detail .reading-summary")).toHaveText(memo);
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  for (const command of [
    "read_bili_subtitles",
    "video_media",
    "summarize_video",
    "analyze_video",
  ])
    expect(await count(page, command)).toBe(0);
  await page.reload();
  await click(page, "有笔记");
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await openNotes(page);
  await expect(page.locator(".daily-detail .reading-summary")).toHaveText(memo);
  await click(page, "全部视频");
  await expect(page.locator(".daily-index>button")).toHaveCount(2);
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "video_media")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
  expect(await count(page, "analyze_video")).toBe(0);
});

test("本地视频和不同分 P 各自关联原笔记，切换总结和笔记不会复制记录", async ({
  page,
}) => {
  await setup(page);
  const url = "https://www.bilibili.com/video/BV1xx411c7mD";
  for (const [index, link] of ["", url, url + "?p=2"].entries()) {
    const title = index ? "部署示例 P" + index : "本地转录";
    await click(page, "添加视频");
    if (link) await page.getByLabel("B 站链接或 BV 号（选填）").fill(link);
    await page.getByLabel("视频标题").fill(title);
    await page.getByLabel("字幕或逐字稿").fill(title + "的逐字稿。");
    await click(page, "保存素材");
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await openNotes(page);
    await click(page, "保存为笔记");
    await expect(page.getByRole("button", { name: "编辑笔记" })).toBeVisible();
    if (link)
      await expect(page.getByRole("link", { name: /原视频/ })).toHaveAttribute(
        "href",
        link,
      );
    await click(page, "总结");
    await expect(page.locator(".daily-index>button")).toHaveCount(index + 1);
    await openNotes(page);
    await expect(page.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  }
  await click(page, "有笔记");
  const rows = page.locator(".daily-index>button");
  await expect(rows).toHaveCount(3);
  for (const title of ["本地转录", "部署示例 P1", "部署示例 P2"]) {
    await rows.filter({ hasText: title }).click();
    await openSourcesTab(page);
    await expect(transcriptText(page)).toHaveText(title + "的逐字稿。");
  }
  expect(await count(page, "read_bili_subtitles")).toBe(0);
  expect(await count(page, "summarize_video")).toBe(0);
});
