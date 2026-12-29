import { expect, it } from "vitest";
import { findVideoNote } from "./notes";
import type { SavedReading } from "../reading";

const bv = "BV1xx411c7mD";
function note(id: string, sourceUrl: string): SavedReading {
  return {
    id,
    origin: "local",
    edited: true,
    updated: 1,
    revision: 2,
    item: { id, sourceUrl, title: id, summary: "", points: [], tools: [] },
  };
}

it("matches mobile and shared links by BV and part, excluding imported summaries", () => {
  const first = note("first", `https://www.bilibili.com/video/${bv}/?p=1&t=80`);
  const second = note(
    "second",
    `https://m.bilibili.com/video/${bv}?p=2&from=x`,
  );
  const rows: SavedReading[] = [
    { ...first, id: "legacy", origin: "fishing" },
    note("other", `https://example.org/video/${bv}`),
    second,
    first,
  ];
  expect(findVideoNote({ id: bv }, rows)).toBe(first);
  expect(findVideoNote({ id: bv + "?p=2" }, rows)).toBe(second);
  expect(findVideoNote({ id: bv + "?p=3" }, rows)).toBeUndefined();
});

it("matches local imports in either direction without guessing from titles", () => {
  const local = note("local-id", "");
  expect(findVideoNote({ id: "note:" + local.id }, [local])).toBe(local);
  expect(findVideoNote({ id: "daily-id", noteId: local.id }, [local])).toBe(
    local,
  );
  expect(findVideoNote({ id: "other" }, [local])).toBeUndefined();
});
