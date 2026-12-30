import { expect, type Page } from "@playwright/test";
import { blank, emptyMaterials, locator } from "../src/daily/domain";
import { videoDatabaseName } from "../src/videoDatabase";
import { mockDesktop, test } from "./desktop";
import {
  longSummary,
  openNotes,
  openSourcesTab,
  transcriptText,
} from "./detail";

const video = {
  ...locator("BV1xx411c7mD"),
  title: "迁移前的视频标题",
  author: "原作者",
  views: 3000,
  publishedAt: 1700000000,
  duration: "05:30",
  cover: "",
  keywords: ["旧版订阅"],
  seen: 1700000000000,
  short: "已有短总结",
  hasData: true,
  revision: 4,
};
const library = {
  ...blank,
  prefs: { ...blank.prefs, keywords: video.keywords },
  videos: [video],
  latest: [video.id],
  refreshed: video.seen,
};
const materials = {
  ...emptyMaterials(),
  transcript: "迁移前的原始字幕",
  source: "字幕",
  frames: [
    {
      seconds: 12,
      src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    },
  ],
  description: "原视频简介",
  comments: [{ text: "保留的评论", likes: 6 }],
  digest: {
    short: video.short,
    long: "原来的长总结",
    links: [],
    prompts: [],
    model: "reader",
  },
  generatedAt: video.seen,
};
const note = {
  id: "existing-note",
  edited: true,
  origin: "bili",
  revision: 3,
  updated: video.seen,
  item: {
    id: "existing-note",
    title: "用户改过的笔记标题",
    sourceUrl: video.url + "?p=1&t=80",
    summary: "用户改过的笔记摘要",
    points: ["原来的知识点"],
    tools: [],
  },
};

// Set up both old databases before any application code opens the new one.
async function seed(page: Page, cover = "") {
  await mockDesktop(page);
  await page.route("**/seed.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>seed</title>",
    }),
  );
  await page.goto("/seed.html");
  await page.evaluate(
    async ({ library, materials, note }) => {
      function create(
        name: string,
        stores: string[],
        write: (tx: IDBTransaction) => void,
      ) {
        return new Promise<void>((resolve, reject) => {
          const req = indexedDB.open(name, 1);
          req.onupgradeneeded = () => {
            for (const store of stores)
              req.result.createObjectStore(
                store,
                store === "readings" ? { keyPath: "id" } : undefined,
              );
            write(req.transaction!);
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            req.result.close();
            resolve();
          };
        });
      }
      await create("fishshow.daily", ["library", "materials"], (tx) => {
        tx.objectStore("library").put(library, "index");
        tx.objectStore("materials").put(materials, library.videos[0].id);
      });
      await create("fishshow-readings", ["readings", "transcripts"], (tx) => {
        tx.objectStore("readings").put(note);
        tx.objectStore("transcripts").put(materials.transcript, note.id);
      });
    },
    { library: { ...library, videos: [{ ...video, cover }] }, materials, note },
  );
}

