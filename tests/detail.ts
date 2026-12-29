import { expect, type Page } from "@playwright/test";

const detail = (page: Page) => page.locator(".daily-detail");

export const transcriptText = (page: Page) =>
  detail(page).locator(".video-text .reading-source pre");

export const longSummary = (page: Page) =>
  detail(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "长总结", exact: true }) })
    .locator(":scope > pre");

export const openSourcesTab = (page: Page) =>
  detail(page)
    .getByRole("button", { name: /^原始资料 · \d+ 条评论$/ })
    .click();

export const openSummaryTab = (page: Page) =>
  detail(page).getByRole("button", { name: "总结", exact: true }).click();

export async function openNotes(page: Page) {
  await openSummaryTab(page);
  const toggle = detail(page).getByRole("button", {
    name: "笔记",
    exact: true,
  });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
