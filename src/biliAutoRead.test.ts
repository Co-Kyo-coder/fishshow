import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  autoReadEnabled,
  candidates,
  readScope,
  retryTime,
  saveReadScope,
  settingsEvent,
  type AutoReadResult,
} from "./biliAutoRead";

const first = "BV1xx411c7mD";
const second = "BV1xx411c7mE";
const third = "BV1xx411c7mF";
const both = { mentions: true, favorites: true };
const video = (
  bvid: string,
  sources: string[],
  updatedAt: number,
  folderIds?: string[],
) => ({
  bvid,
  sources,
  folderIds,
  updatedAt,
  title: "字幕",
  url: "https://www.bilibili.com/video/" + bvid,
});

describe("account read scope", () => {
  const uid = "42";
  const values = new Map<string, string>();
  const chosen = {
    folderIds: ["18446744073709551615"],
    selectedOnly: true,
    selectedBvids: [first],
  };
  beforeEach(() => {
    values.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("isolates choices by UID, signals successful changes and leaves automation off", () => {
    const changed = vi.fn();
    window.addEventListener(settingsEvent, changed);
    saveReadScope(uid, { ...chosen, selectedBvids: [first, first] });
    expect(readScope(uid)).toEqual(chosen);
    expect(readScope("43")).toEqual({
      folderIds: null,
      selectedOnly: false,
      selectedBvids: [],
    });
    expect(autoReadEnabled(uid)).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: { userId: uid } }),
    );
    saveReadScope(uid, { ...chosen, folderIds: [] });
    expect(readScope(uid).folderIds).toEqual([]);
    saveReadScope(uid, { ...chosen, folderIds: null });
    expect(readScope(uid).folderIds).toBeNull();
  });

  it("rejects invalid choices and never broadens a damaged setting to all videos", () => {
    saveReadScope(uid, chosen);
    const changed = vi.fn();
    window.addEventListener(settingsEvent, changed);
    expect(() => saveReadScope(uid, { ...chosen, folderIds: [""] })).toThrow();
    expect(() =>
      saveReadScope(uid, { ...chosen, selectedBvids: ["bad"] }),
    ).toThrow();
    expect(changed).not.toHaveBeenCalled();
    expect(readScope(uid)).toEqual(chosen);
    for (const damaged of [
      "{",
      "null",
      '{"folderIds":null,"selectedOnly":false}',
    ]) {
      localStorage.setItem([...values.keys()][0], damaged);
      const scope = readScope(uid);
      expect(scope.selectedOnly).toBe(true);
      expect(scope.selectedBvids).toEqual([]);
    }
  });
  it("stores selections independently by part while preserving the P1 key", () => {
    const p2 = first + "?p=2";
    saveReadScope(uid, { ...chosen, selectedBvids: [first, p2, p2] });
    expect(readScope(uid).selectedBvids).toEqual([first, p2]);
    for (const part of ["0", "1", "02", "2&p=3", "4294967296", "-4"]) {
      expect(() =>
        saveReadScope(uid, {
          ...chosen,
          selectedBvids: [first + "?p=" + part],
        }),
      ).toThrow();
    }
    expect(readScope(uid).selectedBvids).toEqual([first, p2]);
  });
  it("saves manual video choices without waking auto read until they affect its scope", () => {
    const changed = vi.fn();
    window.addEventListener(settingsEvent, changed);
    const manual = {
      folderIds: null,
      selectedOnly: false,
      selectedBvids: [first],
    };
    saveReadScope(uid, manual);
    saveReadScope(uid, { ...manual, selectedBvids: [second] });
    expect(readScope(uid).selectedBvids).toEqual([second]);
    expect(changed).not.toHaveBeenCalled();
    saveReadScope(uid, { ...manual, selectedOnly: true });
    saveReadScope(uid, {
      ...manual,
      selectedOnly: true,
      selectedBvids: [first, second],
    });
    expect(changed).toHaveBeenCalledTimes(2);
    saveReadScope(uid, manual);
    saveReadScope(uid, { ...manual, folderIds: [] });
    expect(changed).toHaveBeenCalledTimes(4);
  });
});

