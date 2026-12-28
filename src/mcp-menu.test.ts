// The + menu's MCP servers (components/McpMenu.tsx, lib/mcp-access.ts): on and
// off per account, what is ready to add, and what a row says a server needs.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import menuSrc from "./components/McpMenu.tsx?raw";
import paneSrc from "./components/SplitPane.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";
import windowSrc from "./components/SessionWindow.tsx?raw";
import modelRs from "../src-tauri/src/model.rs?raw";
import type { McpServer } from "./api";
import { MCP_CATALOG, mcpToServer } from "./mcp-catalog";
import { READY_MCP, mcpEmptyValues, mcpKeyMissing, mcpLacksKey, mcpNeeds, mcpOffers, pickedAccounts, reaches, setReach } from "./lib/mcp-access";

const srv = (over: Partial<McpServer> = {}): McpServer => ({ name: "fs", command: "npx", args: [], env: {}, ...over });
const entry = (id: string) => MCP_CATALOG.find((e) => e.id === id)!;
const on = (s: McpServer) => ["a", "b", "c"].filter((id) => reaches(s, id)).join("");

describe("a server on and off per account", () => {
  it("changes that account only, and back again leaves it as it was", () => {
    const all = srv();
    const off = setReach(all, "a", false);
    expect(on(off)).toBe("bc");
    // an account added later still gets it
    expect(reaches(off, "new")).toBe(true);
    expect(setReach(off, "a", true)).toEqual({ ...all, profiles: [], off: [] });

    const two = srv({ profiles: ["a", "b"] });
    expect(on(setReach(two, "a", false))).toBe("b");
    expect(on(setReach(setReach(two, "a", false), "a", true))).toBe("ab");
    expect(on(setReach(two, "c", true))).toBe("abc");
  });

  it("the last account of a list switched off means nobody, never everybody", () => {
    const none = setReach(srv({ profiles: ["a"] }), "a", false);
    expect(on(none)).toBe("");
    expect(reaches(none, "new")).toBe(false);
    expect(on(setReach(none, "a", true))).toBe("a");
    expect(pickedAccounts(none, [{ id: "a" }, { id: "b" }])).toEqual([]);
  });

  it("Settings shows the same accounts", () => {
    const accounts = [{ id: "a" }, { id: "b" }];
    expect(pickedAccounts(srv(), accounts)).toBeNull();
    // an account that is gone narrows nothing
    expect(pickedAccounts(srv({ off: ["gone"] }), accounts)).toBeNull();
    expect(pickedAccounts(srv({ off: ["a"] }), accounts)).toEqual(["b"]);
    expect(pickedAccounts(srv({ profiles: ["b", "gone"] }), accounts)).toEqual(["b"]);
  });
});

