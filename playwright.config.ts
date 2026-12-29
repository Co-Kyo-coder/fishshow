import { defineConfig } from "@playwright/test";

const port = Number(process.env.FISHSHOW_UI_PORT || 1467);
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests",
  use: {
    baseURL: url,
    channel: "msedge",
    headless: true,
    viewport: { width: 1320, height: 860 },
  },
  webServer: {
    command: `npm run dev -- --port ${port} --strictPort`,
    url: url,
    reuseExistingServer: !process.env.CI,
  },
});
