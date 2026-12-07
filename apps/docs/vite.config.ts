import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// The built site is static files that work from any web server path and from the file system:
// relative asset paths, routes in the URL's hash, and one classic script instead of a module,
// because browsers refuse module scripts and crossorigin requests from file:// pages.
function classicScript(): Plugin {
  return {
    name: "docs-classic-script",
    apply: "build",
    enforce: "post",
    transformIndexHtml(html) {
      return html.replace(/<script type="module" crossorigin src=/g, "<script defer src=").replace(/ crossorigin(?=[ >])/g, "");
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), classicScript()],
  server: { host: "127.0.0.1", port: 5180 },
  preview: { host: "127.0.0.1", port: 5180 },
  build: {
    target: "es2022",
    // The bundled packages' licenses, in a file next to the site (the minifier drops their headers).
    license: { fileName: "THIRD-PARTY-LICENSES.md" },
    cssCodeSplit: false,
    // A single script: a classic script cannot load chunks with import().
    rolldownOptions: { output: { format: "iife", codeSplitting: false } },
  },
});