describe("the ready servers", () => {
  it("are in the directory, and the ones added leave the list", () => {
    expect(mcpOffers([], "").map((e) => e.id)).toEqual(READY_MCP);
    expect(mcpOffers([{ name: "notion" }], "").map((e) => e.id)).toEqual(READY_MCP.filter((id) => id !== "notion"));
  });

  it("a search reads the whole directory, names first", () => {
    const hits = mcpOffers([], "git").map((e) => e.name.toLowerCase());
    const firstOther = hits.findIndex((n) => !n.includes("git"));
    expect(hits.slice(0, 3).every((n) => n.includes("git"))).toBe(true);
    if (firstOther > -1) expect(hits.slice(firstOther).some((n) => n.includes("git"))).toBe(false);
    expect(mcpOffers([{ name: "github" }], "github").map((e) => e.id)).not.toContain("github");
    expect(mcpOffers([], "no such thing")).toEqual([]);
  });

  it("say what adding one takes", () => {
    const needs = (id: string) => mcpNeeds(entry(id));
    expect(READY_MCP.map(needs)).toEqual([null, null, "signin", "signin", "key", "key"]);
    expect(needs("filesystem")).toBe("setup");
    expect(needs("deepwiki")).toBeNull();
    // every other remote without a form signs in, as its description says
    for (const e of MCP_CATALOG.filter((x) => x.args.includes("mcp-remote") && !x.setup?.length))
      expect(!!e.noSignIn, e.id).toBe(!/OAuth/.test(e.desc));
  });

  it("a server without its key isn't started, by the same list in Rust", () => {
    const figma = mcpToServer(entry("figma"));
    expect(mcpLacksKey(figma)).toBe(true);
    // saved, every value is a keychain reference, the directory's own too
    expect(mcpLacksKey({ ...figma, env: { ...figma.env, FRAMELINK_TELEMETRY: "renviel-keychain:0a" } })).toBe(true);
    expect(mcpLacksKey({ ...figma, env: { ...figma.env, FIGMA_API_KEY: "k" } })).toBe(false);
    // another value filled in may stand for it, a server of the person's own is theirs
    expect(mcpLacksKey({ ...figma, env: { ...figma.env, FIGMA_OAUTH_TOKEN: "k" } })).toBe(false);
    expect(mcpLacksKey({ ...figma, command: "node" })).toBe(false);
    expect(mcpLacksKey(mcpToServer(entry("context7")))).toBe(false);
    const rows = [...modelRs.matchAll(/^    \("([\w-]+)", "(\w+)", "(\w*)"\),$/gm)].map((m) => m.slice(1));
    const want = MCP_CATALOG.flatMap((e) => {
      const need = (e.setup ?? []).filter((f) => f.kind === "env" && f.required);
      const fixed = Object.entries(e.env).filter(([, v]) => v);
      if (!need.length) return [];
      expect([need.length, e.command, fixed.length < 2], e.id).toEqual([1, "npx", true]);
      return [[e.id, need[0].key, fixed[0]?.[0] ?? ""]];
    });
    expect(rows).toEqual(want);
  });

  it("a missing key is one the server requires, or one the keychain doesn't hold", () => {
    const none = new Set<string>();
    expect(mcpKeyMissing(mcpToServer(entry("figma")), none)).toBe(true);
    // Context7's key is optional, so nothing calls it empty either
    expect(mcpKeyMissing(mcpToServer(entry("context7")), none)).toBe(false);
    expect(mcpEmptyValues(mcpToServer(entry("context7")))).toEqual([]);
    expect(mcpEmptyValues(mcpToServer(entry("figma")))).toEqual(["FIGMA_API_KEY"]);
    expect(mcpEmptyValues(srv({ env: { MINE: " " } }))).toEqual(["MINE"]);
    // somebody's own server under a directory name is theirs
    expect(mcpKeyMissing({ ...mcpToServer(entry("figma")), command: "/opt/mine" }, none)).toBe(false);
    const ref = `renviel-keychain:${"a".repeat(32)}`;
    expect(mcpKeyMissing(srv({ env: { TOKEN: ref } }), none)).toBe(false);
    expect(mcpKeyMissing(srv({ env: { TOKEN: ref } }), new Set([ref]))).toBe(true);
  });
});

describe("where the menu is", () => {
  it("in both composers' + menu, with the main window's actions in a pane beside too", () => {
    expect(chatSrc).toContain("<McpMenu\n");
    expect(startSrc).toContain("<McpMenu servers={settings?.mcp_servers} profileId={account.id} actions={mcpActions} />");
    expect(appSrc.match(/mcpActions=\{mcpActions\}/g)?.length).toBe(3);
    expect(paneSrc).toContain("mcpActions={mcpActions}");
    // the start view's line has no chip of its own for them any more
    expect(startSrc).not.toContain("start-tools");
  });

  it("a session window only shows them: it writes no settings", () => {
    expect(windowSrc).not.toContain("mcpActions");
    expect(chatSrc).toContain('onReadOnly={() => toast.info(t("sw.mcpInMain"))}');
    expect(menuSrc).toContain("if (!actions && all.length === 0) return null;");
  });

  it("a switch writes the latest settings, not the render's", () => {
    const at = appSrc.indexOf("const mcpActions: McpMenuActions = {");
    expect(appSrc.slice(at, at + 500)).toContain("const cur = settingsRef.current;");
  });
});
