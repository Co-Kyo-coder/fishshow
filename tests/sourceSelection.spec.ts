import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";
import { openSourcesTab, transcriptText } from "./detail";

const uid = "74400123";
const folders = [
  { id: "10", name: "美术" },
  { id: "20", name: "编程" },
];
const chosen = {
  bvid: "BV1xx411c7mD",
  title: "自动拼接瓦片",
  url: "https://www.bilibili.com/video/BV1xx411c7mD",
  updatedAt: 1700000100,
};
const items = [
  { ...chosen, sources: ["@ 我的消息"], folderIds: [] },
  { ...chosen, sources: ["收藏夹 · 美术"], folderIds: ["10"] },
  {
    bvid: "BV1xx411c7mE",
    title: "调色板配色",
    url: "https://www.bilibili.com/video/BV1xx411c7mE",
    sources: ["收藏夹 · 美术"],
    folderIds: ["10"],
    updatedAt: 1700000200,
  },
  {
    bvid: "BV1xx411c7mF",
    title: "编写地图脚本",
    url: "https://www.bilibili.com/video/BV1xx411c7mF",
    sources: ["收藏夹 · 编程"],
    folderIds: ["20"],
    updatedAt: 1700000300,
  },
];
const subtitle = {
  title: chosen.title,
  sourceUrl: chosen.url,
  transcript: "00:04 为每条瓦片边缘标记颜色，再选择颜色匹配的邻居。",
};

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.evaluate(
    ({ uid, folders, items, subtitle }) => {
      const state = (window as any).__test;
      Object.assign(state.account, { loggedIn: true, userId: uid });
      Object.assign(state.feed, { folders, items });
      state.defaults.read_bili_subtitles = subtitle;
    },
    { uid, folders, items, subtitle },
  );
});

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const checkbox = (page: Page, name: string) =>
  page.getByRole("checkbox", { name, exact: true });
const video = (page: Page, title: string) =>
  checkbox(page, "选择视频 " + title);

async function openSources(page: Page) {
  await button(page, "视频来源").click();
  await expect(heading(page, "视频来源")).toBeVisible();
  await expect(video(page, chosen.title)).toBeVisible();
}

async function switchAccount(page: Page, userId: string) {
  await page.evaluate((id) => {
    (window as any).__test.account.userId = id;
    window.dispatchEvent(new Event("fishshow-bili-account"));
  }, userId);
  await expect(page.getByText("UID " + userId)).toBeVisible();
}

async function expectSingleLocalRead(page: Page) {
  const calls = await page.evaluate(() =>
    (window as any).__test.requests.filter(({ cmd }: { cmd: string }) =>
      [
        "read_bili_subtitles",
        "transcribe_video",
        "summarize_video",
        "analyze_video",
      ].includes(cmd),
    ),
  );
  expect(calls).toEqual([
    {
      cmd: "read_bili_subtitles",
      args: {
        url: chosen.url,
        rightsConfirmed: true,
        sessdata: null,
        expectedUserId: uid,
      },
    },
  ]);
}

test("每日精选和全部视频共用勾选范围，从视频来源返回原筛选", async ({
  page,
}) => {
  await button(page, "每日精选").click();
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
  await openSources(page);
  await video(page, chosen.title).check();
  await checkbox(page, "自动检查 @ 我的消息").check();
  await checkbox(page, "仅自动读取勾选的视频").check();
  await button(page, "返回知识库").click();
  await expect(heading(page, "视频知识库")).toBeVisible();
  await expect(page.getByLabel("订阅关键词")).toBeVisible();
  await button(page, "全部视频").click();
  await openSources(page);
  await expect(checkbox(page, "自动检查 @ 我的消息")).toBeChecked();
  await expect(checkbox(page, "仅自动读取勾选的视频")).toBeChecked();
  await expect(video(page, chosen.title)).toBeChecked();
  await expect(video(page, "调色板配色")).not.toBeChecked();
  await button(page, "返回知识库").click();
  await expect(heading(page, "视频知识库")).toBeVisible();
  await expect(page.getByLabel("订阅关键词")).toHaveCount(0);
});

