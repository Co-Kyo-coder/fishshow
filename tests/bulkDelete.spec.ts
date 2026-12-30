import { expect, type Page } from "@playwright/test";
import {
  blank,
  emptyMaterials,
  locator,
  type Video,
} from "../src/daily/domain";
import type { SavedReading } from "../src/reading";
import { videoDatabaseName } from "../src/videoDatabase";
import { mockDesktop, test } from "./desktop";

const part1: Video = {
  ...locator("BV1xx411c7mD"),
  title: "地图基础 P1",
  author: "制图师",
  views: 123,
  publishedAt: 1700000000,
  duration: "02:30",
  cover: "",
  keywords: ["地图"],
  seen: 1700000000000,
  revision: 1,
  hasData: true,
};
const part2: Video = {
  ...part1,
  ...locator(part1.url + "?p=2"),
  title: "练习视频 P2",
  keywords: [],
};

function note(id: string, title: string, sourceUrl = ""): SavedReading {
  return {
    id,
    edited: true,
    origin: sourceUrl ? "bili" : "local",
    revision: 1,
    updated: part1.seen,
    item: { id, title, sourceUrl, summary: title, points: [], tools: [] },
  };
}
const linked = note("linked", "地图基础 P1 笔记", part1.url);
const standalone = note("standalone", "练习记录");

// The app creates the schema in a fresh Playwright context. Inspect all five
// stores to distinguish deleting a row from merely hiding it in the list.
function catalog(
  page: Page,
  action: "seed" | "edit" | "read" | "failed" = "read",
) {
  return page.evaluate(
    async ({ name, action, index, videos, notes, material }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onupgradeneeded = () => req.transaction!.abort();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
      });
      try {
        const stores = [
          "library",
          "videos",
          "materials",
          "readings",
          "transcripts",
        ];
        const tx = db.transaction(
          stores,
          action === "read" ? "readonly" : "readwrite",
        );
        if (action === "seed") {
          tx.objectStore("library").put(index, "index");
          for (const video of videos) {
            tx.objectStore("videos").add(video);
            tx.objectStore("materials").add(
              { ...material, transcript: video.title + "字幕" },
              video.id,
            );
          }
          for (const entry of notes) {
            tx.objectStore("readings").add(entry);
            tx.objectStore("transcripts").add(
              entry.item.title + "原文",
              entry.id,
            );
          }
        } else if (action === "failed") {
          tx.objectStore("materials").put(
            { ...material, source: "", warnings: ["没有读取到素材"] },
            videos[1].id,
          );
        } else if (action === "edit") {
          const entry = notes[0];
          tx.objectStore("readings").put({
            ...entry,
            revision: entry.revision + 1,
            item: { ...entry.item, summary: "另一窗口刚保存的修改" },
          });
        }
        const requests = stores.map((store) => tx.objectStore(store).getAll());
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
        return Object.fromEntries(
          stores.map((store, i) => [store, requests[i].result]),
        );
      } finally {
        db.close();
      }
    },
    {
      name: videoDatabaseName,
      action,
      index: {
        ...blank,
        prefs: { ...blank.prefs, keywords: part1.keywords },
        videos: [part1.id, part2.id],
        latest: [part1.id],
      },
      videos: [part1, part2],
      notes: [linked, standalone],
      material: { ...emptyMaterials(), source: "字幕" },
    },
  );
}

const empty = (page: Page) =>
  page.getByRole("heading", { name: "还没有视频笔记" });
const choose = (page: Page, title: string) =>
  page.getByRole("checkbox", { name: "选择视频 " + title, exact: true });
const all = (page: Page) =>
  page.getByRole("checkbox", { name: /^全选筛选结果/ });
const remove = (page: Page) => page.getByRole("button", { name: /^删除所选/ });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "删除所选视频" });
const confirm = (page: Page) =>
  dialog(page).getByRole("button", { name: "确认删除" }).click();

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.goto("/");
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await expect(empty(page)).toBeVisible();
  await catalog(page, "seed");
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await expect(page.getByLabel("视频列表")).toContainText(
    standalone.item.title,
  );
  await page.getByRole("button", { name: "多选", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /^选择视频 / })).toHaveCount(
    3,
  );
});

test("筛选旧记录时核对素材和原文，只存错误提示的条目不算已采集", async ({
  page,
}) => {
  const before = await catalog(page, "failed");
  await page.getByRole("button", { name: "取消多选" }).click();
  const status = page.getByLabel("采集状态", { exact: true });
  await status.selectOption("pending");
  const rows = page.locator(".daily-index>button");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(part2.title);
  await status.selectOption("collected");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: standalone.item.title })).toHaveCount(1);
  expect(await catalog(page)).toEqual(before);
});

