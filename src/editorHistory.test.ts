import { describe, expect, it } from "vitest";
import {
  maxFileBytes,
  recordSnapshot,
  restoreRestriction,
} from "./editorHistory";
import { lineChanges } from "./lineChanges";

describe("项目文件历史", () => {
  it("版本差异以当前文件为起点，保留跨行修改中的共同内容", () => {
    const { blocks, added, removed } = lineChanges(
      "开头\r\n当前行\r\n保留\r\n变更前\r\n末尾",
      "开头\n历史行\n保留\n变更后\n恢复一行\n末尾",
    );
    expect(added).toBe(3);
    expect(removed).toBe(2);
    expect(
      blocks.filter((b) => b.mark === " ").flatMap((b) => b.lines),
    ).toEqual(["开头", "保留", "末尾"]);
    expect(lineChanges("", "新行")).toMatchObject({ added: 1, removed: 0 });
    expect(lineChanges("换行\r\n", "换行\n").blocks).toEqual([]);
  });
  it("一次替换大量行时依然展示全部改动", () => {
    const before = "原文\n".repeat(5_000);
    const after = "新版\n".repeat(5_000);
    expect(lineChanges(before, after)).toMatchObject({
      removed: 5_000,
      added: 5_000,
    });
  });
  it("不能从历史单独更改计划状态或恢复关联索引", () => {
    const plan = "plans/example.md";
    const current = "# 标题\r\nstatus: active\r\n- [ ] T1\r\n  status: doing";
    expect(restoreRestriction(plan, current, "status: active\n- [x] T1")).toBe(
      "",
    );
    expect(restoreRestriction(plan, current, "status: done")).toContain("状态");
    expect(
      restoreRestriction(plan, current, "status: active\nstatus: active"),
    ).toContain("状态");
    expect(
      restoreRestriction(plan, "status: done", "status: done\n- [ ] T1"),
    ).toContain("未完成");
    expect(restoreRestriction("plans.md", "", "")).toContain("索引");
    expect(restoreRestriction("plans/indexes/2026.md", "", "")).toContain(
      "索引",
    );
    expect(restoreRestriction("requirements/core.md", "a", "b")).toBe("");
  });
  it("按 UTF-8 字节判断大小，历史不可用不应使保存抛错", async () => {
    expect(
      await recordSnapshot("a", "brief.md", "字".repeat(maxFileBytes / 2)),
    ).toContain("512");
    expect(await recordSnapshot("a", "config.json", "{}")).toBe("");
    expect(await recordSnapshot("a", "brief.md", "")).toContain("历史写入失败");
  });
});