test("切换账号隔离同一条视频的勾选状态，切回后恢复原范围", async ({ page }) => {
  await openSources(page);
  await video(page, chosen.title).check();
  await checkbox(page, "仅自动读取勾选的视频").check();
  await switchAccount(page, "74400999");
  await expect(video(page, chosen.title)).not.toBeChecked();
  await expect(checkbox(page, "仅自动读取勾选的视频")).not.toBeChecked();
  await video(page, "调色板配色").check();
  await switchAccount(page, uid);
  await expect(video(page, chosen.title)).toBeChecked();
  await expect(video(page, "调色板配色")).not.toBeChecked();
  await expect(checkbox(page, "仅自动读取勾选的视频")).toBeChecked();
});

test("手动批量读取仅处理勾选项，@ 和收藏夹重复的 BV 只保存一次且不调用 AI", async ({
  page,
}) => {
  await openSources(page);
  await expect(video(page, chosen.title)).toHaveCount(1);
  await video(page, chosen.title).check();
  await page.getByRole("button", { name: /^读取所选/ }).click();
  await expect(button(page, "打开笔记")).toBeVisible();
  await expect(heading(page, "视频来源")).toBeVisible();
  await button(page, "打开笔记").click();
  await expect(heading(page, "视频知识库")).toBeVisible();
  await expect(page.locator(".daily-detail > header h2")).toHaveText(
    chosen.title,
  );
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(button(page, "编辑笔记")).toBeVisible();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText(subtitle.transcript);
  await expectSingleLocalRead(page);
  await button(page, "返回视频来源").click();
  await expect(video(page, chosen.title)).toBeChecked();
  await button(page, "返回知识库").click();
  await expect(heading(page, "视频知识库")).toBeVisible();
});

test("自动读取取指定收藏夹与勾选视频的交集，跳过同夹未选和已选的其他夹视频", async ({
  page,
}) => {
  await openSources(page);
  await checkbox(page, "自动检查收藏夹").check();
  await checkbox(page, "全部收藏夹").uncheck();
  await checkbox(page, "自动读取收藏夹 美术").check();
  await checkbox(page, "自动读取收藏夹 编程").uncheck();
  await video(page, chosen.title).check();
  await video(page, "编写地图脚本").check();
  await checkbox(page, "仅自动读取勾选的视频").check();
  await checkbox(page, "自动读取字幕并保存笔记").check();
  await expect(button(page, "打开笔记")).toBeVisible();
  await expectSingleLocalRead(page);
});

test("同名收藏夹按编号筛选，全选只勾选当前收藏夹的视频", async ({ page }) => {
  await page.evaluate(() => {
    const { feed } = (window as any).__test;
    feed.folders[1].name = "美术";
    for (const item of feed.items) {
      if (item.folderIds.includes("20")) item.sources = ["收藏夹 · 美术"];
    }
  });
  await openSources(page);
  const filter = page.getByRole("combobox", { name: "按来源筛选" });
  await filter.selectOption({ label: "收藏夹 · 美术 #10" });
  await expect(video(page, chosen.title)).toBeVisible();
  await expect(video(page, "调色板配色")).toBeVisible();
  await expect(video(page, "编写地图脚本")).toHaveCount(0);
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await filter.selectOption({ label: "收藏夹 · 美术 #20" });
  await expect(video(page, "编写地图脚本")).toBeVisible();
  await expect(video(page, "编写地图脚本")).not.toBeChecked();
  await expect(video(page, chosen.title)).toHaveCount(0);
  await expect(video(page, "调色板配色")).toHaveCount(0);
  await filter.selectOption({ label: "全部来源" });
  await expect(video(page, chosen.title)).toBeChecked();
  await expect(video(page, "调色板配色")).toBeChecked();
});

