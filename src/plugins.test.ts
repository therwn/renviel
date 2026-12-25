import { describe, expect, it } from "vitest";
import pluginsRs from "../src-tauri/src/plugins.rs?raw";
import { dict } from "./i18n";
import {
  PLUGINS,
  PLUGIN_CATEGORIES,
  PLUGIN_MARKETS,
  catalogEntry,
  filterPlugins,
  pluginAccounts,
  pluginCli,
  pluginError,
  pluginHolders,
  pluginId,
  runsPrograms,
  type CatalogPlugin,
} from "./lib/plugins";
import type { InstalledPlugin, Profile } from "./api";

const PARTS = ["commands", "agents", "skills", "hooks", "mcp", "lsp", "styles", "apps"];
const langs = [dict.en, dict.tr] as Record<string, string>[];

describe("plugin catalog", () => {
  it("every entry is complete, in both languages, and points at a known marketplace", () => {
    const ids = new Set<string>();
    for (const p of PLUGINS) {
      expect(ids.has(p.id), p.id).toBe(false);
      ids.add(p.id);
      expect(PLUGIN_MARKETS[p.market], `${p.id} market`).toBeTruthy();
      // one plain argv token each side of the @, like plugins.rs `plain_id`
      expect(pluginId(p), p.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(PLUGIN_CATEGORIES, p.id).toContain(p.category);
      expect(p.parts.length, `${p.id} parts`).toBeGreaterThan(0);
      for (const x of p.parts) expect(PARTS, `${p.id} ${x}`).toContain(x);
      expect(p.url, p.id).toMatch(/^https:\/\//);
      expect(p.title.trim() && p.author.trim() && p.en.trim() && p.tr.trim(), p.id).toBeTruthy();
      expect(p.en, p.id).not.toBe(p.tr);
    }
    for (const m of Object.values(PLUGIN_MARKETS)) expect(["claude", "codex"]).toContain(m.cli);
  });

  it("every category, part and message has its words in both languages", () => {
    const keys = [
      ...PLUGIN_CATEGORIES.map((c) => `custom.pluginCat.${c}`),
      ...PARTS.map((x) => `custom.plugins.part.${x}`),
      ...["failed", "timeout", "git", "command", "cliMissing", "wrongCli", "managed", "notListed", "notInCatalog", "other"].map((k) => `custom.plugins.err.${k}`),
    ];
    for (const k of keys) for (const l of langs) expect(l[k], k).toBeTruthy();
  });

  it("the Rust side reads the same file", () => {
    expect(pluginsRs).toContain('include_str!("../../src/plugins-catalog.json")');
  });
});

describe("plugin rules", () => {
  const entry = PLUGINS[0];
  const row = (over: Partial<InstalledPlugin> = {}): InstalledPlugin => ({
    id: pluginId(entry),
    name: entry.name,
    marketplace: PLUGIN_MARKETS[entry.market].name,
    version: "1.0.0",
    enabled: true,
    scope: "user",
    catalog_id: entry.id,
    mcp: [],
    path: null,
    ...over,
  });

  it("finds who holds an entry by its CLI id or its catalog id", () => {
    expect(pluginHolders(entry, { a: [row()], b: [], c: undefined })).toEqual(["a"]);
    expect(pluginHolders(entry, { a: [row({ catalog_id: null })] })).toEqual(["a"]);
    expect(catalogEntry(row({ catalog_id: null }))?.id).toBe(entry.id);
    expect(catalogEntry(row({ id: "other@elsewhere", name: "other", marketplace: "elsewhere", catalog_id: null }))).toBeUndefined();
  });

  it("knows a Codex entry under any name of its catalog", () => {
    const codex = PLUGINS.find((p) => pluginCli(p) === "codex");
    expect(codex, "a Codex entry").toBeTruthy();
    for (const market of ["openai-curated", "openai-curated-remote", "openai-api-curated"]) {
      const x = row({ id: `${codex!.name}@${market}`, name: codex!.name, marketplace: market, catalog_id: null });
      expect(catalogEntry(x)?.id, market).toBe(codex!.id);
      expect(pluginHolders(codex!, { a: [x] }), market).toEqual(["a"]);
    }
    // the same name in someone else's marketplace is not the entry
    expect(catalogEntry(row({ id: `${codex!.name}@elsewhere`, name: codex!.name, marketplace: "elsewhere", catalog_id: null }))).toBeUndefined();
    expect(pluginError("plugin:not-in-catalog:superpowers").key).toBe("custom.plugins.err.notInCatalog");
  });

  it("only signed-in Claude Code and Codex accounts take plugins", () => {
    const prof = (id: string, provider: string, hint: string | null) => ({ id, provider, account_hint: hint, label: id }) as unknown as Profile;
    const list = [prof("c", "claude", "a@b"), prof("x", "codex", "x@y"), prof("g", "kiro", "k"), prof("n", "claude", null)];
    expect(pluginAccounts(list).map((p) => p.id)).toEqual(["c", "x"]);
    expect(pluginAccounts(list, "codex").map((p) => p.id)).toEqual(["x"]);
  });

  it("search, category and CLI narrow the list", () => {
    expect(filterPlugins(PLUGINS, "", "all", "all")).toHaveLength(PLUGINS.length);
    expect(filterPlugins(PLUGINS, entry.title.toUpperCase(), "all", "all").map((p) => p.id)).toContain(entry.id);
    expect(filterPlugins(PLUGINS, "", entry.category, pluginCli(entry)).every((p) => p.category === entry.category && pluginCli(p) === pluginCli(entry))).toBe(true);
    expect(filterPlugins(PLUGINS, "zzzz-no-such-plugin", "all", "all")).toHaveLength(0);
  });

  it("hooks, MCP and language servers count as running programs", () => {
    const p = (parts: CatalogPlugin["parts"]) => ({ parts });
    expect(runsPrograms(p(["skills", "commands"]))).toBe(false);
    expect(runsPrograms(p(["skills", "hooks"]))).toBe(true);
    expect(runsPrograms(p(["mcp"]))).toBe(true);
    expect(runsPrograms(p(["lsp"]))).toBe(true);
  });

  it("explains the backend's codes and keeps the CLI's own words", () => {
    expect(pluginError("plugin:failed:Plugin \"x\" not found in marketplace \"m\"")).toEqual({ key: "custom.plugins.err.failed", detail: 'Plugin "x" not found in marketplace "m"' });
    // a colon inside the CLI's words stays
    expect(pluginError("plugin:failed:error: a: b").detail).toBe("error: a: b");
    expect(pluginError("Error: plugin:timeout").key).toBe("custom.plugins.err.timeout");
    expect(pluginError("plugin:command").key).toBe("custom.plugins.err.command");
    expect(pluginError("plugin:cli-missing:codex").key).toBe("custom.plugins.err.cliMissing");
    expect(pluginError("profile not found")).toEqual({ key: "custom.plugins.err.other", detail: "profile not found" });
  });
});

describe("removing a plugin another one needs", () => {
  it("requiredBy reads the backend's refusal and nothing else", async () => {
    const { requiredBy } = await import("./lib/plugins");
    expect(requiredBy("plugin:required-by:kit, pro")).toBe("kit, pro");
    expect(requiredBy("Error: plugin:required-by:kit")).toBe("kit");
    expect(requiredBy("plugin:managed:x@m")).toBeNull();
    expect(requiredBy("something else")).toBeNull();
  });

  it("the directory asks, and only a yes removes it anyway", async () => {
    const src = (await import("./components/PluginDirectory.tsx?raw")).default as string;
    const at = src.indexOf("const names = requiredBy(e);");
    expect(at).toBeGreaterThan(-1);
    const after = src.slice(at, at + 600);
    expect(after).toContain('t("custom.plugins.requiredBy", { names, title })');
    expect(after.indexOf("confirmDialog(")).toBeLessThan(after.indexOf("api.pluginRemove(pid, x.id, true)"));
    const api = (await import("./api.ts?raw")).default as string;
    expect(api).toContain('invoke<InstalledPlugin[]>("plugin_remove", { id, plugin, force })');
  });
});
