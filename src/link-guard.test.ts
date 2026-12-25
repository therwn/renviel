import { describe, expect, it } from "vitest";
import { isAppLink } from "./lib/link-guard";
import { PURIFY_CFG, SAFE_LINK } from "./lib/markdown";
import mainSrc from "./main.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";

// no link may take an app window to the app's own
// protocols, where Tauri hands the document the IPC key.
describe("links to the app's own protocols", () => {
  const app = [
    "http://rvvisual.localhost/s1/v1",
    "HTTPS://RVVISUAL.LOCALHOST./s1/v1",
    "http://x@rvvisual.localhost/s1",
    "http:\\\\rvvisual.localhost\\s1",
    "http://tauri.localhost/",
    "https://asset.localhost/f.png",
    "http://ipc.localhost/cmd",
    "rvvisual://localhost/s1/v1",
    "tauri://localhost/index.html",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "blob:https://x/1",
  ];
  const web = ["https://example.com/a", "http://localhost:3000/", "https://docs.renviel.com/#x", "#section", "/relative", "mailto:a@b.c"];

  it("are refused by the click guard, web links are not", () => {
    for (const h of app) expect(isAppLink(h), h).toBe(true);
    for (const h of web) expect(isAppLink(h), h).toBe(false);
  });

  it("are dropped from agent markdown", () => {
    for (const h of ["http://rvvisual.localhost/s1/v1", "https://tauri.localhost/", "http://rvvisual%2Elocalhost/x"]) {
      expect(SAFE_LINK.test(h), h).toBe(false);
    }
    for (const h of ["https://example.com/", "http://localhost:3000/", "mailto:a@b.c"]) expect(SAFE_LINK.test(h), h).toBe(true);
    // the sanitizer's link rule is this one (renderMarkdown needs a DOM: not run here)
    expect(PURIFY_CFG.ALLOWED_URI_REGEXP).toBe(SAFE_LINK);
  });

  it("is installed in every app window", () => {
    expect(mainSrc).toMatch(/installLinkGuard\(\);\s*\n\s*ReactDOM\.createRoot/);
  });
});

// a file an agent's link names opens only inside the
// session's folders, checked by the backend before the editor reads it
describe("an agent's file link", () => {
  it("goes through session_file (or open_session_html), never straight to the editor", () => {
    const fn = chatSrc.slice(chatSrc.indexOf("const openAgentFile = (path: string) => {"), chatSrc.indexOf("const releaseFollow"));
    expect(fn).toMatch(/api\s*\.sessionFile\(session\.id, path\)/);
    expect(fn).toContain("api.openSessionHtml(session.id, path)");
    expect(fn).not.toMatch(/props\.onOpenFile\(abs\)|onOpenFile\(path\)/);
  });
});