test("本地收藏只加入勾选的合并行，不请求字幕或模型", async ({ page }) => {
  await openSources(page);
  const row = page
    .getByRole("listitem")
    .filter({ has: video(page, chosen.title) });
  await expect(row).toContainText("@ 我的消息");
  await expect(row).toContainText("收藏夹 · 美术");
  await video(page, chosen.title).check();
  await button(page, "加入本地收藏").click();
  await expect(row).toContainText("本地收藏");
  await button(page, "返回知识库").click();
  await button(page, "本地收藏").click();
  const saved = page.locator(".daily-index > button");
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText(chosen.title);
  const calls = await page.evaluate(() =>
    (window as any).__test.requests.filter(({ cmd }: { cmd: string }) =>
      ["read_bili_subtitles", "summarize_video", "analyze_video"].includes(cmd),
    ),
  );
  expect(calls).toHaveLength(0);
});

test("知识库设置的订阅与 @ 消息按 BV 合并，榜单筛选与每日精选一致", async ({
  page,
}) => {
  await page.evaluate(({ bvid, title }) => {
    (window as any).__test.defaults.search_bili_videos = [
      {
        bvid,
        title,
        author: "示例作者",
        publishedAt: Math.floor(Date.now() / 1000) - 110,
        views: 123456,
        duration: "11:28",
        cover: "",
      },
    ];
  }, chosen);
  await openSources(page);
  await button(page, "关键词订阅").click();
  await page.getByRole("textbox", { name: "订阅关键词" }).fill("瓦片");
  await checkbox(page, "每天自动更新榜单").uncheck();
  await button(page, "保存并搜索").click();
  const row = page
    .getByRole("listitem")
    .filter({ has: video(page, chosen.title) });
  await expect(row).toContainText("关键词榜单");
  await expect(row).toContainText("@ 我的消息");
  await expect(row).toHaveCount(1);
  await page
    .getByRole("combobox", { name: "按来源筛选" })
    .selectOption({ label: "关键词榜单" });
  await expect(page.getByRole("checkbox", { name: /^选择视频 / })).toHaveCount(
    1,
  );
  await expect(video(page, chosen.title)).toBeVisible();
  await button(page, "返回知识库").click();
  await button(page, "每日精选").click();
  await expect(button(page, "瓦片")).toBeVisible();
  const ranked = page.locator(".daily-index > button");
  await expect(ranked).toHaveCount(1);
  await expect(ranked).toContainText(chosen.title);
  await expect(page.locator(".daily-detail .daily-tag")).toHaveText("瓦片");
});

async function delaySubtitle(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__test;
    state.defaults.read_bili_subtitles = new Promise((resolve) => {
      state.finish = resolve;
    });
  });
}

const subtitleRequests = (page: Page) =>
  page.evaluate(() =>
    (window as any).__test.requests
      .filter((r: any) => r.cmd === "read_bili_subtitles")
      .map((r: any) => r.args.url),
  );

test("切换到项目管理后继续整批读取，返回能看到进度和对应视频的字幕", async ({
  page,
}) => {
  await openSources(page);
  await delaySubtitle(page);
  const second = items[2];
  await video(page, chosen.title).check();
  await video(page, second.title).check();
  await button(page, "读取所选").click();
  await expect.poll(() => subtitleRequests(page)).toEqual([chosen.url]);
  await button(page, "返回知识库").click();
  await expect(page.getByText(/正在读取 1 \/ 2/)).toBeVisible();
  await button(page, "项目管理").click();
  await page.evaluate((result) => {
    const state = (window as any).__test;
    state.finish(result);
    state.defaults.read_bili_subtitles = new Promise((resolve) => {
      state.finish = resolve;
    });
  }, subtitle);
  await expect
    .poll(() => subtitleRequests(page))
    .toEqual([chosen.url, second.url]);
  await button(page, "视频知识").click();
  await openSources(page);
  await expect(page.getByText(/正在读取 2 \/ 2/)).toBeVisible();
  await expect(button(page, "停止读取")).toBeEnabled();
  await expect(button(page, "读取所选")).toHaveCount(0);
  await button(page, "返回知识库").click();
  const next = {
    title: second.title,
    sourceUrl: second.url,
    transcript: "00:06 调整调色板的背景色。",
  };
  await page.evaluate((result) => (window as any).__test.finish(result), next);
  await button(page, "全部视频").click();
  const list = page.locator(".daily-index > button");
  await expect(list).toHaveCount(2);
  for (const result of [subtitle, next]) {
    await list.filter({ hasText: result.title }).click();
    await openSourcesTab(page);
    await expect(transcriptText(page)).toHaveText(result.transcript);
  }
  await openSources(page);
  await expect(page.getByText("已保存 2 条笔记")).toBeVisible();
  await expect(button(page, "打开笔记")).toHaveCount(2);
  expect(await subtitleRequests(page)).toEqual([chosen.url, second.url]);
});

