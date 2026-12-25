import { describe, expect, it } from "vitest";
import type { Profile, ProjectMeta, TerminalProject, TerminalSession } from "./api";
import { withFolderAccount, withProjectMeta } from "./lib/folder-account";
import { recentFolders } from "./lib/new-session";
import { PRESELECT_MAX, QUIET_PROJECTS, TERMINAL_ROWS, byFolder, chatAccount, chatRows, chatsOf, dayAgo, lastChat, listedDirs, preselected, quietProjects, stillTaken, terminalRows, withListed } from "./lib/projects";
import tourSrc from "./components/Onboarding.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import rowsSrc from "./components/TerminalRows.tsx?raw";
import appSrc from "./App.tsx?raw";
import hookSrc from "./lib/use-terminal-chats.ts?raw";

const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const DAY = 86_400_000;
const chat = (id: string, daysAgo: number, cwd = "/work/web"): TerminalSession => ({ provider: "claude", id, title: id, cwd, updated_at: (NOW - daysAgo * DAY) / 1000, size: 1 });
const found = (dir: string, ...days: number[]): TerminalProject => ({ dir, chats: days.map((d, i) => chat(`${dir}-${i}`, d, dir)) });

describe("the folders the person put in the session list", () => {
  it("are marked in settings.projects, and what else is there stays", () => {
    const was: Record<string, ProjectMeta> = { "/work/web": { name: "Shop", profile_id: "p1" }, "/work/api": { listed: 5 } };
    const on = withListed(was, [
      { dir: "/work/web/", at: 7 },
      { dir: "/work/new", at: 9 },
    ]);
    // a path written another way is the same folder
    expect(on).toEqual({ "/work/web": { name: "Shop", profile_id: "p1", listed: 7 }, "/work/api": { listed: 5 }, "/work/new": { listed: 9 } });
    expect(listedDirs(on).sort()).toEqual(["/work/api", "/work/new", "/work/web"]);
    // taken off: an entry that says nothing more goes
    expect(withListed(on, [{ dir: "/work/web", at: null }, { dir: "/work/new", at: null }])).toEqual({ "/work/web": { name: "Shop", profile_id: "p1" }, "/work/api": { listed: 5 } });
    expect(was["/work/web"].listed).toBeUndefined();
    expect(listedDirs(null)).toEqual([]);
  });

  it("stay in the list when their name, colour or account changes", () => {
    const p = { "/w": { listed: 5 } };
    expect(withProjectMeta(p, "/w", { name: "Web" })).toEqual({ "/w": { name: "Web", listed: 5 } });
    expect(withProjectMeta(p, "/w", {})).toEqual(p);
    expect(withFolderAccount(p, "/w", "p1")).toEqual({ "/w": { listed: 5, profile_id: "p1" } });
    expect(withFolderAccount(withFolderAccount(p, "/w", "p1"), "/w", null)).toEqual(p);
  });

  it("are among the recent folders with no session in them", () => {
    const s = { workdir: "/work/api", worktree: null, updated_at: 100, messages: [] } as never;
    expect(recentFolders([s], 5, undefined, { "/work/web": { listed: 200_000 }, "/work/old": { listed: 1 }, "/work/named": { name: "x" } })).toEqual(["/work/web", "/work/api", "/work/old"]);
    expect(recentFolders([s], 5, new Set(["/work/web"]), { "/work/web": { listed: 200_000 } })).toEqual(["/work/api"]);
  });
});

