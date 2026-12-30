/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { thirdPartyNotices } from "./scripts/notices.ts";
import { mermaidFrame } from "./scripts/mermaid-frame.ts";
import { browserStub } from "./scripts/browser-stub.ts";

const tauriDebug = process.env.TAURI_ENV_DEBUG === "true";

export default defineConfig({
  plugins: [react(), tailwindcss(), mermaidFrame(import.meta.dirname), thirdPartyNotices(), browserStub(import.meta.dirname)],
  clearScreen: false,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  // Tauri v2 names: the CLI hands the build hook TAURI_ENV_* (TAURI_ENV_DEBUG
  // only for `tauri build --debug`; the v1 TAURI_DEBUG is never set). A bare
  // "TAURI_" prefix would also expose TAURI_CONFIG / TAURI_SIGNING_PRIVATE_KEY
  // (release.sh exports it) to import.meta.env.
  envPrefix: ["VITE_", "TAURI_ENV_"],
  test: {
    // agent worktrees live in .claude/worktrees (a full copy of the repo each),
    // the site's own in backend/.claude
    exclude: [...configDefaults.exclude, "**/.claude/**"],
    // chrome.test.ts reads the theme tokens (styles.css?raw) — Vitest
    // hands every other CSS import an empty module
    css: { include: [/styles\.css/] },
  },
  build: {
    target: "es2021",
    minify: tauriDebug ? false : "oxc",
    // Vite 8 minifies CSS with Lightning CSS, which lowers it for the
    // es2021 browsers (`:-webkit-any()` copies, `-webkit-mask-composite`
    // rewritten in .edge-light). esbuild keeps the CSS the webviews were
    // checked with under Vite 6.
    cssMinify: tauriDebug ? false : "esbuild",
    sourcemap: tauriDebug,
  },
});
