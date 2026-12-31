import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  // The QR worker starts on first scan. Avoid reloading an in-flight scan
  // when Vite discovers its dependency for the first time.
  optimizeDeps: { include: ["jsqr"] },
  build: {
    rollupOptions: {
      input: ["index.html", "legacy-notebook.html", "video-migration.html"],
    },
  },
  server: { port: 1420, strictPort: true },
  clearScreen: false,
});
