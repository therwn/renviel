import { describe, expect, it } from "vitest";
import rust from "../src-tauri/src/endpoint.rs?raw";
import { ENDPOINT_PRESETS, ENDPOINT_PROVIDERS, interactiveOnly } from "./providers";
import { turnCostInfo } from "./lib/pricing";

/** `endpoint.rs PRESETS` as [id, plan] pairs, read from the Rust source. */
function rustPresets(): [string, boolean][] {
  const block = rust.split("pub const PRESETS")[1]?.split("];")[0] ?? "";
  return [...block.matchAll(/\("([a-z]+)",\s*(true|false)\)/g)].map((m) => [m[1], m[2] === "true"]);
}

describe("endpoint presets", () => {
  it("are the same list, with the same terms flag, in the form and in Rust", () => {
    expect(ENDPOINT_PRESETS.map((p) => [p.id, p.plan])).toEqual(rustPresets());
  });

  it("give https addresses only (plain http is for this computer, typed by hand)", () => {
    for (const p of ENDPOINT_PRESETS) {
      for (const u of [p.claudeUrl, p.codexUrl]) {
        if (u) expect(u, p.id).toMatch(/^https:\/\/[a-z0-9.-]+(\/[\w./-]*)?$/);
      }
    }
  });

  it("only Claude Code and Codex take an endpoint", () => {
    expect(ENDPOINT_PROVIDERS).toEqual(["claude", "codex"]);
  });
});

describe("an account on an endpoint", () => {
  it("is interactive-only when its key is a coding plan's", () => {
    const on = (plan: boolean) => ({ provider: "claude" as const, endpoint: { plan } });
    expect(interactiveOnly(on(true))).toBe(true);
    expect(interactiveOnly(on(false))).toBe(false);
    expect(interactiveOnly({ provider: "claude" })).toBe(false);
  });

  it("shows no price for a turn that ran through it", () => {
    const turn = { tokens_in: 10_000, tokens_out: 2_000, model: "claude-sonnet-5-5", cost_usd: 0.4 };
    expect(turnCostInfo(turn)).not.toBeNull();
    expect(turnCostInfo({ ...turn, endpoint: true })).toBeNull();
  });
});
