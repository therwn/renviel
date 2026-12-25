import { describe, expect, it } from "vitest";
import { cn } from "./lib/utils";
import { Z_SIGN_IN, Z_TOUR } from "./lib/layers";
import { SIGN_IN_UNAVAILABLE, signedOutProfile, unfinishedProfiles } from "./providers";

describe("signedOutProfile", () => {
  const p = (id: string, provider: "codex" | "claude", account_hint: string | null, endpoint?: object) => ({ id, provider, account_hint, endpoint }) as const;
  const sessions = [{ profile_id: "old" }];
  it("is the signed-out account with chats, so a new sign-in doesn't leave them behind", () => {
    expect(signedOutProfile([p("fresh", "codex", null), p("old", "codex", null)], sessions, "codex")?.id).toBe("old");
    // another provider's, one without chats, or one beside a signed-in account: a new account is meant
    expect(signedOutProfile([p("old", "codex", null)], sessions, "claude")).toBeUndefined();
    expect(signedOutProfile([p("fresh", "codex", null)], sessions, "codex")).toBeUndefined();
    expect(signedOutProfile([p("old", "codex", null), p("b", "codex", "me@x.dev")], sessions, "codex")).toBeUndefined();
    // an endpoint isn't signed in to
    expect(signedOutProfile([p("old", "claude", null, {})], sessions, "claude")).toBeUndefined();
  });
});

describe("unfinishedProfiles", () => {
  const profiles = [
    { id: "signed", account_hint: "me@x.dev" },
    { id: "used", account_hint: null },
    { id: "fresh", account_hint: null },
  ];
  it("skips signed-in accounts and signed-out ones that have sessions", () => {
    expect(unfinishedProfiles(profiles, [{ profile_id: "used" }]).map((p) => p.id)).toEqual(["fresh"]);
    expect(unfinishedProfiles(profiles, []).map((p) => p.id)).toEqual(["used", "fresh"]);
  });
});

describe("sign-in dialog stacking", () => {
  it("lifts a Radix dialog (z-50) above the first-run tour", () => {
    const z = (cls: string) => Number(/z-\[(\d+)\]/.exec(cls)?.[1] ?? /z-(\d+)/.exec(cls)?.[1]);
    const content = cn("fixed z-50 grid", "sm:max-w-md", Z_SIGN_IN);
    expect(content).not.toContain("z-50");
    expect(z(content)).toBeGreaterThan(z(Z_TOUR));
  });
});

describe("SIGN_IN_UNAVAILABLE", () => {
  it("only blocks providers on the OS that can't sign them in", () => {
    // vitest runs without a Windows user agent
    expect(SIGN_IN_UNAVAILABLE).toEqual({});
  });
});
