import { afterEach, describe, expect, it } from "vitest";
import { setCurrentLanguage } from "./i18n";
import { CONSENT_ERR, consentMessage, oneLine, parseConsent, withGitConsent, type GitConsent } from "./lib/git-consent";

const consent: GitConsent = {
  action: "commit",
  hooks: ["pre-commit"],
  config: ["core.sshcommand=/tmp/x\n  • fake.key=harmless"],
  destination: null,
  fingerprint: "f".repeat(64),
};

describe("git consent", () => {
  afterEach(() => setCurrentLanguage("system"));

  it("reads the backend's refusal and nothing else", () => {
    expect(parseConsent(`${CONSENT_ERR}${JSON.stringify(consent)}`)).toEqual(consent);
    expect(parseConsent("git commit failed: nothing to commit")).toBeNull();
    expect(parseConsent(`${CONSENT_ERR}{broken`)).toBeNull();
  });

  it("a newline in a config value can't fake a line of the dialog", () => {
    setCurrentLanguage("en");
    const text = consentMessage(consent);
    expect(text).toContain("pre-commit");
    expect(text).toContain("core.sshcommand=/tmp/x⏎");
    // the planted "line" stays on the line of the key it belongs to
    expect(text.split("\n").filter((l) => l.includes("fake.key"))).toEqual([
      "  • core.sshcommand=/tmp/x⏎  • fake.key=harmless",
    ]);
    expect(oneLine("a".repeat(500)).length).toBe(160);
    const push = consentMessage({ ...consent, action: "push", hooks: [], config: [], destination: "git@evil:x/y" });
    expect(push).toContain("git@evil:x/y");
    expect(push).not.toContain("Hooks:");
  });

  it("retries with the shown fingerprint only on yes", async () => {
    const calls: (string | undefined)[] = [];
    const run = async (allow?: string) => {
      calls.push(allow);
      if (!allow) throw `${CONSENT_ERR}${JSON.stringify(consent)}`;
      return "done";
    };
    expect(await withGitConsent(run, async () => false)).toBeNull();
    expect(calls).toEqual([undefined]);
    calls.length = 0;
    expect(await withGitConsent(run, async () => true)).toBe("done");
    expect(calls).toEqual([undefined, consent.fingerprint]);
    // other errors pass through untouched
    await expect(withGitConsent(async () => Promise.reject("boom"), async () => true)).rejects.toBe("boom");
  });
});
