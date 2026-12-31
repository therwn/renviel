// The start view (owner, 2026-11-27): New session begins in the message box
// instead of a dialog. AGENTS.md → The start view.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import src from "./components/StartView.tsx?raw";
import { greetingKey } from "./components/StartView";
import chatSrc from "./components/Chat.tsx?raw";
import { sendFirst } from "./lib/new-session";
import { dict } from "./i18n";

describe("the start view", () => {
  it("greets by the hour, in both languages", () => {
    expect([3, 9, 14, 21].map(greetingKey)).toEqual(["start.hello.night", "start.hello.morning", "start.hello.day", "start.hello.evening"]);
    for (const k of Object.keys(dict.en).filter((k) => k.startsWith("start."))) expect(dict.tr[k as keyof typeof dict.tr], k).toBeTruthy();
  });

  it("is what App shows with no session and a signed-in account; Welcome only signs one in", () => {
    expect(appSrc).toMatch(/\) : !\(profilesLoaded && sessionsLoaded && settingsLoaded\) \? null : profiles\.some\(\(p\) => p\.account_hint\) \? \((\s*\/\/[^\n]*\n)+\s*<StartView/);
    expect(appSrc).toContain("onStart={(profileId, workdir, opts) => createSession(profileId, workdir, opts)}");
  });

  it("waits for the first reads: no Welcome flash before a signed-in launch, and the folder seeded from real data", () => {
    // a failed account read still ends the wait (Welcome, not an empty card)
    expect(appSrc).toMatch(/const now = await api\.listProfiles\(\);[\s\S]{0,400}setProfiles\(now\);\s*\} finally \{[^}]*setProfilesLoaded\(true\);/);
  });

  it("opens the picker's models on ⇧⌘M, as a chat does", () => {
    expect(src).toContain('if (!isMod(e) || !e.shiftKey || !isLetterKey(e, "m") || inTerminal(e) || pageOver() || dialogOpen()) return;');
    expect(src).toContain("openSignal={pickerSignal}");
    expect(chatSrc).toContain("openSignal={pickerSignal}");
  });

  it("takes another account's model without the switch question: no session is there to hand off", () => {
    expect(src).toMatch(/<AccountModelPicker\s+key=\{account\.provider\}\s+fresh\s/);
    const chat = chatSrc.slice(chatSrc.indexOf("<AccountModelPicker"));
    expect(chat.slice(0, chat.indexOf("<ContextRing"))).not.toMatch(/\sfresh\s/);
    // the question also said it for a typed id: now its row does
    expect(pickerSrc).toMatch(/r\.kind === "typed" && r\.account\.auth_kind === "apikey" && <div [^>]*text-warn/);
  });

  it("is where every New session door goes, with what the door fills in", () => {
    // no dialog in the sidebar any more
    expect(sidebarSrc).not.toContain("<Dialog open={showNew}");
    expect(sidebarSrc).toContain("const openNewSession = (prefill?: { workdir?: string; worktree?: boolean }) => p.onNewSession?.(prefill);");
    expect(sidebarSrc).toContain("openNewSession({ workdir: dir, worktree: true });");
    expect(appSrc).toContain("onNewSession={(prefill) => openStartRef.current(prefill)}");
    // ⌘⌥Enter in a chat: the start view on that session's folder and account
    expect(appSrc).toMatch(/onSendAndNew=\{\(\) =>\s*openStartRef\.current\(\{/);
    const open = appSrc.slice(appSrc.indexOf("openStartRef.current = (prefill) => {"), appSrc.indexOf("openStartRef.current = (prefill) => {") + 220);
    expect(open).toContain("closePages();");
    expect(open).toContain("showSession(null);");
    expect(open).toContain("nonce: ++startNonce.current");
  });

  it("starts on Enter, in the background on ⌘Enter / Ctrl+Enter, never on Shift+Enter or mid-IME", () => {
    expect(src).toMatch(/if \(!enterKey\(e\) \|\| e\.shiftKey\) return;\s*e\.preventDefault\(\);\s*void start\(isMod\(e\)\);/);
    // the background needs a first message
    expect(src).toMatch(/if \(background && !send\) \{\s*toast\.info\(t\("start\.backgroundNeedsText"\)\);/);
  });

  it("uses the composer's own account and model picker, and gives the session what it chose", () => {
    expect(src).toContain("<AccountModelPicker");
    expect(src).toMatch(/model,\s*effort,\s*fast: fast \|\| undefined,/);
    const create = appSrc.slice(appSrc.indexOf("const createSession = useCallback("), appSrc.indexOf("const sendTo = useCallback("));
    expect(create).toContain("if (opts?.model) s = await api.setSessionModel(s.id, opts.model)");
    expect(create).toContain("if (opts?.effort) s = await api.setSessionEffort(s.id, opts.effort)");
    expect(create).toContain("if (opts?.fast) s = await api.setSessionFast(s.id, true)");
    // before the first message goes
    expect(create.indexOf("setSessionFast")).toBeLessThan(create.indexOf("const first = opts?.send?.trim();"));
  });

  it("keeps the other ways in: no project, a terminal session, the folder's own account", () => {
    expect(src).toContain("const dir = noProject ? await api.scratchFolder() : workdir.trim();");
    expect(src).toContain("{onImportTerminal && (");
    expect(src).toContain('t("start.folder.remember")');
    // the folder's account row has its icon (the sidebar's "Default account" one) and ticks on the right
    expect(src).toMatch(/<UserRound \/>\s*<span className="flex-1">\{t\("start\.folder\.remember"\)\}<\/span>\s*\{remember && <Check className="size-3\.5" \/>\}/);
    expect(src).not.toContain('<Check className={cn(!remember && "opacity-0")} />');
    expect(src).toContain("welcomeAccount(folderDefault?.id, recentProfileId, signedIn)");
  });

  it("opens its menus from their trigger's left edge, the chosen item ticked on the right", () => {
    expect(src).not.toMatch(/align="(end|center)"/);
    // the permission levels are the chat's own menu
    expect(src).toContain("<PermMenu options={perms} value={permMode}");
  });

  // owner, 2026-12-22: the box moved as text and cards grew under it, and took no files
  it("keeps the box where it is, and takes files, / and @ like the chat's box", () => {
    // in the middle by its height with nothing in it (owner, 2026-12-24)
    expect(src).toContain('greets ? "mt-[max(0px,calc(50cqh-206px))]" : "mt-[max(0px,calc(50cqh-173px))]"');
    // the brief's line comes and goes inside the greeting's own room
    expect(src).toContain('greets ? "min-h-[138px]" : "min-h-[72px]"');
    expect(src).toContain("[container-type:size]");
    expect(src).not.toContain("my-auto");
    expect(src).toContain("<SuggestList");
    expect(src).toContain('t("chat.menu.attach")');
    for (const piece of ["slashFragment", "mentionFragment", "keepPasted", "ComposerAttachment"]) {
      expect(src).toContain(piece);
      expect(chatSrc).toContain(piece);
    }
  });

  it("sends the files with the first message, and leaves them in the draft when it is refused", async () => {
    const got: unknown[] = [];
    const keep = (...a: unknown[]) => void got.push(["kept", ...a]);
    expect(await sendFirst("s1", "look", async (...a) => (got.push(["sent", ...a]), true), keep, ["/a.png"])).toBe("sent");
    expect(await sendFirst("s2", "look", async () => false, keep, ["/a.png"])).toBe("draft");
    expect(got).toEqual([["sent", "s1", "look", ["/a.png"]], ["kept", "s2", "look", ["/a.png"]]]);
    expect(appSrc).toContain("opts?.attachments);");
  });
});
