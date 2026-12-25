import { describe, expect, it, vi } from "vitest";
import { tileState } from "./components/ServiceTile";
import { dotPaths } from "./components/DotCode";
import { before, findRows, firstStep, forgetMade, GROK2_PAGE, HOSTS, keyPage, leftBehind, PAGE_OF, rememberMade, serviceRows, showsCode, terminalMayEnd, terminalOpened, TILES, tileName, waits, type Step } from "./lib/sign-in";
import { PROVIDERS } from "./providers";
import { dict } from "./i18n";
import type { SignInService } from "./api";
import dialogSrc from "./components/SignInDialog.tsx?raw";
import appSrc from "./App.tsx?raw";
import tourSrc from "./components/Onboarding.tsx?raw";
import welcomeSrc from "./components/Welcome.tsx?raw";

const svc = (id: string, name: string, web: boolean, key: boolean, plan = false): SignInService => ({ id, name, web, key, plan, switch: !plan });

describe("the way through the sign-in window", () => {
  it("has a tile, a name and a page for every provider", () => {
    expect(TILES.map((t) => t.provider).sort()).toEqual(PROVIDERS.map((p) => p.id).sort());
    for (const p of PROVIDERS) expect(PAGE_OF[p.id]).toBeTruthy();
    expect(tileName("codex")).toBe("ChatGPT");
    // Grok Build's 2.x signs in on Cursor's page: the window names the page the person sees
    expect(GROK2_PAGE).toBe("Cursor");
    expect(dialogSrc).toContain('step.provider === "grok" && grok2 ? GROK2_PAGE : PAGE_OF[step.provider]');
  });

  it("goes back one step, and never out of the account it was opened for", () => {
    const openai = svc("openai", "OpenAI", true, true);
    expect(before({ p: "pick" }, false)).toBeNull();
    expect(before({ p: "pre", provider: "claude" }, false)).toEqual({ p: "pick" });
    expect(before({ p: "pre", provider: "claude" }, true)).toBeNull();
    expect(before({ p: "list", provider: "pi" }, true)).toBeNull();
    expect(before({ p: "web", provider: "claude" }, false)).toEqual({ p: "pre", provider: "claude" });
    expect(before({ p: "web", provider: "opencode", service: openai }, false)).toEqual({ p: "ask", provider: "opencode", service: openai });
    expect(before({ p: "key", provider: "opencode", service: openai }, true)).toEqual({ p: "list", provider: "opencode" });
    expect(before({ p: "terminal", provider: "opencode" }, false)).toEqual({ p: "list", provider: "opencode" });
    expect(before({ p: "done", provider: "claude" }, false)).toBeNull();
  });

  it("opens at the choice, or at the service picked before it", () => {
    expect(firstStep()).toEqual({ p: "pick" });
    expect(firstStep("claude")).toEqual({ p: "pre", provider: "claude" });
    expect(firstStep("pi")).toEqual({ p: "list", provider: "pi" });
  });

  it("isn't closed by a click beside it while something is awaited", () => {
    const at = (p: Step["p"]) => waits({ p, provider: "codex" } as Step);
    expect((["web", "terminal", "install"] as const).every(at)).toBe(true);
    expect((["pick", "pre", "list", "fail", "done"] as const).some(at)).toBe(false);
  });
});

