import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendDraft, DRAFT_SCOPES, loadDraft, pruneDrafts, removeDraft, saveDraft, setDraftScope } from "./lib/drafts";
import { SESSION_WINDOW_DRAFT_SCOPE } from "./lib/session-window";

// A session window keeps its drafts under a scope of its own; deleting a
// session (from either window) and the launch's prune must reach both.
describe("drafts of every window", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setDraftScope("");
  });

  it("knows the session window's scope", () => {
    expect(DRAFT_SCOPES).toContain(SESSION_WINDOW_DRAFT_SCOPE);
    expect(DRAFT_SCOPES).toContain("");
  });

  it("removes a deleted session's draft from the main window and a session window", () => {
    saveDraft("gone", "main text", []);
    saveDraft("kept", "other", []);
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    saveDraft("gone", "window text", ["/tmp/key.png"]);
    setDraftScope("");
    removeDraft("gone");
    expect([...store.keys()]).toEqual(["renviel-draft:kept"]);
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("gone").text).toBe("");
  });

  it("prunes the drafts of sessions that are gone in every scope, and only those", () => {
    saveDraft("a", "1", []);
    saveDraft("b", "2", []);
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    saveDraft("a", "3", []);
    saveDraft("c", "4", []);
    setDraftScope("");
    store.set("renviel-theme", "dark");
    pruneDrafts(["a"]);
    expect([...store.keys()].sort()).toEqual(["renviel-draft-w:a", "renviel-draft:a", "renviel-theme"]);
  });

  const q = { id: "q", text: "a part", note: "why", idx: 2, ts: 7, find: "apart", len: 5 };
  it("quotes are kept and read back, and stay when text is added to the draft", () => {
    saveDraft("quoted", "", [], [q]);
    expect(loadDraft("quoted")).toEqual({ text: "", attachments: [], quotes: [q] });
    appendDraft("quoted", "more");
    expect(loadDraft("quoted")).toEqual({ text: "more", attachments: [], quotes: [q] });
    saveDraft("quoted", "", []);
    expect(loadDraft("quoted")).toEqual({ text: "", attachments: [] });
  });
});
