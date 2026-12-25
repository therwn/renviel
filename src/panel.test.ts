import { describe, expect, it } from "vitest";
import { applyDiskRead, discardEdits, EditorBuffer, editorErrorKey, isChangedOnDisk, isDirty, isMoved, markSaved } from "./lib/editor";
import { dictationFailure } from "./lib/dictation";
import { dict } from "./i18n";

const file = (text: string, version: string, crlf = false) => ({ text, version, crlf });

describe("editor buffer vs disk", () => {
  const clean: EditorBuffer = { path: "/w/a.ts", text: "old", saved: "old", crlf: true, version: "v1" };

  it("opens a fresh buffer for a new path", () => {
    const b = applyDiskRead(clean, "/w/b.ts", file("b", "v9"));
    expect(b).toEqual({ path: "/w/b.ts", text: "b", saved: "b", crlf: false, version: "v9" });
    expect(applyDiskRead(null, "/w/a.ts", file("x", "v1", true)).crlf).toBe(true);
  });

  it("a clean buffer follows the disk (the agent rewrote the file)", () => {
    const b = applyDiskRead(clean, "/w/a.ts", file("agent", "v2", true));
    expect(b.text).toBe("agent");
    expect(b.saved).toBe("agent");
    expect(b.version).toBe("v2");
    // unchanged on disk → the same object, no re-render
    expect(applyDiskRead(clean, "/w/a.ts", file("old", "v1", true))).toBe(clean);
  });

  it("a dirty buffer keeps the user's text and flags the change", () => {
    const dirty = { ...clean, text: "mine" };
    const b = applyDiskRead(dirty, "/w/a.ts", file("agent", "v2"));
    expect(b.text).toBe("mine");
    expect(b.version).toBe("v1"); // saving still compares against what was loaded
    expect(b.changedOnDisk).toBe(true);
    expect(isDirty(b)).toBe(true);
    // disk back to the loaded version → no longer flagged
    expect(applyDiskRead(b, "/w/a.ts", file("old", "v1")).changedOnDisk).toBe(false);
    // edits undone while the disk had moved on → reload the disk version
    expect(applyDiskRead({ ...b, text: "old" }, "/w/a.ts", file("agent", "v2")).text).toBe("agent");
  });

  it("remembers the file the path led to, and flags a path that leads elsewhere now", () => {
    const at = (text: string, version: string, real: string) => ({ text, version, crlf: false, real });
    const b = applyDiskRead(null, "/w/a.ts", at("old", "v1", "/real/w/a.ts"));
    expect(b.real).toBe("/real/w/a.ts");
    expect(markSaved({ ...b, text: "x" }, "x", "v2").real).toBe("/real/w/a.ts");
    // swapped for a link while the buffer has edits: flagged, `real` kept for the save's check
    const dirty = { ...b, text: "mine" };
    const swapped = applyDiskRead(dirty, "/w/a.ts", at("zshrc", "v9", "/home/.zshrc"));
    expect(swapped).toMatchObject({ text: "mine", real: "/real/w/a.ts", movedTo: "/home/.zshrc" });
    // a clean buffer neither follows nor saves to it: the tab keeps the file it opened
    const clean = applyDiskRead(b, "/w/a.ts", at("zshrc", "v9", "/home/.zshrc"));
    expect(clean).toMatchObject({ text: "old", saved: "old", version: "v1", real: "/real/w/a.ts", movedTo: "/home/.zshrc" });
    expect(applyDiskRead(clean, "/w/a.ts", at("zshrc", "v9", "/home/.zshrc"))).toBe(clean);
    // Reload drops the edits but stays with the file the tab opened
    expect(discardEdits(swapped, "/w/a.ts", at("zshrc", "v9", "/home/.zshrc"))).toMatchObject({
      text: "old",
      real: "/real/w/a.ts",
      movedTo: "/home/.zshrc",
    });
    // the swap undone: the flag goes, the disk is followed again
    const back = applyDiskRead(clean, "/w/a.ts", at("new", "v2", "/real/w/a.ts"));
    expect(back).toMatchObject({ text: "new", real: "/real/w/a.ts" });
    expect(back.movedTo).toBeUndefined();
    // the person opens what is there now (`adoptFile` = a fresh read)
    expect(applyDiskRead(null, "/w/a.ts", at("zshrc", "v9", "/home/.zshrc")).real).toBe("/home/.zshrc");
    // a path that can't be resolved now keeps the real it opened (the save refuses)
    expect(applyDiskRead(b, "/w/a.ts", { text: "n", version: "v3", crlf: false, real: "" }).real).toBe("/real/w/a.ts");
    // a buffer a rename moved (real unknown) learns it from the next read, edits kept
    const renamed = applyDiskRead({ ...dirty, real: undefined }, "/w/a.ts", at("old", "v1", "/real/w/b.ts"));
    expect(renamed).toMatchObject({ text: "mine", real: "/real/w/b.ts" });
    expect(renamed.changedOnDisk).toBeFalsy();
    expect(isMoved("editor:moved")).toBe(true);
    expect(isMoved("editor:changed")).toBe(false);
    for (const k of ["panel.editor.moved", "ws.editor.movedTo", "ws.editor.openMoved"]) {
      expect(dict.en).toHaveProperty(k);
      expect(dict.tr).toHaveProperty(k);
    }
  });

  it("markSaved keeps text typed during the save", () => {
    const b = markSaved({ ...clean, text: "typed more", changedOnDisk: true }, "saved text", "v3");
    expect(b).toMatchObject({ text: "typed more", saved: "saved text", version: "v3", changedOnDisk: false });
  });

  it("maps read_file / write_file codes", () => {
    expect(editorErrorKey("editor:not-utf8")).toBe("panel.editor.err.notUtf8");
    expect(editorErrorKey("editor:binary")).toBe("panel.editor.err.binary");
    expect(editorErrorKey("editor:too-large")).toBe("panel.editor.err.tooLarge");
    expect(editorErrorKey("file:dot-dot")).toBe("panel.editor.err.dotDot");
    // a link on the way to another computer, refused before the lookup
    expect(editorErrorKey("file:remote")).toBe("panel.editor.err.remote");
    expect(editorErrorKey("No such file or directory (os error 2)")).toBeNull();
    expect(isChangedOnDisk("editor:changed")).toBe(true);
    expect(isChangedOnDisk("editor:binary")).toBe(false);
    for (const k of ["panel.editor.err.notUtf8", "panel.editor.err.binary", "panel.editor.err.tooLarge", "panel.editor.err.dotDot", "panel.editor.err.remote"]) {
      expect(dict.en).toHaveProperty(k);
      expect(dict.tr).toHaveProperty(k);
    }
  });
});