describe("the services of OpenCode and Pi", () => {
  const list = [
    svc("302ai", "302.AI", false, true),
    svc("deepseek", "DeepSeek", false, true),
    svc("xai", "xAI", true, true),
    svc("openai", "OpenAI", true, true),
    svc("opencode", "OpenCode", false, true),
    svc("zai-coding-plan", "Z.AI Coding Plan", false, true, true),
    svc("digitalocean", "DigitalOcean", true, false),
  ];
  const rows = serviceRows(list);

  it("names them as people know them, the usual ones first", () => {
    expect(rows.web.map((r) => r.name)).toEqual(["ChatGPT", "Grok", "DigitalOcean"]);
    expect(rows.key.map((r) => r.name)).toEqual(["OpenCode Zen", "DeepSeek", "Z.AI Coding Plan", "OpenAI", "302.AI", "xAI"]);
    expect(rows.key.find((r) => r.service.plan)?.desc).toBe("signIn.svc.plan");
  });

  it("says which the account has already, by the way it is connected", () => {
    const has = serviceRows([{ ...svc("openai", "OpenAI", true, true), has: "web" }]);
    expect(has.web[0].desc).toBe("signIn.connected");
    expect(has.key[0].desc).toBeUndefined();
  });

  it("finds one by either name, whatever the letters' case or dots", () => {
    expect(findRows(rows.web, "openai").map((r) => r.name)).toEqual(["ChatGPT"]);
    expect(findRows(rows.key, "z ai").map((r) => r.name)).toEqual(["Z.AI Coding Plan"]);
    expect(findRows(rows.web, "DİGİTAL").map((r) => r.name)).toEqual(["DigitalOcean"]);
    expect(findRows(rows.key, "  ")).toHaveLength(rows.key.length);
    expect(findRows(rows.key, "nothing")).toEqual([]);
  });

  it("opens only https key pages", () => {
    for (const r of rows.key) {
      const url = keyPage(r.service.id);
      if (url) expect(url).toMatch(/^https:\/\//);
    }
    expect(keyPage("nobody")).toBeUndefined();
  });

  it("says beforehand that a code comes", () => {
    expect(showsCode("opencode", "github-copilot")).toBe(true);
    expect(showsCode("opencode", "openai")).toBe(false);
    expect(HOSTS).toEqual(["opencode", "pi"]);
  });
});

describe("what outlives the window", () => {
  it("looks for a terminal's sign-in a quarter of an hour", () => {
    expect(terminalMayEnd(0)).toBe(false);
    terminalOpened(1000);
    expect(terminalMayEnd(1000 + 14 * 60_000)).toBe(true);
    expect(terminalMayEnd(1000 + 16 * 60_000)).toBe(false);
  });

  it("clears away only the empty account a quit left behind", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    const empty = { id: "a", account_hint: null };
    expect(leftBehind([empty], [])).toBeNull(); // not one made by a sign-in
    rememberMade("a");
    expect(leftBehind([empty], [])).toBe("a");
    expect(leftBehind([{ ...empty, account_hint: "me@x.dev" }], [])).toBeNull();
    expect(leftBehind([{ ...empty, endpoint: {} }], [])).toBeNull();
    expect(leftBehind([empty], [{ profile_id: "a" }])).toBeNull();
    forgetMade("b"); // (another account's end)
    expect(leftBehind([{ id: "a" }], [])).toBe("a");
    forgetMade("a");
    expect(leftBehind([empty], [])).toBeNull();
    vi.unstubAllGlobals();
  });

  it("says Connected only of an account of the service itself", () => {
    const acc = (id: string, hint: string | null, endpoint?: unknown) => ({ id, provider: "claude", label: "Anthropic", account_hint: hint, endpoint }) as never;
    expect(tileState("claude", [acc("a", "gateway.dev", {})], [])).toBeUndefined();
    expect(tileState("claude", [acc("a", "me@x.dev")], [])).toBe("in");
    const out = [acc("a", null), acc("b", null)];
    expect(tileState("claude", out, [{ profile_id: "a" }])).toBe("out");
    // two with chats: the person says which, in Settings
    expect(tileState("claude", out, [{ profile_id: "a" }, { profile_id: "b" }])).toBeUndefined();
  });
});

describe("the code in dots", () => {
  const dots = (d: string) => (d.match(/M/gi) ?? []).length;
  it("draws every letter, digit and the dash, no two alike", () => {
    const drawn = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-"].map((c) => JSON.stringify(dotPaths(c)));
    expect(new Set(drawn).size).toBe(37);
    for (const d of drawn) expect(dots(d)).toBeGreaterThan(0);
  });
});

describe("the window", () => {
  it("never takes a code from the person", () => {
    expect(dialogSrc).not.toMatch(/setCode|codeInput|pasteCode/);
    // the one field that takes a secret is a service's own API key
    expect(dialogSrc.match(/type="password"/g)).toHaveLength(1);
  });

  it("is the app's only way to sign in", () => {
    expect(appSrc).toContain("<SignInDialog");
    expect(appSrc).not.toContain("api.loginProfile(");
  });

  it("is what the first screens open: no account is made before it", () => {
    expect(appSrc).toContain("onSignIn={(provider) => setSignIn({ provider })}");
    expect(tourSrc).toContain("onSignIn(x.provider);");
    expect(welcomeSrc).toContain("onAddAccount())}");
    for (const src of [tourSrc, welcomeSrc]) expect(src).not.toMatch(/onAddProfile|loginProfile|onLogin/);
    expect(dict.en["onboard.a.lead"]).not.toMatch(/terminal|CLI/);
    expect(dict.tr["onboard.a.lead"]).not.toMatch(/terminal|CLI/i);
  });

  it("speaks both languages with the same keys", () => {
    const keys = (d: Record<string, string>) => Object.keys(d).filter((k) => k.startsWith("signIn.")).sort();
    expect(keys(dict.tr)).toEqual(keys(dict.en));
    expect(keys(dict.en).length).toBeGreaterThan(40);
  });
});
