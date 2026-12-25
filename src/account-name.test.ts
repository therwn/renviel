// One name per provider account everywhere (lib/account-name.ts): a given
// name as it is, an auto-named one by its sign-in, the sign-in under it.
import { describe, expect, it } from "vitest";
import {
  accountCaption,
  accountDetail,
  accountLine,
  accountName,
  accountSignIn,
  hasTwin,
  isAutoLabel,
  providerAccountName,
  signInText,
  stampedAccountName,
  uniqueAccountName,
} from "./lib/account-name";
import { islandAccountName } from "./lib/island";
import { autoProfileLabel } from "./providers";
import { t } from "./i18n";
import customize from "./components/CustomizePage.tsx?raw";
import plugins from "./components/PluginDirectory.tsx?raw";
import overview from "./components/OverviewPanel.tsx?raw";
import chat from "./components/Chat.tsx?raw";
import extras from "./components/ChatExtras.tsx?raw";
import sidebar from "./components/Sidebar.tsx?raw";
import settingsModal from "./components/SettingsModal.tsx?raw";

const work = { provider: "codex" as const, label: "Work", account_hint: "me@work.dev" };
const auto = { provider: "claude" as const, label: "Anthropic", account_hint: "me@home.dev" };
const auto2 = { provider: "claude" as const, label: "Anthropic 2", account_hint: "you@home.dev" };
const placeholder = { provider: "pi" as const, label: "AWS", account_hint: "logged in" };
const signedOut = { provider: "copilot" as const, label: "Copilot", account_hint: null };