describe("dictation errors", () => {
  it("never fails silently", () => {
    for (const os of ["mac", "windows"] as const) {
      for (const e of ["no-speech", "audio-capture", "not-allowed", "service-not-allowed", "network", "bad-grammar", undefined]) {
        const f = dictationFailure(e, os);
        expect(f.key, `${os}/${e}`).not.toBeNull();
        expect(dict.en).toHaveProperty(f.key!);
      }
    }
    // stop() / abort() by the user says nothing
    expect(dictationFailure("aborted", "mac").key).toBeNull();
  });

  it("turns the mic off only for a missing service on Windows", () => {
    expect(dictationFailure("network", "windows")).toMatchObject({ unavailable: true, key: "chat.dictation.err.unavailableWin" });
    expect(dictationFailure("service-not-allowed", "windows").unavailable).toBe(true);
    expect(dictationFailure("network", "mac").unavailable).toBeFalsy();
    expect(dictationFailure("not-allowed", "mac")).toMatchObject({ key: "chat.dictation.err.deniedMac" });
    expect(dictationFailure("not-allowed", "windows")).toMatchObject({ key: "chat.dictation.err.deniedWin" });
    expect(dictationFailure("no-speech", "mac").info).toBe(true);
  });

  // macOS with Siri and Dictation both off: the speech service refuses every
  // recognition ("Siri and Dictation are disabled", kLSRErrorDomain 201, seen in
  // the system log 2026-10-22) and WebKit hands the page an `aborted` with that
  // text — which used to end silently, the mic just flicking back off
  it("says when macOS has Dictation off, and opens the page that turns it on", () => {
    for (const m of ["Siri and Dictation are disabled", "Siri ve Dikte devre dışı"]) {
      expect(dictationFailure("aborted", "mac", m)).toMatchObject({ key: "chat.dictation.err.offMac", settings: "dictation" });
      expect(dictationFailure("service-not-allowed", "mac", m)).toMatchObject({ key: "chat.dictation.err.offMac", settings: "dictation" });
    }
    expect(dict.en).toHaveProperty("chat.dictation.err.offMac");
    // an abort with another reason is said with that reason; the person's own stays silent
    expect(dictationFailure("aborted", "mac", "Speech recognition service is not available")).toMatchObject({ key: "chat.dictation.err.failed" });
    expect(dictationFailure("aborted", "mac", "").key).toBeNull();
    // a refused permission points at Privacy & Security
    expect(dictationFailure("not-allowed", "mac").settings).toBe("privacy-mic");
    expect(dictationFailure("service-not-allowed", "mac", "Failed to start recognition").settings).toBe("privacy-speech");
    expect(dictationFailure("not-allowed", "windows").settings).toBe("privacy-mic");
  });
});