describe("the projects of the session list", () => {
  it("are one per folder, however its path is written, by the spelling the settings have", () => {
    const projects = { "C:\\Work\\Web": { listed: 5 } };
    const groups = byFolder([{ d: "c:\\work\\web" }, { d: "C:/Work/Web/" }, { d: "D:\\api" }, { d: "d:\\api" }], (x) => x.d, ["C:\\Work\\Web"], projects);
    expect(groups.map(([dir, list]) => [dir, list.length])).toEqual([["C:\\Work\\Web", 2], ["D:\\api", 2]]);
    // on macOS two spellings are two folders
    expect(byFolder(["/work/web", "/Work/web"], (x) => x, ["/work/new"], null).map(([d, l]) => [d, l.length])).toEqual([["/work/new", 0], ["/work/web", 1], ["/Work/web", 1]]);
  });

  it("with no session wait behind one line, but the few last worked in", () => {
    const many = Array.from({ length: 9 }, (_, i) => `/p${i}`);
    const projects = Object.fromEntries(many.map((d, i) => [d, { listed: i + 1 }]));
    const groups = many.map((d) => [d, d === "/p0" ? [1] : []] as const);
    // the one with a session always shows, however old
    expect([...quietProjects(groups, projects)].sort()).toEqual(["/p1", "/p2", "/p3"]);
    // one alone takes the same room as the line
    expect(quietProjects(groups.slice(0, QUIET_PROJECTS + 2), projects).size).toBe(0);
  });
});

