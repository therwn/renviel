import { describe, expect, it } from "vitest";
import { interactiveOnly, opencodePlanId, providerName, PROVIDERS, providerSpec, readOnlyPermOf } from "./providers";
import type { Provider } from "./api";
import { msgProvider } from "./lib/msg-provider";
import { app } from "./locales/app";
// the backend's provider facts, as text (Vite's ?raw)
import modelRs from "../src-tauri/src/model.rs?raw";
import acpRs from "../src-tauri/src/acp_agents.rs?raw";
// the marks, as text
import logoTsx from "./components/ProviderLogo.tsx?raw";
import sidebarTsx from "./components/Sidebar.tsx?raw";
import trayTsx from "./components/TrayUsage.tsx?raw";
import islandTsx from "./components/NotchIsland.tsx?raw";
import settingsTsx from "./components/SettingsModal.tsx?raw";

describe("a provider this build no longer has", () => {
  // model.rs REMOVED_PROVIDERS: old rows, dividers and sessions still carry these ids
  const removed = [...(/REMOVED_PROVIDERS: &\[&str\] = &\[([^\]]*)\]/.exec(modelRs)?.[1] ?? "").matchAll(/"([a-z]+)"/g)].map((m) => m[1]);

  it("is known to the backend by its id, Cursor's CLI among them", () => {
    for (const id of ["gemini", "qwen", "cursor"]) expect(removed, id).toContain(id);
    for (const id of removed) expect(PROVIDERS.map((p) => p.id), id).not.toContain(id);
  });

  it("still has a name, and nothing is offered for it", () => {
    expect(providerName("cursor" as Provider)).toBe("Cursor");
    expect(msgProvider({ provider: null, provider_id: "cursor" })).toBe("cursor");
    for (const id of removed as Provider[]) {
      expect(providerName(id), id).toMatch(/^[A-Z]/);
      expect(providerSpec(id), id).toMatchObject({ perm: [], effort: false, model: false });
      expect(readOnlyPermOf(id), id).toBeNull();
    }
    // Settings → Data names each one whose accounts left something behind
    const names = settingsTsx.slice(settingsTsx.indexOf("const REMOVED_NAMES")).split("};")[0];
    for (const id of removed) expect(names, id).toContain(`  ${id}: "`);
  });
});

describe("provider permission options", () => {
  it("never repeat an id (a duplicate made one option unreachable)", () => {
    for (const p of PROVIDERS) {
      const ids = p.perm.map((o) => o.id);
      expect(new Set(ids).size, p.id).toBe(ids.length);
    }
  });

  it("include each provider's default", () => {
    for (const p of PROVIDERS) {
      if (p.perm.length) expect(p.perm.map((o) => o.id), p.id).toContain(p.defaultPerm);
    }
  });

  it("match the ids engine::build_command maps to flags", () => {
    const ids = (id: string) => PROVIDERS.find((p) => p.id === id)!.perm.map((o) => o.id);
    // copilot: "paths" → --allow-all-paths, "yolo" → --yolo; pi: "read" → --tools read,grep,find,ls
    // "ask" and grok's "default" / "edits" go over ACP (acp_agents.rs Agent::of)
    expect(ids("copilot")).toEqual(["read", "ask", "default", "paths", "yolo"]);
    expect(ids("grok")).toEqual(["read", "default", "edits", "yolo"]);
    expect(ids("pi")).toEqual(["all", "read"]);
  });

  it("promise asking only where a card can come", () => {
    const { en, tr } = app;
    const opt = (p: string, id: string) => PROVIDERS.find((x) => x.id === p)!.perm.find((o) => o.id === id)!;
    const said = (p: string, id: string) => {
      const o = opt(p, id);
      return [o.label, o.desc, en[o.labelKey as keyof typeof en], en[o.descKey as keyof typeof en], tr[o.descKey as keyof typeof tr]].join(" | ");
    };
    // Claude's Auto never gets the approval tool (main.rs claude_asks)
    expect(said("claude", "auto")).not.toMatch(/ones (still )?ask|sorulur/i);
    expect(said("claude", "auto")).toMatch(/refused/);
    // these come to the chat as cards (acp_agents.rs); Copilot's own default doesn't ask
    for (const [p, id] of [["grok", "default"], ["copilot", "ask"], ["opencode", "default"]] as const) {
      expect(opt(p, id).labelKey, p).toBe("provider.perm.ask");
      expect(acpRs, p).toMatch(new RegExp(`Provider::\\w+, "${id}"`));
    }
    expect(said("copilot", "default")).not.toMatch(/\basks\b/);
    expect(PROVIDERS.find((x) => x.id === "grok")!.defaultPerm).toBe("default");
  });
});

