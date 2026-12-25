// Small app items: the New session dialog, Customize → Yours, hit areas,
// cards of one turn.
import { describe, expect, it } from "vitest";
import startSrc from "./components/StartView.tsx?raw";
import type { Session } from "./api";
import { RECENT_FOLDERS, recentFolders, startMissing } from "./lib/new-session";
import { dirKey } from "./lib/folder-account";
import { splitEmptyAccounts } from "./lib/skills";
import { dict } from "./i18n";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import customizeSrc from "./components/CustomizePage.tsx?raw";
import dialogSrc from "./components/ui/dialog.tsx?raw";
import railSrc from "./components/MessageRail.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import ringSrc from "./components/ContextRing.tsx?raw";
import deploySrc from "./components/DeployCard.tsx?raw";
import cardSrc from "./components/AgentCard.tsx?raw";

type S = Pick<Session, "workdir" | "worktree" | "messages" | "updated_at">;
const s = (workdir: string, at: number, worktree?: Session["worktree"]): S => ({
  workdir,
  worktree: worktree ?? null,
  messages: [],
  updated_at: at,
});

describe("New session dialog", () => {
  it("offers the sessions' folders, newest first, each once, no scratch folders", () => {
    const list = [
      s("/work/a", 10),
      s("/work/b", 30),
      s("/work/a/", 40), // the same folder, newer
      s("/Users/me/.renviel/scratch/2026-11-13-abc123", 50),
      s("/Users/me/.renviel/worktrees/repo-1/renviel-x", 60, { repo: "/work/repo", branch: "renviel/x", base: "main", origin: "/work/repo/web" }),
      s("/Users/me/.renviel/worktrees/repo-1/renviel-y", 5, { repo: "/work/repo", branch: "renviel/y", base: "main" }),
      s("", 70),
    ];
    expect(recentFolders(list)).toEqual(["/work/repo/web", "/work/a/", "/work/b", "/work/repo"]);
  });

  it("keeps to five, and folds Windows spellings of one folder", () => {
    const list = Array.from({ length: 9 }, (_, i) => s(`/p/${i}`, i));
    expect(recentFolders(list)).toHaveLength(RECENT_FOLDERS);
    expect(recentFolders(list)[0]).toBe("/p/8");
    expect(recentFolders([s("C:\\Code\\App", 1), s("c:/code/app", 2)])).toEqual(["c:/code/app"]);
  });

  it("leaves out the folders that are gone, and fills their place", () => {
    const list = Array.from({ length: 7 }, (_, i) => s(`/p/${i}`, i));
    expect(recentFolders(list, 3, new Set([dirKey("/p/6"), dirKey("/p/4")]))).toEqual(["/p/5", "/p/3", "/p/2"]);
    // the view asks which are gone and drops one it chose by itself
    expect(startSrc).toContain(".missingFolders(");
    expect(startSrc).toContain("gone.has(dirKey(was))");
  });

  it("says what keeps Start off", () => {
    expect(startMissing("", "")).toBe("both");
    expect(startMissing("  ", "p1")).toBe("folder");
    expect(startMissing("/a", "")).toBe("account");
    expect(startMissing("/a", "p1")).toBeNull();
    for (const lang of ["en", "tr"] as const)
      for (const k of ["folder", "account", "both"] as const) expect(dict[lang][`sidebar.startNeeds.${k}`]).toBeTruthy();
  });

  it("spells out the other ways in, like Welcome, one under the other", () => {
    expect(dict.en["sidebar.newNoProject"]).toBe(dict.en["sidebar.startNoProject"]);
    expect(dict.tr["sidebar.newNoProject"]).toBe(dict.tr["sidebar.startNoProject"]);
    expect(dict.en["sidebar.newFromTerminal"]).toBe(dict.en["ws.import.title"]);
    expect(dict.tr["sidebar.newFromTerminal"]).toBe(dict.tr["ws.import.title"]);
    // since 2026-11-27 they are in the start view's menus: "No project" in the
    // folder menu, the terminal session in the + menu (StartView.tsx)
    expect(startSrc).toContain('t("start.folder.none")');
    expect(startSrc).toContain('t("start.importTerminal")');
  });
});

describe("Customize → Yours", () => {
  it("folds the accounts read and found empty into one line", () => {
    const a = { id: "a" }, b = { id: "b" }, c = { id: "c" };
    const { listed, empty } = splitEmptyAccounts([a, b, c], { a: [1], b: [] });
    expect(listed).toEqual([a, c]); // c is still being read: drawn with its list
    expect(empty).toEqual([b]);
    expect(customizeSrc).toMatch(/data-testid="skills-empty-accounts"/);
    expect(customizeSrc).not.toMatch(/custom\.skills\.accountEmpty/);
    for (const lang of ["en", "tr"] as const) {
      expect(dict[lang]["custom.skills.emptyOne"]).toContain("{name}");
      expect(dict[lang]["custom.skills.emptyMany"]).toMatch(/\{n\}.*\{names\}/);
    }
  });
});

describe("hit areas of at least 24px", () => {
  it("keeps the small controls' look and widens what they take", () => {
    // the dialog's 16px X: 4px past each edge
    expect(dialogSrc).toMatch(/data-slot="dialog-close"[\s\S]{0,400}after:absolute after:-inset-1 after:content-\[''\]/);
    // the message rows' 22px buttons: a pixel past each edge
    expect(chatSrc).toMatch(/const HIT_24 = "relative after:absolute after:-inset-px after:content-\[''\]"/);
    expect(chatSrc.match(/focus-visible:ring-ring", HIT_24\)/g)?.length).toBe(2);
    // the context ring (under the send button since 2026-11-15): a 24px circle
    expect(ringSrc).toMatch(/data-context-ring\n[\s\S]{0,200}"relative flex size-6 /);
  });

  it("gives every rail tick its own row's clicks, out to the pane's edge", () => {
    // an 8px row; one reaching into its neighbours took their clicks
    expect(railSrc).toMatch(/relative flex h-2 w-6 [^"]*after:inset-y-0 after:-left-2/);
    // the column keeps clear of the rail, and the composer lines up with it
    expect(chatSrc.match(/px-5 [^"]*@4xl\/chat:max-w-\[calc\(var\(--chat-max\)\+1\.5rem\)\] @4xl\/chat:px-8/g)?.length).toBe(2);
    expect(railSrc).toContain("railWindow(requests.length, activePos, fit)");
  });
});

describe("cards of one turn line up", () => {
  it("stacks a turn's deploy cards at the widest one's width", () => {
    expect(cardSrc).toMatch(/export const CARD_STACK =\s*"ml-10 grid w-fit /);
    expect(deploySrc).toMatch(/stacked \? CARD_IN_STACK : CARD_W/);
    expect(chatSrc).not.toMatch(/<DeployCard\b/);
    expect(chatSrc.match(/<DeployCards\b/g)?.length).toBe(2);
  });
});