test("单条阅读在离开后保存，完成时不抢走当前页面", async ({ page }) => {
  await openSources(page);
  await delaySubtitle(page);
  await button(page, "阅读视频").first().click();
  await expect.poll(() => subtitleRequests(page)).toEqual([chosen.url]);
  await button(page, "返回知识库").click();
  await openSources(page);
  await page.evaluate(
    (result) => (window as any).__test.finish(result),
    subtitle,
  );
  await expect(button(page, "打开笔记")).toBeVisible();
  await expect(heading(page, "视频来源")).toBeVisible();
  await expectSingleLocalRead(page);
});

test("离开页面后切换账号会停止任务，不保存原账号的在途结果", async ({
  page,
}) => {
  await openSources(page);
  await delaySubtitle(page);
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await button(page, "读取所选").click();
  await expect.poll(() => subtitleRequests(page)).toEqual([chosen.url]);
  await button(page, "返回知识库").click();
  await page.evaluate((result) => {
    const state = (window as any).__test;
    state.account.userId = "74400999";
    window.dispatchEvent(new Event("fishshow-bili-account"));
    state.finish(result);
  }, subtitle);
  await expect(button(page, "停止读取")).toHaveCount(0);
  await openSources(page);
  await expect(page.getByText("UID 74400999")).toBeVisible();
  await expect(button(page, "打开笔记")).toHaveCount(0);
  await expectSingleLocalRead(page);
});

test("同一 BV 只勾选第二 P 时收藏、字幕请求和笔记都保留分 P", async ({
  page,
}) => {
  const part = { ...items[0], url: chosen.url + "?p=2" };
  await page.evaluate((part) => {
    const state = (window as any).__test;
    state.feed.items.push(part);
    state.defaults.read_bili_subtitles = {
      title: part.title + " · P2",
      sourceUrl: part.url,
      transcript: "00:01 这是第二讲的字幕。",
    };
  }, part);
  await openSources(page);
  const second = video(page, chosen.title + " · P2");
  await second.check();
  await button(page, "加入本地收藏").click();
  const row = page.getByRole("listitem").filter({ has: second });
  await expect(row).toContainText("本地收藏");
  await button(page, "返回知识库").click();
  await openSources(page);
  await expect(second).toBeChecked();
  await expect(video(page, chosen.title)).not.toBeChecked();
  await button(page, "读取所选").click();
  await expect(row.getByRole("button", { name: "打开笔记" })).toBeVisible();
  await expect(button(page, "打开笔记")).toHaveCount(1);
  expect(await subtitleRequests(page)).toEqual([part.url]);
  await button(page, "打开笔记").click();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("这是第二讲的字幕");
  await expect(page.locator(".daily-index > button")).toHaveCount(1);
});

test("读取所选时拒绝其他 BV 的字幕，不写入错误笔记", async ({ page }) => {
  await openSources(page);
  await video(page, items[2].title).check();
  await button(page, "读取所选").click();
  await expect(page.getByRole("alert")).toContainText("分 P 不一致");
  await expect(button(page, "打开笔记")).toHaveCount(0);
  await button(page, "返回知识库").click();
  await button(page, "全部视频").click();
  await expect(page.locator(".daily-index > button")).toHaveCount(0);
});

