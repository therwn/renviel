// A refused send keeps what the person wrote, and the sidebar's Delete asks first.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addToDraft, loadDraft, onDraftAppend, saveDraft, setDraftScope } from "./lib/drafts";
import { composerRestore, restoreRefused } from "./lib/send-restore";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import hostSrc from "./lib/session-window-host.ts?raw";
import windowSrc from "./components/SessionWindow.tsx?raw";
import splitSrc from "./components/SplitPane.tsx?raw";
import { dict as strings } from "./i18n";

/** the body of `const name = useCallback(` up to its dependency list */
function callback(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = useCallback(`);
  expect(start, name).toBeGreaterThan(-1);
  const end = src.indexOf("\n  );", start);
  return src.slice(start, end);
}

describe("a refused resend goes back into the message box", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    setDraftScope("");
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    });
    // the open composer listens on window (lib/drafts onDraftAppend)
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("puts a cut request back only when the send cut the transcript and didn't go out", () => {
    expect(restoreRefused("s1", { sent: false, text: "plain", attachments: [] })).toBe(false);
    expect(restoreRefused("s1", { sent: true, truncateIdx: 2, text: "went", attachments: [] })).toBe(false);
    expect(loadDraft("s1").text).toBe("");
    expect(restoreRefused("s1", { sent: false, truncateIdx: 2, text: "edited request", attachments: ["/a.png"] })).toBe(true);
    expect(loadDraft("s1")).toEqual({ text: "edited request", attachments: ["/a.png"] });
  });

  it("joins what the person has in the box instead of replacing it", () => {
    saveDraft("s2", "half a thought", []);
    restoreRefused("s2", { sent: false, truncateIdx: 0, text: "the request", attachments: [] });
    expect(loadDraft("s2").text).toBe("half a thought\n\nthe request");
  });

  it("reaches an open composer first", () => {
    const got: string[] = [];
    const off = onDraftAppend((d) => {
      if (d.sessionId !== "s3") return;
      d.handled = true;
      got.push(d.text);
    });
    try {
      expect(addToDraft("s3", "x")).toBe("live");
      restoreRefused("s3", { sent: false, truncateIdx: 1, text: "retry me", attachments: [] });
      expect(got).toEqual(["x", "retry me"]);
      expect(loadDraft("s3").text).toBe("");
    } finally {
      off();
    }
  });

  it("App.sendTo and the session window's host both restore on a refusal and say so", () => {
    const sendTo = callback(appSrc, "sendTo");
    expect(sendTo).toMatch(/restoreRefused\(sid, \{ sent, truncateIdx, text, attachments \}\)/);
    expect(sendTo).toContain('tt("chat.send.restored")');
    expect(hostSrc).toMatch(/restoreRefused\(this\.sid, \{ sent, truncateIdx, text, attachments \}\)/);
    expect(strings.en["chat.send.restored"]).toBeTruthy();
    expect(strings.tr["chat.send.restored"]).toBeTruthy();
  });
});

describe("a plain message the backend refuses comes back into the composer", () => {
  it("only while the composer is still empty", () => {
    const refused = { text: "long prompt", attachments: ["/f.ts"] };
    expect(composerRestore({ text: "", attachments: [] }, refused)).toEqual(refused);
    expect(composerRestore({ text: "  \n", attachments: [] }, refused)).toEqual(refused);
    expect(composerRestore({ text: "typed since", attachments: [] }, refused)).toBeNull();
    expect(composerRestore({ text: "", attachments: ["/other.png"] }, refused)).toBeNull();
  });

  it("drops the attachment-only placeholder, keeps the files", () => {
    expect(composerRestore({ text: "", attachments: [] }, { text: "See attached", attachments: ["/a.png"] }, "See attached")).toEqual({
      text: "",
      attachments: ["/a.png"],
    });
    expect(composerRestore({ text: "", attachments: [] }, { text: "", attachments: [] })).toBeNull();
  });

  it("the composer, App and both hosts pass the answer back", () => {
    expect(chatSrc).toMatch(/onSend: \([^)]*\) => void \| Promise<boolean>;/);
    expect(chatSrc).toMatch(/const res = props\.onSend\(text, atts, editingIdx \?\? undefined\);/);
    expect(chatSrc).toContain("composerRestore(");
    expect(callback(appSrc, "send")).toMatch(/return ok;/);
    for (const src of [windowSrc, splitSrc]) {
      expect(src).toContain("=> host.send(text, attachments, truncateIdx, permOverride)}");
      expect(src).not.toContain("void host.send(");
    }
  });
});

describe("the sidebar's Delete asks first", () => {
  it("deleteSession confirms before removing; removeSession (runner, Compare) never asks", () => {
    expect(sidebarSrc).toContain("remove: () => p.onDelete(s.id),");
    expect(appSrc).toContain("onDelete={deleteSession}");
    const del = callback(appSrc, "deleteSession");
    const ask = del.indexOf("confirmDialog(");
    expect(ask).toBeGreaterThan(-1);
    expect(del.indexOf("removeSession(id)")).toBeGreaterThan(ask);
    expect(del).toMatch(/if \(!\(await confirmDialog\([^\n]*\)\)\) return;/);
    expect(callback(appSrc, "removeSession")).not.toContain("confirmDialog");
  });

  it("says what goes, in both languages", () => {
    for (const lang of ["en", "tr"] as const) {
      expect(strings[lang]["sidebar.deleteConfirm"]).toContain("{title}");
      expect(strings[lang]["sidebar.deleteTitle"]).toBeTruthy();
    }
  });
});