describe("automatic subtitle reading", () => {
  it("keeps the selected part and its retries separate from P1 even for shared links", () => {
    const p1 = video(first, ["@ 我的消息"], 8);
    const p2 = { ...p1, url: p1.url + "?p=2" };
    const items = [
      { ...p2, url: p2.url + "&t=90" },
      p1,
      p2,
      { ...p2, bvid: second },
      { ...p2, url: p2.url + "&p=3" },
    ];
    const id = first + "?p=2";
    const history = new Map<string, AutoReadResult>();
    const queue = (selectedBvids: string[]) =>
      candidates(items, both, history, 10, {
        selectedOnly: true,
        selectedBvids,
        folderIds: null,
      }).map((i) => i.url);
    expect(queue([first])).toEqual([p1.url]);
    expect(queue([id])).toEqual([p2.url]);
    expect(queue([first, id, second])).toEqual([p2.url, p1.url]);
    const record: AutoReadResult = {
      userId: "42",
      bvid: first,
      status: "saved",
      title: p1.title,
      updated: 0,
      attempts: 0,
      retryAt: 0,
    };
    history.set(first, record);
    expect(queue([first, id])).toEqual([p2.url]);
    history.set(id, { ...record, bvid: id, status: "retry", retryAt: 20 });
    expect(queue([first, id])).toEqual([]);
    expect(candidates(items, both, history, 20)).toMatchObject([
      { id, url: p2.url, bvid: first, title: "字幕 · P2" },
    ]);
  });

  it("processes enabled sources only, deduplicates and skips saved or deferred items", () => {
    const mentions = ["@ 我的消息"],
      favorites = ["收藏夹 · 教程"];
    const items = [
      video(first, favorites, 1),
      video(second, mentions, 8),
      video(first, mentions, 6),
      video(third, favorites, 4),
    ];
    const history = new Map<string, AutoReadResult>();
    expect(
      candidates(items, { mentions: true, favorites: false }, history, 10).map(
        (i) => i.bvid,
      ),
    ).toEqual([second, first]);
    expect(candidates(items, both, history, 10).map((i) => i.bvid)).toEqual([
      second,
      first,
      third,
    ]);
    const record = {
      userId: "123",
      bvid: second,
      title: "",
      status: "saved" as const,
      updated: 4,
      attempts: 0,
      retryAt: 0,
    };
    history.set(second, record);
    history.set(third, {
      ...record,
      bvid: third,
      status: "retry",
      attempts: 1,
      retryAt: 20,
    });
    expect(candidates(items, both, history, 10).map((i) => i.bvid)).toEqual([
      first,
    ]);
    expect(candidates(items, both, history, 20).map((i) => i.bvid)).toEqual([
      first,
      third,
    ]);
  });

  it("backs off failed subtitle reads and caps retries at once a day", () => {
    expect(retryTime(50, 1)).toBe(50 + 30 * 60000);
    expect(retryTime(50, 2)).toBe(50 + 60 * 60000);
    expect(retryTime(50, 20)).toBe(50 + 24 * 60 * 60000);
  });

  it("matches stable folder IDs before deduplication, independently of enabled mentions", () => {
    const items = [
      video(first, ["收藏夹 · 教程"], 10, ["1"]),
      video(second, ["收藏夹 · 教程"], 9, ["3"]),
      video(third, ["@ 我的消息", "收藏夹 · 教程"], 8, ["1"]),
      video(first, ["收藏夹 · 改名"], 7, ["1", "2"]),
    ];
    const scope = { folderIds: ["2"], selectedOnly: false, selectedBvids: [] };
    const queue = (folderIds: string[] | null, sources = both) =>
      candidates(items, sources, new Map(), 11, { ...scope, folderIds }).map(
        (i) => i.bvid,
      );
    expect(queue(["2"])).toEqual([third, first]);
    expect(queue(["2"], { mentions: false, favorites: true })).toEqual([first]);
    expect(queue(["2"], { mentions: true, favorites: false })).toEqual([third]);
    expect(queue([])).toEqual([third]);
    expect(queue(null)).toEqual([first, second, third]);
  });

  it("requires both explicit video selection and an eligible source in selected-only mode", () => {
    const items = [
      video(first, ["@ 我的消息"], 3),
      video(second, ["收藏夹 · 教程"], 2, ["1"]),
      video(third, ["收藏夹 · 教程"], 1),
    ];
    const queue = (selectedBvids: string[]) =>
      candidates(items, both, new Map(), 10, {
        folderIds: ["1"],
        selectedOnly: true,
        selectedBvids,
      }).map((i) => i.bvid);
    expect(queue([])).toEqual([]);
    expect(queue([second, third])).toEqual([second]);
    expect(queue([first])).toEqual([first]);
  });
});
