import { expect, it } from "vitest";
import {
  openTasks,
  projectMatch,
  projectRecord,
  updateTask,
} from "./projectDesk";
it("按文件匹配多词，记录中完整保留需求原话", () => {
  const original = "  只处理显示部分，\n  保持 URL 不变。";
  const note = projectRecord("需求原话", original, "TILE-10", new Date());
  expect(note).toContain(original);
  expect(
    projectMatch("notes/123.md", note, "tile-10 url")?.line,
  ).toBeGreaterThan(0);
  expect(projectMatch("notes/123.md", note, "tile-10 未命中")).toBe(null);
});
it("状态变更和备注可往返，保留 CRLF 和其他说明", () => {
  const before = "- [ ] T1 编辑\r\n  其他说明\r\n- [ ] T2 复核";
  const blocked = updateTask(before, 0, "blocked", "等待需求确认");
  expect(blocked).toContain(
    "  status: blocked\r\n  备注：等待需求确认\r\n  其他说明",
  );
  expect(
    openTasks([{ title: "计划", status: "active", path: "a" }], {
      a: blocked,
    })[0].note,
  ).toBe("等待需求确认");
  const completed = updateTask(blocked, 0, "done");
  expect(completed).toContain("- [x] T1 编辑\r\n  备注：等待需求确认");
  expect(updateTask(completed, 0, "todo", "")).toBe(before);
});