describe("accounts for personal interactive use only", () => {
  it("knows OpenCode's coding-plan ids by the catalog's own naming", () => {
    // ids from OpenCode's catalog (models.dev); mirrors model.rs opencode_plan_id's table
    for (const id of ["zai-coding-plan", "zhipuai-coding-plan", "xiaomi-token-plan-cn", "xiaomi-token-plan-ams", "alibaba-coding-plan-cn",
                      "alibaba-token-plan", "kimi-code-plan-global", "stepfun-ai-step-plan", "minimax-cn-coding-plan"]) {
      expect(opencodePlanId(id), id).toBe(true);
    }
    // pay-per-token APIs (even of the same vendors), OpenCode's own plan and look-alikes are not
    for (const id of ["deepseek", "zai", "xiaomi", "opencode", "opencode-go", "tencent-tokenhub", "tokengo", "openrouter", "moonshotai", "plan", ""]) {
      expect(opencodePlanId(id), id).toBe(false);
    }
  });

  it("keeps an OpenCode account holding a plan key to a person's turns", () => {
    const acct = (provider: Parameters<typeof interactiveOnly>[0]["provider"], account_hint: string | null) => interactiveOnly({ provider, account_hint });
    expect(acct("pi", "ChatGPT")).toBe(false);
    expect(acct("opencode", "zai-coding-plan")).toBe(true);
    expect(acct("opencode", "openai, xiaomi-token-plan-cn")).toBe(true); // among several sign-ins
    expect(acct("opencode", "deepseek, zai")).toBe(false);
    expect(acct("opencode", "opencode-go")).toBe(false);
    expect(acct("opencode", null)).toBe(false);
    // Pi's own plans, by the names its accounts carry
    expect(["Z.ai", "Z.AI Coding CN", "ChatGPT, Kimi"].map((h) => acct("pi", h))).toEqual([true, true, true]);
    expect(acct("opencode", "Z.ai")).toBe(false);
    expect(acct("codex", "zai-coding-plan")).toBe(false); // only OpenCode names providers in its hint
  });
});

describe("the provider list the backend and the UI share", () => {
  // model.rs is the one list of provider ids and binaries; a provider added on one side only is a runtime surprise
  const backendIds = [...modelRs.matchAll(/Provider::\w+ => "([a-z]+)",/g)].map((m) => m[1]);
  const section = (fn: string) => modelRs.slice(modelRs.indexOf(`pub fn ${fn}`)).split("\n    }\n")[0];

  it("has a spec for every provider the backend knows, and none it doesn't", () => {
    const ids = PROVIDERS.map((p) => p.id);
    const asStr = section("as_str")
      .split("\n")
      .map((l) => l.match(/Provider::\w+ => "([a-z]+)",/)?.[1])
      .filter((x): x is string => !!x);
    expect(asStr.length).toBeGreaterThanOrEqual(7);
    expect([...ids].sort()).toEqual([...asStr].sort());
    expect(backendIds).toContain("pi");
    for (const gone of ["qwen", "kiro", "amp", "cursor"]) expect(backendIds, gone).not.toContain(gone);
  });

  it("names its binary like the backend does", () => {
    const bins = Object.fromEntries(
      section("binary_name")
        .split("\n")
        .map((l) => l.match(/Provider::(\w+) => "([\w-]+)",/))
        .filter((m): m is RegExpMatchArray => !!m)
        .map((m) => [m[1].toLowerCase(), m[2]])
    );
    for (const p of PROVIDERS) expect(bins[p.id], p.id).toBe(p.bin);
  });
});

describe("provider marks", () => {
  it("ProviderLogo draws a mark of its own for every provider, not the monogram stand-in", () => {
    // Kiro was a letter in a box until 2026-10-01 (the owner noticed)
    const body = logoTsx.slice(logoTsx.indexOf("export function ProviderLogo"));
    expect(body).toContain("switch (provider)");
    for (const p of PROVIDERS) expect(body, p.id).toContain(`case "${p.id}":`);
  });

  it("lives in a module of its own, so the tray and the island don't load the Sidebar (2026-12-09)", () => {
    // Sidebar re-exports it for its other importers
    expect(sidebarTsx).toContain('import { ProviderLogo } from "./ProviderLogo";');
    expect(sidebarTsx).toContain("export { ProviderLogo };");
    expect(sidebarTsx).not.toContain("function ProviderLogo(");
    // the logo module itself pulls in nothing heavy: react's types, the api's types, cn and the marks
    const from = [...logoTsx.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
    expect(from.sort()).toEqual(["../api", "./provider-marks", "@/lib/utils", "react"]);
    // the two long-lived small windows take it from there, and nothing from the Sidebar
    for (const [name, src] of [["TrayUsage", trayTsx], ["NotchIsland", islandTsx]] as const) {
      expect(src, name).toContain('import { ProviderLogo } from "./ProviderLogo";');
      expect(src, name).not.toMatch(/from "\.\/Sidebar"/);
    }
  });
});
