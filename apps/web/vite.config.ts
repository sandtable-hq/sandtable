import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// WORKBENCH_DAEMON_URL=http://127.0.0.1:<port> sends /api to a running daemon.
// Without it, `npm run dev` uses the in-page mock in src/mock.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "WORKBENCH_");
  const daemon = env.WORKBENCH_DAEMON_URL ?? "";
  const mock = mode !== "production" && daemon === "";
  return {
    plugins: [react()],
    define: { __WB_MOCK__: JSON.stringify(mock) },
    server: {
      host: "127.0.0.1",
      proxy: daemon === "" ? {} : { "/api": { target: daemon, changeOrigin: true } },
    },
    preview: { host: "127.0.0.1" },
    build: { target: "es2022", sourcemap: true },
  };
});
