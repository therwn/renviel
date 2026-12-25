// Times renderMarkdown in WKWebView, the macOS app's engine (macOS only):
// bundles page.ts with esbuild, builds wk.swift with swiftc, loads the page
// offscreen with the chat's .msg-body rules and prints its JSON ({ engine,
// rows: [{ kind, name, ms, budget, plain }], layout: [{ name, width, ms,
// plain }] }). Nothing leaves the machine. Used by src/markdown-webview.test.mjs
// (RV_WEBKIT=1); run by hand: node scripts/markdown-webview/run.mjs
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rv-markdown-webview-"));
try {
  await build({
    // another page in place of page.ts (a probe), when one is named
    entryPoints: [path.resolve(process.argv[2] ?? path.join(here, "page.ts"))],
    bundle: true,
    format: "iife",
    target: "es2022",
    outfile: path.join(out, "page.js"),
    logLevel: "warning",
  });
  // the app's .msg-body rules (plain CSS in styles.css), over the reset
  // Tailwind's preflight makes (every margin, padding and border 0)
  const styles = fs.readFileSync(path.join(here, "../../src/styles.css"), "utf8");
  const msgBody = styles.match(/^\.msg-body[^{]*\{[^}]*\}/gm) ?? [];
  const css = "*,::before,::after{box-sizing:border-box;margin:0;padding:0;border:0 solid}body{font:14px/1.5 sans-serif}" + msgBody.join("\n");
  fs.writeFileSync(
    path.join(out, "page.html"),
    `<!doctype html><html><head><meta charset="utf-8"><title>markdown</title><style>${css}</style></head><body><script src="page.js"></script></body></html>`,
  );
  execFileSync("swiftc", ["-O", path.join(here, "wk.swift"), "-o", path.join(out, "wk")], { stdio: "inherit" });
  execFileSync(path.join(out, "wk"), [path.join(out, "page.html"), path.join(out, "result.json")], {
    stdio: "inherit",
    timeout: 300_000,
  });
  process.stdout.write(fs.readFileSync(path.join(out, "result.json"), "utf8"));
} finally {
  fs.rmSync(out, { recursive: true, force: true });
}
