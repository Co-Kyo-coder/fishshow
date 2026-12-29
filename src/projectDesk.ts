import {
  parseTasks,
  setTaskStatus,
  projectName,
  section,
  labels,
  type Plan,
  type TaskStatus,
} from "./domain";

export function updateTask(
  text: string,
  line: number,
  status: TaskStatus,
  reason?: string,
) {
  const next = setTaskStatus(text, line, status);
  if (reason === undefined) return next;
  const newline = next.includes("\r\n") ? "\r\n" : "\n";
  const lines = next.split(/\r?\n/);
  const index =
    line + (["doing", "blocked", "cancelled"].includes(status) ? 2 : 1);
  if (/[\r\n]/.test(reason)) throw Error("备注请填写一行文字");
  if (lines[index]?.startsWith("  备注：")) lines.splice(index, 1);
  if (reason.trim()) lines.splice(index, 0, "  备注：" + reason.trim());
  return lines.join(newline);
}

export function planTasks(path: string, text: string) {
  const lines = text.split(/\r?\n/);
  return parseTasks(text).map((t) => {
    const i =
      t.line + (["doing", "blocked", "cancelled"].includes(t.status) ? 2 : 1);
    const note = lines[i]?.match(/^  备注：(.+)$/)?.[1] || "";
    return { ...t, path, note };
  });
}

export function openTasks(
  plans: { title: string; status: string; path: string }[],
  docs: Record<string, string>,
) {
  return plans
    .filter((p) => p.status === "active" || p.status === "paused")
    .flatMap((p) =>
      planTasks(p.path, docs[p.path] || "").map((t) => ({
        ...t,
        plan: p.title,
        paused: p.status === "paused",
      })),
    );
}

export function projectRecord(
  kind: string,
  body: string,
  source: string,
  when: Date,
) {
  const title = body.trim().split(/\r?\n/)[0];
  const short = Array.from(title).slice(0, 44).join("");
  return (
    "# " +
    kind +
    " · " +
    short +
    "\n\n" +
    when.toLocaleString("zh-CN", { hour12: false }) +
    (source.trim() ? "\n\n来源：" + source.trim() : "") +
    "\n\n## 记录原文\n\n" +
    body +
    "\n"
  );
}

export function projectMatch(path: string, body: string, query: string) {
  const terms = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const text = (path + "\n" + body).toLowerCase();
  if (!terms.every((term) => text.includes(term))) return null;
  let title = "",
    snippet = "",
    line = 0,
    score = 0;
  const rows = body.split(/\r?\n/);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!title && /^#\s/.test(row)) title = row.slice(2).trim();
    if (!terms.length && title) break;
    const lower = row.toLowerCase();
    const hits = terms.filter((t) => lower.includes(t));
    if (!hits.length || hits.length <= score) continue;
    score = hits.length;
    const start = Math.max(0, lower.indexOf(hits[0]) - 38);
    snippet =
      (start ? "…" : "") +
      row.slice(start, start + 130) +
      (row.length > start + 130 ? "…" : "");
    line = i + 1;
    if (score === terms.length) break;
  }
  return { path, title: title || path, score, line, snippet };
}

export function handoff(
  project: string,
  plans: Plan[],
  docs: Record<string, string>,
) {
  const lines = ["# " + projectName(project) + " · 项目交接"];
  const brief = docs["brief.md"]?.trim();
  if (brief) lines.push("", "## 项目简介", "", brief);
  const current = plans.filter(
    (p) => p.status === "active" || p.status === "paused",
  );
  if (!current.length) lines.push("", "没有进行中或暂停的计划。");
  for (const p of current) {
    const text = docs[p.path];
    lines.push(
      "",
      "## " + p.title + "（" + labels[p.status] + "）",
      "",
      p.path,
    );
    if (text === undefined) {
      lines.push("任务文件缺失，需核对。");
      continue;
    }
    const tasks = openTasks([p], docs);
    const done = tasks.filter((t) => t.status === "done").length;
    const remaining = tasks.filter(
      (t) => t.status !== "cancelled" && t.status !== "done",
    );
    lines.push("已完成 " + done + " 项，尚有 " + remaining.length + " 项。");
    for (const t of remaining.sort(
      (a, b) => Number(b.status === "blocked") - Number(a.status === "blocked"),
    )) {
      lines.push(
        "- " +
          labels[t.status] +
          " · " +
          t.text +
          (t.note ? "（" + t.note + "）" : ""),
      );
    }
    for (const name of ["设计理由", "验证与完成证据", "下一步"]) {
      const info = section(text, name);
      if (
        info &&
        ![
          "待记录实现决策与原因。",
          "尚未执行。",
          "从第一个未完成任务开始。",
        ].includes(info)
      )
        lines.push("", name, info);
    }
  }
  return lines.join("\n");
}
