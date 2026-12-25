import { afterEach, describe, expect, it } from "vitest";
import { setCurrentLanguage, tt } from "./i18n";
import { CONSENT_ERR, consentMessage, withGitConsent, type GitConsent } from "./lib/git-consent";
import appSource from "./App.tsx?raw";
import apiSource from "./api.ts?raw";
import runnerSource from "./lib/automation-runner.ts?raw";
import automationsSource from "./lib/use-automations.ts?raw";
import queueDriverSource from "./lib/issue-queue-driver.ts?raw";
import browserViewSource from "./components/BrowserView.tsx?raw";
import defaultCapability from "../src-tauri/capabilities/default.json?raw";

const consent: GitConsent = {
  action: "worktree",
  hooks: ["post-checkout"],
  config: ["filter.x.smudge=touch /tmp/x; cat"],
  destination: null,
  fingerprint: "a".repeat(64),
};

// what gitops.rs `worktree_refusal` returns: a sentence, then the marker + JSON
const refusal =
  "This repository has programs of its own that git runs when it makes a branch folder (post-checkout). " +
  `They run only after you allowed them.\n${CONSENT_ERR}${JSON.stringify(consent)}`;

describe("an own branch asks before the repository's programs run", () => {
  afterEach(() => setCurrentLanguage("system"));

  it("shows the hooks and config under the branch-folder wording, then retries with the fingerprint", async () => {
    setCurrentLanguage("en");
    const asked: string[] = [];
    const calls: (string | undefined)[] = [];
    const run = async (allow?: string) => {
      calls.push(allow);
      if (!allow) throw refusal;
      return { id: "s1" };
    };
    const yes = await withGitConsent(run, async (message) => {
      asked.push(message);
      return true;
    });
    expect(yes).toEqual({ id: "s1" });
    expect(calls).toEqual([undefined, consent.fingerprint]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Making a branch folder");
    expect(asked[0]).toContain("post-checkout");
    expect(asked[0]).toContain("filter.x.smudge");
    expect(asked[0]).not.toContain("Committing here");
    expect(asked[0]).toBe(consentMessage(consent));
  });

  it("a no runs nothing and says so with null", async () => {
    const calls: (string | undefined)[] = [];
    const out = await withGitConsent(
      async (allow?: string) => {
        calls.push(allow);
        throw refusal;
      },
      async () => false,
    );
    expect(out).toBeNull();
    expect(calls).toEqual([undefined]);
  });

  it("the wording is Turkish in the Turkish UI", () => {
    setCurrentLanguage("tr");
    expect(consentMessage(consent)).toContain("dal klasörü");
  });

  it("every click that makes a branch goes through withGitConsent with a fingerprint", () => {
    const calls = [
      ...appSource.matchAll(/api\.(createWorktreeSession|setSessionWorktree)\(/g),
    ];
    // new session / issue, compare (two sides in one loop), the branch chip
    expect(calls.map((m) => m[1]).sort()).toEqual(["createWorktreeSession", "createWorktreeSession", "setSessionWorktree"]);
    for (const m of calls) {
      const at = m.index ?? 0;
      const before = appSource.slice(Math.max(0, at - 220), at);
      expect(before, `${m[1]} at ${at}`).toMatch(/withGitConsent\(\s*\(fp\) => $/);
      // and the fingerprint is the argument that reaches the backend
      const call = appSource.slice(at, appSource.indexOf(")", appSource.indexOf("fp", at)) + 1);
      expect(call).toContain("fp)");
    }
    expect(appSource).toContain('import { withGitConsent } from "./lib/git-consent"');
    // a declined dialog ends the flow quietly (no error toast for a "no")
    expect(appSource).toMatch(/if \(!made\) return null;/);
    expect(appSource).toMatch(/if \(!s\) return; \/\/ the person declined/);
    expect(appSource).toMatch(/if \(declined\) \{/);
  });

  it("the api passes the fingerprint through as `allow`", () => {
    expect(apiSource).toMatch(/createWorktreeSession: \([\s\S]*?allow\?: string,[\s\S]*?allow: allow \?\? null/);
    expect(apiSource).toMatch(/setSessionWorktree: \(sessionId: string, on: boolean, name: string, allow\?: string\)/);
  });

  it("unattended callers have no way to allow: no dialog, no fingerprint", () => {
    for (const src of [runnerSource, automationsSource, queueDriverSource]) {
      expect(src).not.toContain("withGitConsent");
      expect(src).not.toContain("git-consent");
    }
    // the runner's own door to the backend takes three arguments only
    expect(runnerSource).toContain("createWorktreeSession(profileId: string, workdir: string, name: string): Promise<Session>");
    expect(automationsSource).toContain("createWorktreeSession: (p, w, n) => api.createWorktreeSession(p, w, n)");
  });
});

describe("a page's refused download is announced", () => {
  afterEach(() => setCurrentLanguage("system"));

  it("the event name is the backend's, matched to the pane, with the capability file untouched", () => {
    expect(apiSource).toContain('listen<BlockedDownload>("browser-download-blocked"');
    expect(browserViewSource).toContain("onBrowserDownloadBlocked(");
    expect(browserViewSource).toMatch(/if \(p\.label !== paneRef\.current\) return;/);
    // the app's own emit from Rust needs no permission: the listing stays what it was
    const permissions = (JSON.parse(defaultCapability) as { permissions: string[] }).permissions;
    expect(permissions.filter((p) => /webview|event/.test(p))).toEqual(["core:webview:allow-set-webview-zoom"]);
  });

  it("has a plain sentence in both languages", () => {
    setCurrentLanguage("en");
    expect(tt("browser.downloadBlocked", { host: "files.example.com", what: "report.pdf" })).toBe(
      "files.example.com tried to download report.pdf. Downloads are off in this pane. Open the page in your browser to save it.",
    );
    setCurrentLanguage("tr");
    const tr = tt("browser.downloadBlocked", { host: "a.test", what: tt("browser.downloadFile") });
    expect(tr).toContain("a.test");
    expect(tr).not.toContain("{");
  });
});
