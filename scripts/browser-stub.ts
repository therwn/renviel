// Puts src/dev/ipc-stub.js into index.html on the dev server: `npm run dev` in
// a plain browser has no Tauri bridge. A build never contains it.
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export function browserStub(root: string): Plugin {
  const file = path.resolve(root, "src/dev/ipc-stub.js");
  return {
    name: "renviel-browser-stub",
    apply: "serve",
    // the app's page only, not the draft pages in src/dev. An inline script, so
    // it runs before the app's module script
    transformIndexHtml: (_html, ctx) =>
      ctx.path === "/index.html" ? [{ tag: "script", children: fs.readFileSync(file, "utf8"), injectTo: "head" }] : [],
  };
}
