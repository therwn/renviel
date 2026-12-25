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