describe("an account's name", () => {
  it("knows the labels Renviel gives by itself", () => {
    expect(isAutoLabel({ provider: "claude", label: autoProfileLabel("claude", []) })).toBe(true);
    expect(isAutoLabel({ provider: "claude", label: autoProfileLabel("claude", [{ provider: "claude" }]) })).toBe(true);
    // the name and the company Grok Build had until 2026-11-30
    for (const label of ["xAI", "xAI 2", "Grok", "SpaceXSI", "Grok Build"]) expect(isAutoLabel({ provider: "grok", label }), label).toBe(true);
    expect(isAutoLabel({ provider: "codex", label: "xAI" })).toBe(false);
    // an older build named accounts after the provider
    expect(isAutoLabel({ provider: "grok", label: "Grok" })).toBe(true);
    expect(isAutoLabel({ provider: "codex", label: "Codex 3" })).toBe(true);
    expect(isAutoLabel({ provider: "codex", label: "Work" })).toBe(false);
    expect(isAutoLabel({ provider: "codex", label: "OpenAI two" })).toBe(false);
    expect(isAutoLabel({ provider: "claude", label: "OpenAI 2" })).toBe(false);
  });

  it("is a given name as it is and an auto-named account's sign-in", () => {
    expect(accountName(work)).toBe("Work");
    expect(accountName(auto)).toBe("me@home.dev");
    expect(accountName(auto2)).toBe("you@home.dev");
    // no sign-in to name it by: the label
    expect(accountName(placeholder)).toBe("AWS");
    expect(accountName(signedOut)).toBe("Copilot");
  });

  it("names an OpenCode account by the services people know, and Google's in the UI's language", () => {
    const oc = (account_hint: string, auth_kind: string) => ({ provider: "opencode" as const, label: "OpenCode", account_hint, auth_kind });
    expect(accountName(oc("openai", "oauth"))).toBe("ChatGPT");
    expect(accountName(oc("openai", "apikey"))).toBe("OpenAI");
    expect(accountName(oc("openai, zai-coding-plan", "oauth"))).toBe("ChatGPT, Z.AI Coding Plan");
    // two that could be the sign-in: no guess
    expect(accountName(oc("openai, xai", "oauth"))).toBe("OpenAI, xAI");
    expect(accountName(oc("github-copilot, openai", "oauth"))).toBe("GitHub Copilot, OpenAI");
    expect(accountName(oc("openai, somebody", "oauth"))).toBe("OpenAI, somebody");
    const google = { provider: "antigravity" as const, label: "Google", account_hint: "Google account" };
    expect(accountName(google)).toBe("Google");
    expect(signInText(google, (k) => t("tr", k))).toBe("Google hesabı");
    expect(signInText(placeholder, (k) => t("tr", k))).toBe("Bağlı");
  });

  it("puts the sign-in under the name only when the name isn't it", () => {
    expect(accountDetail(work)).toBe("me@work.dev");
    expect(accountDetail(auto)).toBeNull();
    expect(accountDetail(placeholder)).toBeNull();
    expect(accountDetail(signedOut)).toBeNull();
    expect(accountSignIn(placeholder)).toBeNull();
    expect(accountSignIn({ account_hint: "  " })).toBeNull();
  });

  it("reads the same in one line, with the provider and as a caption", () => {
    expect(accountLine(work)).toBe("Work · me@work.dev");
    expect(accountLine(auto)).toBe("me@home.dev");
    expect(providerAccountName(work)).toBe("Codex · Work");
    expect(providerAccountName(auto)).toBe("Claude · me@home.dev");
    expect(providerAccountName({ provider: "claude", label: "Claude" })).toBe("Claude");
    expect(accountCaption(work)).toBe("Codex · me@work.dev");
    expect(accountCaption(auto)).toBe("Claude");
  });

  it("tells two accounts with one sign-in apart by their labels", () => {
    // a personal and a Team workspace on one email: two auto-named accounts
    const one = { id: "a", provider: "codex" as const, label: "OpenAI", account_hint: "me@x.dev" };
    const two = { id: "b", provider: "codex" as const, label: "OpenAI 2", account_hint: "me@x.dev" };
    const named = { id: "c", provider: "codex" as const, label: "Work", account_hint: "me@x.dev" };
    const other = { id: "d", provider: "claude" as const, label: "Anthropic", account_hint: "me@x.dev" };
    const all = [one, two, named, other];
    expect(hasTwin(one, all)).toBe(true);
    expect(hasTwin(two, all)).toBe(true);
    // a given name, or another provider's account, reads differently already
    expect(hasTwin(named, all)).toBe(false);
    expect(hasTwin(other, all)).toBe(false);
    // the same object (or id) in the list is not its own twin
    expect(hasTwin(one, [one, { ...one }, named])).toBe(false);
    // no list: nothing to tell apart
    expect(hasTwin(one)).toBe(false);
    expect(accountName(one)).toBe("me@x.dev");
    expect(accountDetail(one, all)).toBe("OpenAI");
    expect(accountDetail(two, all)).toBe("OpenAI 2");
    expect(accountLine(two, all)).toBe("me@x.dev · OpenAI 2");
    expect(uniqueAccountName(two, all)).toBe("me@x.dev · OpenAI 2");
    expect(accountCaption(two, all)).toBe("Codex · OpenAI 2");
    expect(providerAccountName(two, all)).toBe("Codex · me@x.dev · OpenAI 2");
    // a given name keeps its sign-in as the detail, twins or not
    expect(accountDetail(named, all)).toBe("me@x.dev");
    expect(uniqueAccountName(named, all)).toBe("Work");
    // alone in its list, a twin is just its sign-in
    expect(uniqueAccountName(two, [two, named])).toBe("me@x.dev");
    expect(accountDetail(two, [two, other])).toBeNull();
  });

  it("names a stored message by the account that still holds its label", () => {
    const all = [work, auto, auto2];
    expect(stampedAccountName({ provider: "claude", profile_label: "Anthropic" }, all)).toBe("me@home.dev");
    expect(stampedAccountName({ provider: "codex", profile_label: "Work" }, all)).toBe("Work");
    // a gone or renamed account, another provider's label: the stored one
    expect(stampedAccountName({ provider: "claude", profile_label: "Anthropic 7" }, all)).toBe("Anthropic 7");
    expect(stampedAccountName({ provider: "codex", profile_label: "Anthropic" }, all)).toBe("Anthropic");
    expect(stampedAccountName({ provider: undefined, profile_label: "Anthropic" }, all)).toBe("Anthropic");
    // two accounts holding the label: can't say which, the stored one
    expect(stampedAccountName({ provider: "codex", profile_label: "Work" }, [work, { ...work, id: "x" }])).toBe("Work");
    expect(stampedAccountName({ provider: "claude", profile_label: null }, all)).toBeNull();
  });

  it("is the island's name too", () => {
    for (const p of [work, auto, auto2, placeholder, signedOut]) expect(islandAccountName(p)).toBe(accountName(p));
  });

  it("is the one rule the places that show an account use", () => {
    const src: Record<string, string> = {
      "CustomizePage.tsx": customize,
      "PluginDirectory.tsx": plugins,
      "OverviewPanel.tsx": overview,
      "Chat.tsx": chat,
    };
    const read = (f: string) => src[f];
    // Customize "Yours", the session's Environment block, the chat header badge
    for (const f of ["CustomizePage.tsx", "PluginDirectory.tsx", "OverviewPanel.tsx", "Chat.tsx"]) {
      expect(read(f), f).toContain('from "@/lib/account-name"');
    }
    // no private copies of the rule
    for (const f of ["CustomizePage.tsx", "PluginDirectory.tsx"]) {
      expect(read(f), f).not.toMatch(/function accountName\(/);
    }
    expect(read("Chat.tsx")).not.toContain("{currentProfile?.label ?? provider}");
    // the reply headers, the live rows and second opinions name the account
    // the way the header does, not by the label stored with the message
    expect(read("Chat.tsx")).not.toContain("currentProfile?.label");
    expect(read("Chat.tsx")).toContain("stampedAccountName(it.m, profiles)");
    expect(extras).toContain("label={label ?? m.profile_label}");
    expect(extras).toContain("stampedAccountName({ provider: s.provider");
    // the sidebar's twin rule lives in the helper now
    expect(sidebar).toContain("accountDetail(pr, p.profiles)");
    expect(sidebar).not.toMatch(/const twin = /);
  });

  it("keeps the Settings page names on one line, selected or not", () => {
    // "Sağlayıcı hesapları" wrapped to two lines when selected (font-medium is
    // wider) and moved every item under it: the column is w-56 since Settings
    // became a page (2026-11-27), a label never wraps
    expect(settingsModal).toContain('className="flex w-56 shrink-0 flex-col border-r border-border bg-sidebar"');
    expect(settingsModal).toContain('<span className="min-w-0 truncate whitespace-nowrap">{t(s.language, c.label)}</span>');
  });
});
