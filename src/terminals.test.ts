import { describe, expect, it } from "vitest";
import { termErrorText } from "./api";
import type { Profile, ToolPaths } from "./api";
import { setCurrentLanguage } from "./i18n";
import { accountTermLabel, terminalAccount, terminalAccounts } from "./lib/terminals";

// An account's own CLI in the terminal: which accounts the "+" menu offers,
// how their tabs read, and how a refused start is worded.

const profile = (id: string, provider: Profile["provider"], hint: string | null, label = "Work"): Profile => ({
  id,
  provider,
  label,
  account_hint: hint,
  created_at: 0,
});

describe("the accounts the terminal's + menu offers", () => {
  const tools: ToolPaths = { codex: "/usr/local/bin/codex", claude: "/usr/local/bin/claude", pi: null };

  it("are the signed-in ones whose CLI is installed", () => {
    const list = terminalAccounts(
      [
        profile("a", "codex", "me@work.dev"),
        profile("b", "claude", "me@home.dev", "Personal"),
        // no sign-in yet (the account is still being added)
        profile("c", "codex", null, "Side"),
        // the CLI isn't installed
        profile("d", "pi", "ChatGPT"),
        // not a provider the tools list knows about
        profile("e", "grok", "x@x.dev"),
      ],
      tools
    );
    expect(list.map((p) => p.id)).toEqual(["a", "b"]);
    expect(terminalAccounts([], tools)).toEqual([]);
  });

  it("read as Provider · account label", () => {
    expect(accountTermLabel({ provider: "codex", label: "Work" })).toBe("Codex · Work");
    expect(accountTermLabel({ provider: "claude", label: "Personal" })).toBe("Claude · Personal");
    // a terminal that was never opened for an account is a plain shell
    expect(terminalAccount("s1#1")).toBeNull();
  });
});

describe("a terminal that can't start", () => {
  it("says what the sign-in says for a missing CLI and an unsupported sign-in, and the backend's words otherwise", () => {
    setCurrentLanguage("en");
    expect(termErrorText("cli-missing:codex")).toMatch(/Codex/);
    expect(termErrorText("cli-missing:codex")).toMatch(/install/i);
    const billing = "Work is signed in with an API key — messages would bill per token. Enable 'Allow API-key billing' in Settings or sign in with your subscription.";
    expect(termErrorText(billing)).toBe(billing);
    expect(termErrorText(new Error("boom"))).toBe("Error: boom");
  });
});
