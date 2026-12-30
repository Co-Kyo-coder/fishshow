import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";
import { openSourcesTab, transcriptText } from "./detail";

const uid = "74400123";
const mention = {
  bvid: "BV1xx411c7mD",
  title: "自动拼接瓦片",
  url: "https://www.bilibili.com/video/BV1xx411c7mD",
  sources: ["@ 我的消息"],
  updatedAt: 1700000100,
};
const favorite = {
  bvid: "BV1xx411c7mE",
  title: "制作调色板",
  url: "https://www.bilibili.com/video/BV1xx411c7mE",
  sources: ["收藏夹 · 美术"],
  updatedAt: 1700000200,
};
const transcript = "00:04 为每条瓦片边缘标记颜色，再选择颜色匹配的邻居。";

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "视频知识库" }),
  ).toBeVisible();
});

async function openInbox(page: Page, signedIn = true) {
  await page.evaluate(
    ({ signedIn, uid, items }) => {
      const state = (window as any).__test;
      Object.assign(state.account, {
        loggedIn: signedIn,
        userId: signedIn ? uid : null,
      });
      state.feed.items = items;
    },
    { signedIn, uid, items: [mention, favorite] },
  );
  await page.getByRole("button", { name: "视频来源", exact: true }).click();
  await expect(page.getByRole("heading", { name: "视频来源" })).toBeVisible();
}

function requests(page: Page, command: string) {
  return page.evaluate(
    (cmd) =>
      (window as any).__test.requests
        .filter((r: any) => r.cmd === cmd)
        .map((r: any) => r.args),
    command,
  );
}

test("获取二维码失败时显示具体原因，重试成功后清除提示", async ({ page }) => {
  await openInbox(page, false);
  const reason = "B 站没有返回有效的官方登录二维码";
  await page.evaluate((message) => {
    (window as any).__test.failures.bili_qr_start = message;
  }, reason);
  await page.getByRole("button", { name: "扫码登录" }).click();
  await expect(page.getByText(reason)).toBeVisible();
  await expect(page.getByText(/请检查网络/)).toHaveCount(0);
  await expect(page.getByRole("img", { name: "B 站登录二维码" })).toHaveCount(
    0,
  );
  await page.evaluate(() => {
    delete (window as any).__test.failures.bili_qr_start;
  });
  await page.getByRole("button", { name: "重新获取二维码" }).click();
  await expect(page.getByRole("img", { name: "B 站登录二维码" })).toBeVisible();
  await expect(page.getByText(reason)).toHaveCount(0);
});

test("扫码待确认、登录成功和退出会更新同一个收件箱", async ({ page }) => {
  await openInbox(page, false);
  await page.clock.install();
  await page.getByRole("button", { name: "扫码登录" }).click();
  const code = page.getByRole("img", { name: "B 站登录二维码" });
  await expect(code).toBeVisible();
  await page.evaluate(() => {
    (window as any).__test.qr.outcome = "scanned";
  });
  await page.clock.runFor(3100);
  await expect(page.getByText("已扫码，请在手机上确认登录。")).toBeVisible();
  await expect(page.getByText("UID " + uid)).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__test.qr.outcome = "confirmed";
  });
  await page.clock.runFor(3100);
  await expect(page.getByText("UID " + uid)).toBeVisible();
  await expect(code).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: mention.title }),
  ).toBeVisible();
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByRole("button", { name: "扫码登录" })).toBeVisible();
  await expect(page.getByText("UID " + uid)).toHaveCount(0);
  await expect(page.getByText(mention.title)).toHaveCount(0);
  expect(await requests(page, "bili_logout")).toEqual([
    { expectedUserId: uid },
  ]);
});

