import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In dev, the API runs on :8000 and Vite proxies /api to it, matching nginx in production.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": process.env.API_URL ?? "http://localhost:8000" },
  },
});