test("取消不改资料，确认仅删除所选笔记及视频，保留同 BV 的另一分 P", async ({
  page,
}) => {
  const before = await catalog(page);
  await choose(page, linked.item.title).check();
  await choose(page, standalone.item.title).check();
  await remove(page).click();
  await expect(dialog(page)).toContainText("2 条视频");
  await expect(dialog(page)).toContainText("2 份关联笔记及原文");
  await expect(dialog(page)).toContainText(part1.bvid + " · P1");
  await expect(dialog(page)).not.toContainText(part2.title);
  await dialog(page).getByRole("button", { name: "取消" }).click();
  await expect(dialog(page)).toBeHidden();
  expect(await catalog(page)).toEqual(before);
  await expect(choose(page, linked.item.title)).toBeChecked();
  await remove(page).click();
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByLabel("视频列表")).not.toContainText(
    linked.item.title,
  );
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await expect(page.getByLabel("视频列表")).toContainText(part2.title);
  expect(await catalog(page)).toMatchObject({
    library: [{ videos: [part2.id], latest: [] }],
    videos: [part2],
    materials: [{ transcript: part2.title + "字幕" }],
    readings: [],
    transcripts: [],
  });
});

test("搜索改变时清空之前的勾选，全选只删除当前筛选结果", async ({ page }) => {
  await choose(page, linked.item.title).check();
  const search = page.getByLabel("搜索视频", { exact: true });
  await search.fill("练习");
  await expect(choose(page, linked.item.title)).toHaveCount(0);
  await expect(remove(page)).toBeDisabled();
  await all(page).check();
  await expect(choose(page, part2.title)).toBeChecked();
  await expect(choose(page, standalone.item.title)).toBeChecked();
  await remove(page).click();
  await expect(dialog(page)).toContainText("2 条视频");
  await expect(dialog(page)).toContainText("1 份关联笔记及原文");
  await expect(dialog(page)).toContainText(part2.bvid + " · P2");
  await expect(dialog(page)).not.toContainText(linked.item.title);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByLabel("视频列表").getByText(part2.title)).toHaveCount(
    0,
  );
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await expect(page.getByLabel("视频列表")).toContainText(linked.item.title);
  expect(await catalog(page)).toMatchObject({
    library: [{ videos: [part1.id], latest: [part1.id] }],
    videos: [part1],
    materials: [{ transcript: part1.title + "字幕" }],
    readings: [linked],
    transcripts: [linked.item.title + "原文"],
  });
});

test("全选删除后重载仍为空库", async ({ page }) => {
  await all(page).check();
  await remove(page).click();
  await expect(dialog(page)).toContainText("3 条视频");
  await confirm(page);
  await expect(empty(page)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "全部视频", exact: true }).click();
  await expect(empty(page)).toBeVisible();
  expect(await catalog(page)).toMatchObject({
    library: [{ videos: [], latest: [] }],
    videos: [],
    materials: [],
    readings: [],
    transcripts: [],
  });
});

test("确认期间另一窗口更新笔记时，整批删除中止并保留修改", async ({ page }) => {
  await all(page).check();
  await remove(page).click();
  await expect(dialog(page)).toBeVisible();
  const changed = await catalog(page, "edit");
  await confirm(page);
  await expect(dialog(page).getByRole("alert")).toContainText(
    "本次未删除任何记录",
  );
  await expect(page.locator('[role="alert"]')).toHaveCount(1);
  expect(await catalog(page)).toEqual(changed);
});

test("后台仍在读取时不删除，读取完成后可原样重试", async ({ page }) => {
  const before = await catalog(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        void navigator.locks.request(
          "fishshow-bili-auto-read",
          () =>
            new Promise<void>((release) => {
              (window as any).__test.releaseRead = release;
              resolve();
            }),
        );
      }),
  );
  await all(page).check();
  await remove(page).click();
  await confirm(page);
  await expect(dialog(page).getByRole("alert")).toContainText(
    "正在后台读取视频",
  );
  expect(await catalog(page)).toEqual(before);
  await page.evaluate(() => (window as any).__test.releaseRead());
  await confirm(page);
  await expect(empty(page)).toBeVisible();
});

test("全选可取消，分类切换清空勾选，窄窗口可查看删除清单", async ({ page }) => {
  await all(page).check();
  await all(page).uncheck();
  await expect(remove(page)).toBeDisabled();
  await choose(page, standalone.item.title).check();
  await expect(all(page)).toHaveJSProperty("indeterminate", true);
  await page.getByRole("button", { name: "有笔记", exact: true }).click();
  await expect(remove(page)).toBeDisabled();
  await all(page).check();
  for (const [width, height] of [
    [1320, 860],
    [840, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    const list = page.getByLabel("视频列表");
    await expect(list).toContainText("已选 2 / 2");
    await expect(choose(page, part2.title)).toHaveCount(0);
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    if (process.env.FISHSHOW_SCREENSHOTS)
      await list.screenshot({ path: `test-results/batch-list-${width}.png` });
    await remove(page).click();
    await expect(dialog(page)).not.toContainText(part2.title);
    expect(
      await dialog(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (process.env.FISHSHOW_SCREENSHOTS)
      await dialog(page).screenshot({
        path: `test-results/batch-dialog-${width}.png`,
      });
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  }
  await page.getByRole("button", { name: "取消多选" }).click();
  await expect(all(page)).toHaveCount(0);
  await expect(page.locator(".daily-index > button")).toHaveCount(2);
});
