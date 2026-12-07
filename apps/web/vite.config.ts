import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// The dev server's origin. The daemon accepts it only when started with `--dev-origin` set to this
// exact origin (DEV_ORIGIN_FLAG in @sandtable/model), so the port is fixed: if it is taken,
// Vite fails instead of moving to another port the daemon would refuse.
const DEV_HOST = "127.0.0.1";
const DEV_PORT = 5173;

// SANDTABLE_DAEMON_URL=http://127.0.0.1:<port> sends /api to a running daemon.
// Without it, `npm run dev` uses the in-page mock in src/mock.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "SANDTABLE_");
  const daemon = env.SANDTABLE_DAEMON_URL ?? "";
  const mock = mode !== "production" && daemon === "";
  return {
    plugins: [react()],
    define: { __SANDTABLE_MOCK__: JSON.stringify(mock) },
    server: {
      host: DEV_HOST,
      port: DEV_PORT,
      strictPort: true,
      // The browser sees one origin, the dev server's, so no cross-origin request is made. The proxy
      // sets Host to the daemon's own address, which its Host check accepts, and passes Origin on
      // unchanged, which the daemon accepts because of --dev-origin. The event stream passes through.
      proxy: daemon === "" ? {} : { "/api": { target: daemon, changeOrigin: true } },
    },
    preview: { host: DEV_HOST },
    // The minifier drops the bundled packages' license headers, so their licenses go in a file of
    // their own next to the build, which the npm package carries.
    build: { target: "es2022", sourcemap: true, license: { fileName: "THIRD-PARTY-LICENSES.md" } },
  };
});
