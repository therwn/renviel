import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "./api";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import extrasSrc from "./components/ChatExtras.tsx?raw";
import catalogRs from "../src-tauri/src/catalog.rs?raw";
import engineRs from "../src-tauri/src/engine.rs?raw";

vi.mock("./api", () => ({ api: { listModels: vi.fn() } }));

const { effortLabel, effortNameKey, effortOptionsFor, isThinkingOff, middleEffortIndex, shownEffort } = await import("./lib/models");
const { providerSpec } = await import("./providers");
const { dict } = await import("./i18n");

// Thinking off (AGENTS.md → Model/effort picker): one more level below the weakest,
// named "Off", offered only where the CLI says the model can do without.

const m = (slug: string, efforts: string[]): ModelInfo => ({ slug, display_name: slug, description: "", efforts });

describe("thinking off in the effort picker", () => {
  it("reads both CLI spellings as Off, and nothing else", () => {
    for (const off of ["off", "none", "Off"]) expect(isThinkingOff(off), off).toBe(true);
    for (const on of ["minimal", "low", "max", "", null, undefined]) expect(isThinkingOff(on), String(on)).toBe(false);
    expect(effortNameKey("off")).toBe("chat.effort.name.off");
    expect(effortNameKey("none")).toBe("chat.effort.name.off");
    expect(effortNameKey("xhigh")).toBe("chat.effort.name.xhigh");
    expect(effortNameKey("deep")).toBeNull();
    for (const lang of ["en", "tr"] as const) {
      expect(dict[lang]["chat.effort.name.off"], lang).toBeTruthy();
      expect(dict[lang]["chat.turn.thinkingOff"], lang).toBeTruthy();
    }
    expect(dict.en["chat.effort.name.off"]).toBe("Off");
    expect(dict.tr["chat.effort.name.off"]).toBe("Kapalı");
    // one label for a level: the key's text, or the CLI's own spelling
    const T = (k: keyof typeof dict.en) => dict.tr[k];
    expect(effortLabel("none", T)).toBe("Kapalı");
    expect(effortLabel("xhigh", T)).toBe(dict.tr["chat.effort.name.xhigh"]);
    expect(effortLabel("deep", T)).toBe("deep");
    expect(effortLabel(null, T)).toBe("");
    // the picker and Settings (Models → Default effort, Claude's subagent
    // effort, History's model line) name levels through it; the old "None" is gone
    expect(pickerSrc).toContain("effortLabel(effLabel, t)");
    expect(settingsSrc).toContain("effortLabel(e, T)");
    expect(settingsSrc).toContain("effortLabel(s.effort, T)");
    expect(settingsSrc).not.toMatch(/<SelectItem key=\{e\} value=\{e\}>\s*\{e\}/);
    expect(pickerSrc).not.toContain("chat.effort.name.none");
    // the turn's footer says "thinking off" instead of "off effort"
    expect(extrasSrc).toContain('isThinkingOff(meta.effort)');
  });

  it("offers Off only where the model's own list holds it", () => {
    const claude = [
      { ...m("opus", ["low", "medium", "high", "xhigh", "max"]), cli_default: true },
      m("claude-sonnet-4-5", ["off", "low", "medium", "high"]),
    ];
    expect(effortOptionsFor("claude", claude, "opus")).not.toContain("off");
    expect(effortOptionsFor("claude", claude, "claude-sonnet-4-5")[0]).toBe("off");
    // no model picked: the CLI default's levels
    expect(effortOptionsFor("claude", claude, null)).not.toContain("off");
    // Claude's fallback flag set (nothing listed) never guesses an Off
    expect(providerSpec("claude").effortFallback).not.toContain("off");
    expect(effortOptionsFor("claude", [], null)).not.toContain("off");
    // a model the list doesn't hold (typed, saved): every listed level but
    // Claude's Off, which only a listing can vouch for (engine::effort_for_model)
    expect(effortOptionsFor("claude", claude, "typed-model")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // the CLIs' own off levels still join the set for an unlisted model
    expect(effortOptionsFor("pi", [m("pi-a", ["off", "low", "high"])], "typed-model")).toContain("off");
    expect(effortOptionsFor("codex", [m("gpt-b", ["none", "low", "high"])], "typed-model")).toContain("none");
    // codex: "none" only from a model that lists it
    expect(effortOptionsFor("codex", [m("gpt-a", ["low", "high"])], "gpt-a")).not.toContain("none");
    expect(effortOptionsFor("codex", [m("gpt-b", ["none", "low", "high"])], "gpt-b")).toEqual(["none", "low", "high"]);
  });

  it("keeps the unnamed default where it was: a leading Off doesn't move it", () => {
    const claude5 = ["low", "medium", "high", "xhigh", "max"];
    expect(shownEffort(claude5, null, null, null)).toBe("high");
    expect(shownEffort(["off", ...claude5], null, null, null)).toBe("high");
    // copilot / pi lists open with their off level: medium, as before
    expect(shownEffort(["none", "minimal", "low", "medium", "high", "xhigh", "max"], null, null, null)).toBe("medium");
    expect(shownEffort(["off", "minimal", "low", "medium", "high", "xhigh", "max"], null, null, null)).toBe("medium");
    expect(middleEffortIndex(["off", "low", "high"])).toBe(1);
    expect(middleEffortIndex(["off"])).toBe(0);
    // a chosen Off is shown as chosen
    expect(shownEffort(["off", ...claude5], "off", "high", null)).toBe("off");
  });

  it("is sent the way each CLI turns thinking off", () => {
    // Claude: the listing's own flag decides, the turn sends the budget variable
    expect(catalogRs).toContain('m.get("supportsThinkingOff").and_then(Value::as_bool) == Some(true)');
    expect(engineRs).toContain('pub const CLAUDE_THINKING_TOKENS: &str = "MAX_THINKING_TOKENS";');
    expect(engineRs).toContain("Some(crate::model::THINKING_OFF) => {");
    // and never guesses it for a model whose levels are unknown
    expect(engineRs).toContain("let guess_off = provider == Provider::Claude && levels.is_none();");
  });
});