test("字幕返回前停止读取，不写入当前条，也不读取后续条", async ({ page }) => {
  await openSources(page);
  await delaySubtitle(page);
  await page.getByRole("checkbox", { name: /^全选筛选结果/ }).check();
  await button(page, "读取所选").click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__test.requests.some(
          (r: any) => r.cmd === "read_bili_subtitles",
        ),
      ),
    )
    .toBe(true);
  await button(page, "停止读取").click();
  await page.evaluate(
    (result) => (window as any).__test.finish(result),
    subtitle,
  );
  await expect(page.getByText(/已停止读取/)).toBeVisible();
  await expect(button(page, "打开笔记")).toHaveCount(0);
  await expectSingleLocalRead(page);
  await button(page, "返回知识库").click();
  await expect(heading(page, "视频知识库")).toBeVisible();
  await button(page, "全部视频").click();
  await expect(page.getByText(chosen.title)).toHaveCount(0);
});

test("未登录可跨入口选择关键词结果并匿名读取，停用订阅不删笔记", async ({
  page,
}) => {
  await page.evaluate(({ bvid, title }) => {
    const state = (window as any).__test;
    Object.assign(state.account, { loggedIn: false, userId: null });
    state.defaults.search_bili_videos = [
      {
        bvid,
        title,
        author: "示例",
        publishedAt: Math.floor(Date.now() / 1000) - 10,
        views: 88,
        duration: "1:50",
        cover: "",
      },
    ];
  }, chosen);
  await button(page, "视频来源").click();
  await button(page, "关键词订阅").click();
  await page.getByRole("textbox", { name: "订阅关键词" }).fill("瓦片");
  await checkbox(page, "每天自动更新榜单").uncheck();
  await button(page, "保存并搜索").click();
  await video(page, chosen.title).check();
  await button(page, "返回知识库").click();
  await button(page, "每日精选").click();
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await button(page, "视频来源").click();
  await expect(video(page, chosen.title)).toBeChecked();
  await button(page, "读取所选").click();
  await expect(button(page, "打开笔记")).toBeVisible();
  const calls = await page.evaluate(() =>
    (window as any).__test.requests.filter(
      (r: any) => r.cmd === "read_bili_subtitles",
    ),
  );
  expect(calls).toEqual([
    {
      cmd: "read_bili_subtitles",
      args: expect.objectContaining({ expectedUserId: "", url: chosen.url }),
    },
  ]);
  await button(page, "关键词订阅").click();
  await button(page, "停用关键词订阅").click();
  await button(page, "确定").click();
  await expect(video(page, chosen.title)).toHaveCount(0);
  await button(page, "返回知识库").click();
  await button(page, "全部视频").click();
  await button(page, "有笔记").click();
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(page.locator(".daily-detail > header h2")).toHaveText(
    chosen.title,
  );
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText(subtitle.transcript);
});

test("选中多个来源中的同一视频，确认字幕缺失后只用原账号转录一次", async ({
  page,
}) => {
  await openSources(page);
  await page.evaluate(() => {
    const s = (window as any).__test;
    Object.assign(s.defaults.read_bili_subtitles, {
      missing: true,
      transcript: "",
    });
    s.defaults.transcribe_video = {
      transcript: "1\n00:00:01,000 --> 00:00:03,000\n检查地砖接缝。",
      warning: "",
    };
  });
  await video(page, chosen.title).check();
  await page.getByRole("button", { name: /^读取所选/ }).click();
  await button(page, "打开笔记").click();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText("检查地砖接缝");
  const calls = await page.evaluate(() =>
    (window as any).__test.requests.filter((r: any) =>
      [
        "read_bili_subtitles",
        "transcribe_video",
        "video_media",
        "analyze_video",
        "summarize_video",
      ].includes(r.cmd),
    ),
  );
  expect(calls).toEqual([
    {
      cmd: "read_bili_subtitles",
      args: expect.objectContaining({ url: chosen.url, expectedUserId: uid }),
    },
    {
      cmd: "transcribe_video",
      args: expect.objectContaining({
        url: chosen.url,
        localPath: null,
        expectedUserId: uid,
      }),
    },
  ]);
});
