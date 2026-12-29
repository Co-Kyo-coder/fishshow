import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: ["index.html", "legacy-notebook.html", "video-migration.html"],
    },
  },
  server: { port: 1420, strictPort: true },
  clearScreen: false,
});
