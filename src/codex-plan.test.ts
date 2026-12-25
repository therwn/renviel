// A ChatGPT plan the Codex CLI isn't offered on is warned about, never
// refused (owner, 2026-11-04): Free and Go are such plans.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import { codexPlanWithoutCli } from "./lib/codex-plan";

describe("codex plans without the CLI", () => {
  it("names Free and Go, and nothing else", () => {
    expect(codexPlanWithoutCli({ provider: "codex", plan_type: "free" })).toBe("Free");
    expect(codexPlanWithoutCli({ provider: "codex", plan_type: "GO" })).toBe("Go");
    for (const plan of ["plus", "pro", "business", "enterprise", "edu", "unknown", null, undefined]) {
      expect(codexPlanWithoutCli({ provider: "codex", plan_type: plan })).toBeNull();
    }
    expect(codexPlanWithoutCli({ provider: "claude", plan_type: "free" })).toBeNull();
    // an endpoint account doesn't run on the ChatGPT plan
    expect(codexPlanWithoutCli({ provider: "codex", plan_type: "go", endpoint: { base_url: "https://x.dev" } as never })).toBeNull();
    expect(codexPlanWithoutCli(null)).toBeNull();
  });

  it("only warns: the composer line and a once-per-account toast, no refusal", () => {
    expect(chatSrc).toMatch(/codexPlanWithoutCli\(currentProfile\)/);
    expect(chatSrc).toMatch(/t\("chat\.codexPlan"/);
    expect(appSrc).toMatch(/toast\.warning\(tt\("chat\.codexPlan\.toast"/);
    expect(appSrc).toMatch(/renviel-codex-plan-warned/);
    // the send path doesn't read it
    expect(appSrc.match(/codexPlanWithoutCli/g)?.length).toBe(3);
  });
});