describe("the tour's projects", () => {
  it("ticks the few last worked in of the folders with three chats or more", () => {
    const many = Array.from({ length: 8 }, (_, i) => found(`/p${i}`, 8 - i, 9, 10));
    expect(preselected(many)).toEqual(["/p7", "/p6", "/p5", "/p4", "/p3"]);
    expect(PRESELECT_MAX).toBe(5);
    expect(preselected([found("/a", 0, 1, 2), found("/b", 0, 1), found("/c", 5, 6, 7, 8)])).toEqual(["/a", "/c"]);
    expect(lastChat(found("/a", 2, 9))).toBe(NOW - 2 * DAY);
    expect(lastChat({ dir: "/x", chats: [] })).toBe(0);
  });

  it("says when each was last worked in, by the calendar", () => {
    expect(dayAgo(NOW - 3_600_000, NOW, "en")).toBe("today");
    expect(dayAgo(new Date(2026, 11, 21, 23, 50).getTime(), NOW, "tr")).toBe("dün");
    expect(dayAgo(NOW - 5 * DAY, NOW, "tr")).toBe("5 gün önce");
    expect(dayAgo(NOW + DAY, NOW, "en")).toBe("today");
  });

  it("keeps the keyboard to itself while it shows", () => {
    expect(tourSrc).toContain('x.toggleAttribute("inert", true)');
    expect(tourSrc).toContain('x.removeAttribute("inert")');
    expect(tourSrc).toContain('querySelector<HTMLElement>("[data-tour-next]")');
  });

  it("offers them on its folder step, else a default folder, and adds only what was agreed to", () => {
    expect(tourSrc).toMatch(/offering \? \(\s*<ProjectsStep/);
    expect(tourSrc).toContain("<FolderStep workdir={workdir} setWorkdir={setWorkdir} />");
    // the chats are looked for once the person started the tour, not before
    expect(tourSrc).toContain('if (step === "welcome" || asked.current) return;');
    expect(tourSrc).toContain('onClick={() => next([])}');
    expect(tourSrc).toContain('onClick={() => (step === "folder" ? next(picks) : go(1))}');
    expect(tourSrc).not.toMatch(/projects: .*picks/);
    // written with the rest of the tour's answers, in one save
    const done = appSrc.slice(appSrc.indexOf("onDone={({ workdir, projects, startWith, startIn"), appSrc.indexOf("the sign-in screen, only when asked for"));
    expect(done.match(/saveSettings\(/g)).toHaveLength(1);
    expect(done).toContain("projects: withListed(cur.projects, projects)");
  });
});

describe("a project's chats from the terminal", () => {
  it("are the newest three of the last week, the rest behind one line", () => {
    const rows = terminalRows([0, 1, 2, 3, 20].map((d) => chat(`c${d}`, d)), NOW);
    expect(rows.shown.map((c) => c.id)).toEqual(["c0", "c1", "c2"]);
    expect(rows.more.map((c) => c.id)).toEqual(["c3", "c20"]);
    expect(TERMINAL_ROWS).toBe(3);
  });

  it("the newest is always a row, and one alone never hides", () => {
    expect(terminalRows([20, 21, 22].map((d) => chat(`c${d}`, d)), NOW).shown.map((c) => c.id)).toEqual(["c20"]);
    expect(terminalRows([20, 21].map((d) => chat(`c${d}`, d)), NOW).more).toEqual([]);
    expect(terminalRows([0, 1, 2, 3].map((d) => chat(`c${d}`, d)), NOW).more).toEqual([]);
    expect(terminalRows([], NOW)).toEqual({ shown: [], more: [] });
  });

  it("belong to the folder however its path is written", () => {
    expect(chatsOf([found("C:\\Work\\Web", 1)], "c:/work/web")).toHaveLength(1);
    expect(chatsOf([found("/work/web", 1)], "/work/api")).toEqual([]);
  });

  it("one brought in is gone at once and can't be brought in again, nor does it come back while rows are held", () => {
    const [before, after] = [[found("/w", 0, 1)], [{ dir: "/w", chats: found("/w", 0, 1).chats.slice(1) }]];
    const ids = (taken: ReadonlySet<string>, live: TerminalProject[]) => chatRows(before, live, taken, "/w").map((c) => c.id);
    const taken = new Set(["claude:/w-0"]);
    expect(ids(new Set(), before)).toEqual(["/w-0", "/w-1"]);
    expect(ids(taken, before)).toEqual(["/w-1"]);
    // the next read no longer has it: off the list by itself, the mark goes
    expect(stillTaken(taken, after).size).toBe(0);
    expect(ids(stillTaken(taken, after), after)).toEqual(["/w-1"]);
    // a read that began before it was brought in still has it
    expect([...stillTaken(taken, before)]).toEqual(["claude:/w-0"]);
  });

  it("go on with the folder's own account before others of the same kind", () => {
    const prof = (id: string, provider: string, hint: string | null = "x") => ({ id, provider, account_hint: hint }) as Profile;
    const all = [prof("c1", "claude"), prof("c2", "claude"), prof("x1", "codex"), prof("p1", "pi")];
    const of = (provider: "claude" | "codex", projects: Record<string, ProjectMeta>, profiles = all) => chatAccount({ provider }, "/w", projects, profiles)?.id;
    expect(of("claude", {})).toBe("c1");
    expect(of("claude", { "/w": { profile_id: "c2" } })).toBe("c2");
    // another kind of account holds only a note of the chat: its own kind first
    expect(of("claude", { "/w": { profile_id: "x1" } })).toBe("c1");
    expect(of("claude", { "/w": { profile_id: "p1" } }, all.slice(2))).toBe("p1");
    // signed out: as if there were none
    expect(of("claude", { "/w": { profile_id: "c2" } }, [prof("c1", "claude"), prof("c2", "claude", null)])).toBe("c1");
  });

  it("are read only for listed folders, and stay put under the pointer", () => {
    expect(sidebarSrc).toContain("useTerminalChats(listedProjects.length > 0, String(p.sessions.length))");
    expect(sidebarSrc).toContain("if (!held) chatsShown.current = chats;");
    expect(sidebarSrc).toContain("[data-session-row], [data-terminal-chat], [data-fold]");
    expect(hookSrc).toContain("if (on) read();");
    expect(hookSrc.match(/api\s*\.\w+/g)).toHaveLength(1);
  });

  it("a click brings one in once", () => {
    expect(rowsSrc).toContain("if (busy) return;");
    const open = appSrc.slice(appSrc.indexOf("const openTerminalChat = async"), appSrc.indexOf('// "Start from an issue"'));
    expect(open.indexOf("await refreshSessions();")).toBeLessThan(open.indexOf("showSession(s);"));
  });
});