function contents(page: Page, name = videoDatabaseName) {
  return page.evaluate(
    (name) =>
      new Promise<Record<string, unknown[]>>((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onupgradeneeded = () => req.transaction!.abort();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(Array.from(db.objectStoreNames));
          const result: Record<string, unknown[]> = {};
          for (const store of Array.from(db.objectStoreNames)) {
            const get = tx.objectStore(store).getAll();
            get.onsuccess = () => {
              result[store] = get.result;
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve(result);
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
    name,
  );
}

async function assertLegacyIntact(page: Page) {
  expect(await contents(page, "fishshow.daily")).toEqual({
    library: [library],
    materials: [materials],
  });
  expect(await contents(page, "fishshow-readings")).toEqual({
    readings: [note],
    transcripts: [materials.transcript],
  });
}

async function assertMigrated(page: Page) {
  await expect(
    page.getByRole("heading", { level: 1, name: "视频知识库" }),
  ).toBeVisible();
  await expect(page.locator(".daily-index>button")).toHaveCount(1);
  await expect(page.locator(".daily-detail > header h2")).toHaveText(
    note.item.title,
  );
  expect(await contents(page)).toMatchObject({
    meta: [{ phase: "ready", version: 1 }],
    library: [{ ...library, videos: [video.id] }],
    videos: [video],
    materials: [materials],
    readings: [note],
    transcripts: [materials.transcript],
  });
}

const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const confirm = (page: Page) =>
  page
    .getByRole("dialog", { name: "确认操作" })
    .getByRole("button", { name: "确定" })
    .click();

test("列表优先显示原封面，原封面失效后改用本机已有截图，不改写视频", async ({
  page,
}) => {
  const address = "https://i0.hdslb.com/bfs/archive/sample.jpg";
  await seed(page, address);
  let available = true;
  await page.route(address, (route) =>
    available
      ? route.fulfill({
          contentType: "image/png",
          body: Buffer.from(materials.frames[0].src.split(",")[1], "base64"),
        })
      : route.abort(),
  );
  const image = page.locator(".daily-index .daily-cover img");
  await page.goto("/");
  await expect(image).toHaveJSProperty("naturalWidth", 1);
  await expect(image).toHaveAttribute("src", address);
  available = false;
  await page.reload();
  await expect(image).toHaveAttribute("src", materials.frames[0].src);
  await expect(image).toHaveJSProperty("naturalWidth", 1);
  expect((await contents(page)).videos).toEqual([{ ...video, cover: address }]);
});

test("旧库迁移到一个目录，保留笔记和订阅，删除后重启不会重新导入", async ({
  page,
}) => {
  await seed(page);
  await page.goto("/");
  await assertMigrated(page);
  await expect(page.locator(".daily-index .daily-cover img")).toHaveAttribute(
    "src",
    materials.frames[0].src,
  );
  await click(page, "每日精选");
  await expect(page.locator(".daily-keywords")).toContainText(
    video.keywords[0],
  );
  await click(page, "总结");
  await expect(longSummary(page)).toContainText(materials.digest.long);
  await expect(
    page.getByRole("button", { name: "笔记", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await openSourcesTab(page);
  await expect(page.getByRole("img", { name: "视频截图 1" })).toHaveJSProperty(
    "naturalWidth",
    1,
  );
  await expect(transcriptText(page)).toHaveText(materials.transcript);
  await openNotes(page);
  await expect(page.locator(".reading-summary")).toHaveText(note.item.summary);
  await click(page, "收藏视频");
  await expect(page.getByRole("button", { name: "取消收藏" })).toBeVisible();
  await click(page, "移除笔记");
  await confirm(page);
  await expect(page.locator(".daily-detail > header h2")).toHaveText(
    video.title,
  );
  await page.reload();
  await expect(page.locator(".daily-detail > header h2")).toHaveText(
    video.title,
  );
  expect(await contents(page)).toMatchObject({
    videos: [{ ...video, saved: true }],
    materials: [materials],
    readings: [],
    transcripts: [],
  });
  await click(page, "移除视频");
  await confirm(page);
  await expect(page.locator(".daily-index>button")).toHaveCount(0);
  expect(await contents(page)).toMatchObject({
    library: [{ ...library, videos: [], latest: [] }],
    videos: [],
    materials: [],
    readings: [],
    transcripts: [],
  });
  await assertLegacyIntact(page);
});

test("复制过程中断会保留旧资料，重启可以从头迁移并校验所有记录", async ({
  page,
}) => {
  await seed(page);
  await page.addInitScript((destination) => {
    if (sessionStorage.getItem("allowMigration")) return;
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (
        this.transaction.db.name === destination &&
        this.name === "transcripts"
      ) {
        sessionStorage.setItem("interrupted", "yes");
        throw new DOMException("Test interruption", "QuotaExceededError");
      }
      return key === undefined
        ? add.call(this, value)
        : add.call(this, value, key);
    };
  }, videoDatabaseName);
  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("interrupted")))
    .toBe("yes");
  expect(await contents(page)).toMatchObject({
    meta: [{ phase: "copying" }],
    transcripts: [],
  });
  await assertLegacyIntact(page);
  await page.evaluate(() => sessionStorage.setItem("allowMigration", "yes"));
  await click(page, "重新加载视频库");
  await assertMigrated(page);
  await assertLegacyIntact(page);
});

test("多个窗口同时启动只发布一份已校验的视频库", async ({ page, context }) => {
  await seed(page);
  const second = await context.newPage();
  await mockDesktop(second);
  await Promise.all([page.goto("/"), second.goto("/")]);
  await Promise.all([assertMigrated(page), assertMigrated(second)]);
  await assertLegacyIntact(page);
});

test("离线迁移入口只汇报条数，跨批迁移的分 P 可单独打开", async ({ page }) => {
  await seed(page);
  await page.evaluate(
    async ({ note, video }) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("fishshow-readings");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(["readings", "transcripts"], "readwrite");
          for (let p = 2; p <= 12; p++) {
            const id = "part-" + p;
            tx.objectStore("readings").add({
              ...note,
              id,
              item: {
                ...note.item,
                id,
                title: "旧笔记 P" + p,
                sourceUrl: video.url + "?p=" + p,
              },
            });
            tx.objectStore("transcripts").add("原文 P" + p, id);
          }
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      });
    },
    { note, video },
  );
  await page.addInitScript(() => {
    (window as any).__test.defaults.finish_video_migration = true;
  });
  for (let i = 0; i < 2; i++) {
    await page.goto("/video-migration.html");
    await expect
      .poll(() => page.evaluate(() => (window as any).__test.requests))
      .toEqual([
        { cmd: "finish_video_migration", args: { counts: [1, 1, 12, 12] } },
      ]);
  }
  await page.goto("/");
  await click(page, "全部视频");
  await expect(page.locator(".daily-index>button")).toHaveCount(12);
  await page
    .locator(".daily-index>button")
    .filter({ hasText: "旧笔记 P12" })
    .click();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toHaveText("原文 P12");
  await page
    .locator(".daily-index>button")
    .filter({ hasText: note.item.title })
    .click();
  await openSourcesTab(page);
  await expect(transcriptText(page)).toHaveText(materials.transcript);
});
