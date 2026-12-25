// The plain-browser stub (dev/ipc-stub.js, with a made-up account) belongs to
// the dev server: index.html, which is what a build ships, has none of it.
import { describe, expect, it } from "vitest";
import html from "../index.html?raw";
import plugin from "../scripts/browser-stub.ts?raw";
import config from "../vite.config.ts?raw";
import stub from "./dev/ipc-stub.js?raw";

describe("the plain-browser stub", () => {
  it("is put into index.html by the dev server only", () => {
    expect(html).not.toMatch(/__RENVIEL_STUB__|__TAURI_INTERNALS__ =|me@example\.com/);
    expect(stub).toContain("window.__RENVIEL_STUB__ = true;");
    expect(plugin).toContain('apply: "serve"');
    expect(config).toContain("browserStub(import.meta.dirname)");
  });
});
