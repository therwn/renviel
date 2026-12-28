import engine from "../src-tauri/src/engine.rs?raw";
import { describe, expect, it } from "vitest";
import {
  bridgeVersion, docsFindings, packageFindings, pluginFindings, remoteFindings, repoFindings, repoOf, skillFindings, sourceOf,
} from "../scripts/catalog-watch.mjs";
import { MCP_CATALOG } from "./mcp-catalog";
import plugins from "./plugins-catalog.json";

const levels = (f: { level: string }[]) => f.map((x) => x.level);
const NOW = Date.parse("2026-12-28");
const npm = (over: object = {}, at = "2026-12-01T00:00:00Z") => ({
  status: 200,
  body: { "dist-tags": { latest: "2.0.0" }, time: { "2.0.0": at }, versions: { "2.0.0": over } },
});

describe("catalog-watch", () => {
  it("finds what every directory entry runs", () => {
    for (const e of MCP_CATALOG) {
      const s = sourceOf(e);
      if (s.kind === "remote") expect(s.url, e.id).toMatch(/^https:\/\//);
      else expect(s.name, e.id).toMatch(/^(@[\w-]+\/)?[\w.-]+$/);
    }
    expect(sourceOf({ command: "npx", args: ["-y", "@playwright/mcp@latest", "--isolated"] })).toEqual({ kind: "npm", name: "@playwright/mcp" });
    expect(sourceOf({ command: "uvx", args: ["mcp-server-git"] })).toEqual({ kind: "pypi", name: "mcp-server-git" });
  });

  it("knows the bridge version the app starts", () => {
    expect(bridgeVersion(engine)).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("a package: gone, deprecated, quiet, or not reached", () => {
    const src = { kind: "npm", name: "x" } as const;
    expect(levels(packageFindings("x", src, { status: 404 }, NOW))).toEqual(["drift"]);
    expect(levels(packageFindings("x", src, npm({ deprecated: "use y" }), NOW))).toEqual(["drift"]);
    expect(levels(packageFindings("x", src, npm({}, "2025-01-01T00:00:00Z"), NOW))).toEqual(["note"]);
    expect(levels(packageFindings("x", src, { status: 0, error: "ENOTFOUND" }, NOW))).toEqual(["note"]);
    expect(packageFindings("x", src, npm(), NOW)).toEqual([]);
    const pypi = { status: 200, body: { info: { version: "1", yanked: true, yanked_reason: "broken" }, urls: [] } };
    expect(packageFindings("x", { kind: "pypi", name: "x" }, pypi, NOW)[0].text).toMatch(/broken/);
  });

  it("a remote server: the sign-in it has is the one we say", () => {
    expect(remoteFindings("x", { status: 401 }, false, { registration_endpoint: "https://a" })).toEqual([]);
    expect(remoteFindings("x", { status: 401 }, false, null)).toEqual([]);
    expect(levels(remoteFindings("x", { status: 401 }, false, { token_endpoint: "https://a" }))).toEqual(["drift"]);
    expect(remoteFindings("x", { status: 200 }, true, null)).toEqual([]);
    expect(levels(remoteFindings("x", { status: 401 }, true, null))).toEqual(["drift"]);
    expect(levels(remoteFindings("x", { status: 200 }, false, null))).toEqual(["note"]);
    expect(levels(remoteFindings("x", { status: 404 }, false, null))).toEqual(["drift"]);
    expect(levels(remoteFindings("x", { status: 503 }, false, null))).toEqual(["note"]);
  });

  it("a docs page and a repository: gone, moved, or refused", () => {
    const u = "https://a.dev/docs/mcp";
    expect(levels(docsFindings("x", u, { status: 404 }))).toEqual(["drift"]);
    expect(docsFindings("x", u, { status: 200, url: `${u}/#top` })).toEqual([]);
    expect(levels(docsFindings("x", u, { status: 200, url: "https://a.dev/new" }))).toEqual(["note"]);
    expect(levels(docsFindings("x", u, { status: 403 }))).toEqual(["note"]);
    expect(repoFindings("A/b", { status: 200, body: { archived: false, full_name: "a/b" } })).toEqual([]);
    expect(levels(repoFindings("a/b", { status: 200, body: { archived: true, full_name: "c/b" } }))).toEqual(["drift", "drift"]);
    expect(repoOf("https://github.com/a/b.git")).toBe("a/b");
    expect(repoOf("https://a.dev/b")).toBeNull();
  });

  it("plugins and skills against where they come from", () => {
    const [first, ...rest] = plugins.plugins;
    expect(pluginFindings(plugins.plugins, plugins.plugins.map((p) => p.name))).toEqual([]);
    expect(pluginFindings(plugins.plugins, rest.map((p) => p.name)).map((f) => f.text)).toEqual([expect.stringContaining(first.id)]);
    const s = { id: "s", path: "skills/s", repo: "a/b" };
    expect(skillFindings(s, { status: 200, text: "a" }, { status: 200, text: "a" })).toEqual([]);
    expect(levels(skillFindings(s, { status: 200, text: "a" }, { status: 200, text: "b" }))).toEqual(["behind"]);
    expect(levels(skillFindings(s, { status: 200, text: "a" }, { status: 404 }))).toEqual(["note"]);
    expect(levels(skillFindings(s, { status: 404 }, { status: 200, text: "a" }))).toEqual(["drift"]);
  });
});
