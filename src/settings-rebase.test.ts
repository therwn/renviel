// Saving Settings keeps what other places saved while it was open or hidden:
// only the fields changed on the page are laid over the latest settings.
// AGENTS.md → Settings as a page.
import { describe, expect, it } from "vitest";
import modalSrc from "./components/SettingsModal.tsx?raw";
import { rebaseSettings } from "./lib/settings-rebase";

type S = {
  debug_log?: boolean;
  transcript_view?: string;
  permissions: Record<string, string>;
  model_favorites?: string[];
  models: Record<string, string>;
};

const base: S = { debug_log: false, transcript_view: "all", permissions: { claude: "ask", codex: "auto" }, model_favorites: ["a"], models: { claude: "opus" } };

describe("rebaseSettings", () => {
  it("keeps the page's edits and takes everything else from the latest settings", () => {
    const staged = { ...base, debug_log: true };
    const latest = { ...base, transcript_view: "answers", model_favorites: ["a", "b"], permissions: { ...base.permissions, codex: "plan" } };
    expect(rebaseSettings(staged, base, latest)).toEqual({ ...latest, debug_log: true });
  });

  it("merges inside an object: one provider changed here, another elsewhere", () => {
    const staged = { ...base, permissions: { ...base.permissions, claude: "auto" } };
    const latest = { ...base, permissions: { ...base.permissions, codex: "plan" } };
    expect(rebaseSettings(staged, base, latest).permissions).toEqual({ claude: "auto", codex: "plan" });
  });

  it("the page wins a field both changed, and a key it removed stays removed", () => {
    const staged = { ...base, transcript_view: "all-tools", models: {} };
    const latest = { ...base, transcript_view: "answers" };
    const out = rebaseSettings(staged, base, latest);
    expect(out.transcript_view).toBe("all-tools");
    expect(out.models).toEqual({});
  });

  it("takes the MCP servers one by one: the + menu switches and adds them too", () => {
    type M = { name: string; command?: string; env?: Record<string, string>; off?: string[]; profiles?: string[] };
    const rebase = (staged: M[], was: M[], latest: M[]) =>
      rebaseSettings<{ mcp_servers?: M[] }>({ mcp_servers: staged }, { mcp_servers: was }, { mcp_servers: latest }).mcp_servers;
    const [git, fig, docs]: M[] = [{ name: "github", command: "npx" }, { name: "figma", env: { KEY: "" } }, { name: "docs" }];
    const keyed = { ...fig, env: { KEY: "k" } };
    const gitOff = { ...git, off: ["p1"] };
    // a key typed here, another server switched off and a third added there
    expect(rebase([git, keyed], [git, fig], [gitOff, fig, docs])).toEqual([gitOff, keyed, docs]);
    // the same server: both changes stay
    expect(rebase([git, keyed], [git, fig], [git, { ...fig, off: ["p1"] }])).toEqual([git, { ...keyed, off: ["p1"] }]);
    // removed here stays removed; removed there goes, unless it was edited here
    expect(rebase([fig], [git, fig], [gitOff, fig])).toEqual([fig]);
    expect(rebase([git, keyed], [git, fig], [fig])).toEqual([keyed]);
    expect(rebase([git, keyed], [git, fig], [git])).toEqual([git, keyed]);
    // renamed here and switched off there: still off under its new name
    expect(rebase([{ ...git, name: "gh" }, fig], [git, fig], [gitOff, fig])).toEqual([{ ...gitOff, name: "gh" }, fig]);
    // another server typed in a removed one's place is its own
    expect(rebase([{ name: "gh", command: "node" }, fig], [git, fig], [gitOff, fig])).toEqual([{ name: "gh", command: "node" }, fig]);
    // rows still being typed have no name yet
    expect(rebase([git, { name: "" }, { name: "" }], [git], [gitOff])).toEqual([gitOff, { name: "" }, { name: "" }]);
    // the first server of all, added on both sides
    expect(rebaseSettings<{ mcp_servers?: M[] }>({ mcp_servers: [git] }, {}, { mcp_servers: [docs] }).mcp_servers).toEqual([git, docs]);
  });

  it("with no edit on the page it is the latest settings", () => {
    const latest = { ...base, debug_log: true };
    expect(JSON.stringify(rebaseSettings({ ...base }, base, latest))).toBe(JSON.stringify(latest));
  });

  it("is what the page does when its settings change, and its dirty check follows", () => {
    // from the newest staged state, so an edit queued in the same frame survives
    expect(modalSrc).toContain("setS((prev) => rebaseSettings(prev, base, settings));");
    expect(modalSrc).toContain("JSON.stringify(s) !== baseJson");
  });
});
