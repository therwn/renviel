// Builds a dev draft page into ONE self-contained HTML file (JS and CSS inline),
// so it opens anywhere, also as a plain file (a draft that imports app code
// needs Vite otherwise, and showed a blank page opened as a file).
// Usage: node scripts/build-preview.mjs src/dev/<page>.html <out.html>
import { build } from "vite";
import fs from "node:fs";
import path from "node:path";
const [page, out] = process.argv.slice(2);
const tmp = path.join(path.dirname(out), ".preview-build");
await build({
  configFile: path.resolve("vite.config.ts"),
  logLevel: "warn",
  base: "./",
  build: {
    outDir: tmp,
    emptyOutDir: true,
    assetsInlineLimit: 1e9,
    cssCodeSplit: false,
    modulePreload: false,
    rolldownOptions: { input: path.resolve(page), output: { codeSplitting: false } },
  },
});
const htmlPath = path.join(tmp, path.relative(path.resolve("."), path.resolve(page)));
let html = fs.readFileSync(htmlPath, "utf8");
html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g, (_, src) => {
  const js = fs.readFileSync(path.resolve(path.dirname(htmlPath), src), "utf8");
  return `<script type="module">${js.replace(/<\/script/g, "<\\/script")}</script>`;
});
html = html.replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/g, (_, href) => `<style>${fs.readFileSync(path.resolve(path.dirname(htmlPath), href), "utf8")}</style>`);
fs.writeFileSync(out, html);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(out, Math.round(fs.statSync(out).size / 1024) + " KB", /src="[^"]*\.js"|href="[^"]*\.css"/.test(html) ? "STILL HAS EXTERNAL FILES" : "self-contained");
