import { describe, expect, it } from "vitest";
import app from "./App.tsx?raw";
import startView from "./components/StartView.tsx?raw";
import { newSessionRequest, sessionLink, type DeepLink } from "./lib/deep-link";

const link = (o: Partial<Extract<DeepLink, { kind: "new" }>> = {}): Extract<DeepLink, { kind: "new" }> => ({
  kind: "new",
  prompt: null,
  folder: null,
  provider: null,
  stripped: false,
  cut: false,
  spaced: false,
  bad_folder: false,
  bad_provider: false,
  ...o,
});

describe("renviel://new", () => {
  const profiles = [
    { id: "c-pending", provider: "claude" as const, account_hint: null },
    { id: "x1", provider: "codex" as const, account_hint: "me@x" },
    { id: "c1", provider: "claude" as const, account_hint: "me@y" },
  ];

  it("picks the first signed-in account of the link's provider, never an unfinished one", () => {
    const r = newSessionRequest(link({ provider: "claude", folder: "/w", prompt: "hi" }), profiles, 7);
    expect(r).toEqual({ folder: "/w", profileId: "c1", prompt: "hi", notes: [], nonce: 7 });
    expect(newSessionRequest(link({ provider: "pi" }), profiles, 1).profileId).toBeNull();
    expect(newSessionRequest(link(), profiles, 1).profileId).toBeNull();
  });

  it("says what the link asked for that was changed or left out", () => {
    const r = newSessionRequest(link({ stripped: true, cut: true, bad_folder: true, bad_provider: true }), profiles, 1);
    expect(r.notes).toEqual(["dl.stripped", "dl.cut", "dl.badFolder", "dl.badProvider"]);
  });

  it("says when empty lines were closed up and when the message is longer than the box", () => {
    expect(newSessionRequest(link({ spaced: true, prompt: "a\n\nb" }), profiles, 1).notes).toEqual(["dl.spaced"]);
    // ten short lines, or one long one, don't fit the box: the rest is below it
    const tall = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n");
    expect(newSessionRequest(link({ prompt: tall }), profiles, 1).notes).toEqual(["dl.long"]);
    expect(newSessionRequest(link({ prompt: "x".repeat(600) }), profiles, 1).notes).toEqual(["dl.long"]);
    // a few lines fit
    expect(newSessionRequest(link({ prompt: "Fix the tests\nplease" }), profiles, 1).notes).toEqual([]);
    expect(newSessionRequest(link({ prompt: null }), profiles, 1).notes).toEqual([]);
  });

  it("a session's link is its id", () => {
    expect(sessionLink("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe("renviel://session/0f8fad5b-d9cb-469f-a165-70867728950e");
  });
});

describe("a link never sends", () => {
  it("only fills the start view, whose box holds the prompt for the person to send", () => {
    const block = app.slice(app.indexOf("const actOnLink"), app.indexOf("nextAttentionRef.current = () =>"));
    expect(block.length).toBeGreaterThan(100);
    expect(block).toContain("takeDeepLinkRef.current = () =>");
    expect(block).not.toMatch(/sendTo|sendMessage|createSession|createWorktreeSession/);
    expect(block).toContain("openStartRef.current({ workdir: r.folder, profileId: r.profileId, prompt: r.prompt, notes: r.notes, fromLink: true });");
    // the prompt goes into the box; only the person's Enter or Start sends it
    const fill = startView.slice(startView.indexOf("// a door with something to fill in"), startView.indexOf("const folderDefault"));
    expect(fill).toContain('putText(prefill.prompt ?? "");');
    const put = startView.slice(startView.indexOf("const putText = useCallback("), startView.indexOf("[abortDictation]"));
    expect(put).toContain("setText(next);");
    expect(put).not.toMatch(/onStart|start\(/);
    expect(fill).not.toMatch(/onStart|start\(/);
    // and the branch toggle starts unticked whatever the link said
    expect(fill).toContain("setWorktree(!!prefill.worktree);");
  });

  it("waits while the sign-in layer, a confirm question or the tour is up", () => {
    const held = app.slice(app.indexOf("const confirmsUp"), app.indexOf("const actOnLink"));
    expect(held).toContain("useSyncExternalStore(onConfirmsChange, openConfirms)");
    expect(held).toMatch(/const linkHeld = \(ACCOUNTS_ENABLED && loginOpen && !account\) \|\| confirmsUp \|\| tourShown \|\| highLayer;/);
    // every dialog above the stock layer holds it too (the sign-in forms at Z_SIGN_IN)
    expect(held).toContain("const highLayer = useHighLayerOpen();");
    // the tour's own condition, as App draws it
    expect(app).toContain("{settings && (tourOpen || (!settings.onboarded && sessionsLoaded && sessions.length === 0)) && (");
    expect(held).toContain("(tourOpen || (!settings.onboarded && sessionsLoaded && sessions.length === 0))");
    const take = app.slice(app.indexOf("takeDeepLinkRef.current = () =>"), app.indexOf("nextAttentionRef.current = () =>"));
    // not even asked for while held (the backend keeps it); one taken as a layer opened is kept
    expect(take).toMatch(/if \(!sessionsLoaded \|\| !profilesLoaded \|\| linkHeld\) return;/);
    expect(take).toMatch(/if \(linkHeldRef\.current\) return void \(heldLinkRef\.current = link\);/);
    // and taken again once the layer closes
    expect(take).toContain("}, [sessionsLoaded, profilesLoaded, linkHeld]);");
  });

  it("says it came from a link, with what was changed or left out, until a start", () => {
    expect(startView).toContain('data-testid="start-link"');
    expect(startView).toContain('t("start.link")');
    const start = startView.slice(startView.indexOf("const start = async"), startView.indexOf("const folderLabel"));
    expect(start).toMatch(/setNotes\(\[\]\);\s*setFromLink\(false\);/);
  });
});
