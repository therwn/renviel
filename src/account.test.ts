import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import api from "../src-tauri/src/account_api.rs?raw";
import { LoginScreen } from "./components/LoginScreen";
import { setCurrentLanguage } from "./i18n";
import { codeText, signInEnded } from "./lib/backend-codes";

// The app is open source and the Renviel account is optional: nothing in the
// app is locked behind it, and the sign-in screen opens only when asked for.
describe("no guest mode", () => {
  const files = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.ts", "!./dev/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("no source file gates a feature on being signed in", () => {
    const hits = Object.entries(files)
      .filter(([, src]) => /\bguest(Blocked|Feature|_|\.)|isGuest|GUEST_|SignInPrompt|onAskSignIn|"login\.guest"/.test(src))
      .map(([f]) => f);
    expect(hits).toEqual([]);
  });

  it("the sign-in screen is shown only while asked for", () => {
    const app = files["./App.tsx"];
    expect(app).toContain("ACCOUNTS_ENABLED && loginOpen && !account && (");
    expect(app).not.toMatch(/\ballow\("(worktree|second|workflows|compare|accounts)"\)/);
  });
});

describe("what the sign-in service refuses reaches the person in words", () => {
  afterEach(() => setCurrentLanguage("en"));
  // the codes as the backend spells them, so a new one can't be forgotten here
  const codes = [...new Set(api.match(/"account:[a-z]+"/g)!.map((c) => c.slice(1, -1)))];

  it("every code has a text of its own in both languages", () => {
    expect(codes).toHaveLength(15);
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      const texts = codes.map((c) => codeText(c));
      expect(new Set(texts).size, lang).toBe(codes.length);
      for (const t of texts) expect(t).not.toMatch(/account:|account\.err|—/);
    }
  });

  it("says when to try again", () => {
    setCurrentLanguage("en");
    expect(codeText("account:wait")).toContain("a minute");
    expect(codeText("account:hour")).toContain("in an hour");
    expect(codeText("account:day")).toContain("tomorrow");
    // only the email codes run out: the other ways in still work
    expect(codeText("account:busy")).toMatch(/GitHub or Google.*without an account/);
    expect(codeText("account:update")).toContain("Update Renviel");
    expect(signInEnded("Error: account:ended")).toBe(true);
    expect(signInEnded("account:failed")).toBe(false);
  });

  it("the sign-in screen shows the browser's error the same way", () => {
    const html = renderToStaticMarkup(createElement(LoginScreen, { error: "account:closed", onAttempt: () => {}, onClose: () => {} }));
    expect(html).toContain("Sign-in is closed for now.");
    expect(html).not.toContain("account:closed");
  });

  it("an earlier try's error is gone when the screen opens and when a try starts", async () => {
    const app = (await import("./App.tsx?raw")).default as string;
    const login = (await import("./components/LoginScreen.tsx?raw")).default as string;
    expect(app.match(/setLoginOpen\(true\)/g)).toHaveLength(1);
    expect(app).toMatch(/const openLogin = \(\) => \{\s*setAuthError\(null\);/);
    for (const start of ["setBusy(provider);", 'setBusy("email");', 'setBusy("verify");'])
      expect(login.slice(0, login.indexOf(start)).trimEnd().endsWith("clearErrors();"), start).toBe(true);
  });
});

describe("the Renviel account page follows the account", () => {
  it("another account doesn't find this one's devices or half-confirmed delete", async () => {
    const page = (await import("./components/SettingsModal.tsx?raw")).default as string;
    const reset = page.slice(page.indexOf("const accountId = account?.id;"), page.indexOf("}, [accountId]);"));
    for (const s of ["setAccountSessions(null)", "setSessionsFailed(null)", "setConfirmDeleteAccount(false)", "setDeletingAccount(false)"]) expect(reset).toContain(s);
    expect(page).toContain("}, [visible, cat, accountId]);");
    // a list that didn't load is not an empty one
    expect(page).not.toContain("setAccountSessions([])");
    expect(page).toContain('T("settings.account.sessionsFailed")');
  });
});