test("取消或过期的二维码释放会话，并可获取新二维码", async ({ page }) => {
  await openInbox(page, false);
  await page.clock.install();
  await page.getByRole("button", { name: "扫码登录" }).click();
  await page.getByRole("button", { name: "取消扫码" }).click();
  await expect(page.getByRole("img", { name: "B 站登录二维码" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "扫码登录" }).click();
  await page.evaluate(() => {
    (window as any).__test.qr.outcome = "expired";
  });
  await page.clock.runFor(3100);
  await expect(page.getByText("二维码已过期，请重新获取。")).toBeVisible();
  await page.getByRole("button", { name: "重新获取二维码" }).click();
  await expect(page.getByRole("img", { name: "B 站登录二维码" })).toBeVisible();
  expect(await requests(page, "bili_qr_cancel")).toEqual([
    { id: "qr-session-1" },
    { id: "qr-session-2" },
  ]);
  expect(await requests(page, "bili_qr_poll")).toEqual([
    { id: "qr-session-2" },
  ]);
});

test("收件箱按来源筛选、修改自动检查范围，并把选中的视频读成笔记", async ({
  page,
}) => {
  await openInbox(page);
  const mentions = page.getByLabel("自动检查 @ 我的消息");
  const favorites = page.getByLabel("自动检查收藏夹");
  await expect(mentions).not.toBeChecked();
  await mentions.check();
  await favorites.check();
  await mentions.uncheck();
  expect(await requests(page, "bili_feed_options")).toEqual([
    { mentions: true, favorites: false, expectedUserId: uid },
    { mentions: true, favorites: true, expectedUserId: uid },
    { mentions: false, favorites: true, expectedUserId: uid },
  ]);
  await page.getByRole("button", { name: "立即刷新" }).click();
  expect(await requests(page, "bili_feed_sync")).toContainEqual({
    manual: true,
    expectedUserId: uid,
  });
  const filter = page.getByLabel("按来源筛选");
  await filter.selectOption({ label: "@ 我的消息" });
  await expect(page.getByText(mention.title, { exact: true })).toBeVisible();
  await expect(page.getByText(favorite.title, { exact: true })).toHaveCount(0);
  await filter.selectOption({ label: "收藏夹 · 美术" });
  await expect(page.getByText(mention.title, { exact: true })).toHaveCount(0);
  const selected = page
    .getByRole("listitem")
    .filter({ hasText: favorite.title });
  await page.evaluate(
    (subtitle) => {
      (window as any).__test.defaults.read_bili_subtitles = subtitle;
    },
    { title: favorite.title, sourceUrl: favorite.url, transcript },
  );
  await selected.getByRole("button", { name: "阅读视频" }).click();
  await expect(
    page.getByRole("heading", { level: 2, name: favorite.title }),
  ).toBeVisible();
  const detail = page.locator(".daily-detail");
  await expect(detail.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await openSourcesTab(page);
  await expect(transcriptText(page)).toContainText(transcript);
  await page.getByRole("button", { name: "返回视频来源" }).click();
  await expect(
    selected.getByRole("button", { name: "打开笔记" }),
  ).toBeVisible();
  expect(await requests(page, "read_bili_subtitles")).toEqual([
    expect.objectContaining({
      url: favorite.url,
      rightsConfirmed: true,
      sessdata: null,
      expectedUserId: uid,
    }),
  ]);
  expect(await requests(page, "analyze_video")).toHaveLength(0);
});

test("自动读取只处理已开启的来源，重复刷新保留同一份笔记", async ({ page }) => {
  await openInbox(page);
  await page.evaluate(
    (subtitle) => {
      (window as any).__test.defaults.read_bili_subtitles = subtitle;
    },
    { title: mention.title, sourceUrl: mention.url, transcript },
  );
  const autoRead = page.getByLabel("自动读取字幕并保存笔记");
  await expect(autoRead).not.toBeChecked();
  await page.getByLabel("自动检查 @ 我的消息").check();
  await expect
    .poll(async () =>
      (await requests(page, "bili_feed_sync")).some(
        (args: any) => args.manual === false,
      ),
    )
    .toBe(true);
  expect(await requests(page, "read_bili_subtitles")).toHaveLength(0);
  await autoRead.check();
  await page.getByText("近期字幕读取记录").click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "已加入笔记" }),
  ).toContainText(mention.title);
  const syncs = (await requests(page, "bili_feed_sync")).filter(
    (r: any) => !r.manual,
  ).length;
  await page.getByRole("button", { name: "立即刷新" }).click();
  await expect
    .poll(
      async () =>
        (await requests(page, "bili_feed_sync")).filter((r: any) => !r.manual)
          .length,
    )
    .toBeGreaterThan(syncs);
  await page.getByRole("button", { name: "返回知识库" }).click();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await page.getByRole("button", { name: "有笔记", exact: true }).click();
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: new RegExp(mention.title) }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: new RegExp(favorite.title) }),
  ).toHaveCount(0);
  expect(await requests(page, "read_bili_subtitles")).toEqual([
    expect.objectContaining({
      url: mention.url,
      rightsConfirmed: true,
      sessdata: null,
      expectedUserId: uid,
    }),
  ]);
  expect(await requests(page, "analyze_video")).toHaveLength(0);
});

test("后台只在字幕缺失时转录选中的 @ 消息", async ({ page }) => {
  await openInbox(page);
  await page.evaluate((item) => {
    const state = (window as any).__test;
    state.defaults.read_bili_subtitles = {
      title: item.title,
      sourceUrl: item.url,
      missing: true,
      transcript: "",
    };
    state.defaults.transcribe_video = {
      transcript:
        "1\n00:00:01,000 --> 00:00:04,000\n本地保存自动读取的音轨文字。",
      warning: "",
    };
  }, mention);
  await page.getByLabel("自动检查 @ 我的消息").check();
  await page.getByLabel("自动读取字幕并保存笔记").check();
  await page.getByText("近期字幕读取记录").click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "已加入笔记" }),
  ).toContainText(mention.title);
  expect(await requests(page, "transcribe_video")).toEqual([
    expect.objectContaining({
      url: mention.url,
      expectedUserId: uid,
      localPath: null,
    }),
  ]);
  expect(await requests(page, "read_bili_subtitles")).toHaveLength(1);
  expect(await requests(page, "analyze_video")).toHaveLength(0);
});
