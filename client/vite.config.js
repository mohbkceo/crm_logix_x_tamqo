import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.WEB_PORT || 5173),
    strictPort: true,
    proxy: {
      "/api": `http://127.0.0.1:${process.env.PORT || 4000}`,
      // Built-in public landing pages are served by the API.
      // Customer tracking pages and their files (not the workspace's own
      // /tracking and /team routes).
      "^/t(-static|-preview)?/": `http://127.0.0.1:${process.env.PORT || 4000}`,
      "/lp": `http://127.0.0.1:${process.env.PORT || 4000}`,
    },
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          charts: ["recharts"],
          react: ["react", "react-dom", "react-router-dom"],
        },
      },
    },
  },
});
