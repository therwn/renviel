import { describe, expect, it } from "vitest";
import type { Profile } from "./api";
import { commitMessage, draftAccount, draftAccounts } from "./lib/git-text";

const p = (id: string, provider: Profile["provider"], hint: string | null = "me@x.com"): Profile => ({
  id,
  provider,
  label: id,
  account_hint: hint,
  created_at: 0,
});

describe("accounts that can write a commit message", () => {
  const profiles = [p("c1", "codex"), p("co", "antigravity"), p("cl", "claude", null), p("g1", "pi")];
  it("needs a sign-in and a read-only mode", () => {
    expect(draftAccounts(profiles).map((x) => x.id)).toEqual(["c1", "g1"]);
  });
  it("prefers the pick, then the session's own account, else asks", () => {
    expect(draftAccount(profiles, "c1", "g1")?.id).toBe("g1");
    expect(draftAccount(profiles, "c1", null)?.id).toBe("c1");
    // the session's account has no read-only mode: nobody is picked for the person
    expect(draftAccount(profiles, "co", null)).toBeNull();
    // a pick that is gone (account removed) falls back
    expect(draftAccount(profiles, "c1", "zzz")?.id).toBe("c1");
  });
});

describe("a draft fills the commit box", () => {
  it("joins subject and body with a blank line", () => {
    expect(commitMessage({ title: " Fix x ", body: "Because y.\n" })).toBe("Fix x\n\nBecause y.");
    expect(commitMessage({ title: "Fix x", body: "  " })).toBe("Fix x");
  });
});
