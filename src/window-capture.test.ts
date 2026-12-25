// Window snapshots: refusal words and the draft hand-off (lib/window-capture.ts,
// lib/drafts.ts addToDraft with attachments).
import { beforeEach, describe, expect, it } from "vitest";
import { captureErrorCode, captureErrorText, captureText, captureTextAfter, textNoteText, watchAccessibility } from "./lib/window-capture";
import chatSrc from "./components/Chat.tsx?raw";
import rowSrc from "./components/CaptureTextRow.tsx?raw";
import { addToDraft, loadDraft, onDraftAppend, saveDraft } from "./lib/drafts";
import { setCurrentLanguage } from "./i18n";
import { IMPORT_NEVER } from "./lib/settings-import";

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    },
  });
  setCurrentLanguage("en");
});

describe("window snapshots", () => {
  it("words the backend's codes", () => {
    expect(captureErrorCode("Error: capture:permission")).toBe("permission");
    expect(captureErrorText("capture:permission")).toMatch(/Screen Recording/);
    expect(captureErrorText("capture:failed:no window")).toMatch(/couldn't be taken/);
    expect(captureErrorText("something else")).toBe("something else");
  });

  it("adds a picture to a saved draft without touching its text", () => {
    saveDraft("s1", "look at this", ["/a.png"]);
    expect(addToDraft("s1", "", ["/b.png", "/a.png"])).toBe("saved");
    expect(loadDraft("s1")).toEqual({ text: "look at this", attachments: ["/a.png", "/b.png"] });
  });

  it("never takes the shortcut or the text setting from an imported file", () => {
    expect(IMPORT_NEVER).toContain("capture_hotkey");
    expect(IMPORT_NEVER).toContain("capture_text");
  });

  it("reads the window's text after the picture, only when it is pending", async () => {
    const asked: string[] = [];
    const read = async (p: string) => (asked.push(p), { text_path: p.replace(/\.png$/, ".txt") });
    expect(await captureText({ path: "/w.png" }, read)).toBeNull();
    expect(await captureText({ path: "/w.png", text_note: "none" }, read)).toBeNull();
    expect(asked).toEqual([]); // no setting, no second call
    expect(await captureText({ path: "/w.png", text_pending: true }, read)).toBe("/w.txt");
    expect(asked).toEqual(["/w.png"]);
    expect(await captureText({ path: "/w.png", text_pending: true }, async () => ({ text_note: "permission" }))).toBeNull();
    expect(await captureText({ path: "/w.png", text_pending: true }, () => Promise.reject(new Error("ipc")))).toBeNull();
  });

  it("puts the text next to its picture only while the picture is still in the message", () => {
    saveDraft("s2", "", []);
    addToDraft("s2", "", ["/w.png"]);
    addToDraft("s2", "", ["/w.txt"], "/w.png");
    expect(loadDraft("s2").attachments).toEqual(["/w.png", "/w.txt"]);
    // sent or removed meanwhile: the text goes nowhere
    saveDraft("s3", "next message", ["/other.png"]);
    addToDraft("s3", "", ["/w.txt"], "/w.png");
    expect(loadDraft("s3")).toEqual({ text: "next message", attachments: ["/other.png"] });
    // an open composer is told which picture the text belongs to
    const g = globalThis as { window?: unknown };
    const had = "window" in g;
    if (!had) g.window = new EventTarget();
    const seen: (string | undefined)[] = [];
    const off = onDraftAppend((d) => {
      seen.push(d.beside);
      d.handled = true;
    });
    expect(addToDraft("s4", "", ["/w.txt"], "/w.png")).toBe("live");
    off();
    if (!had) delete g.window;
    expect(seen).toEqual(["/w.png"]);
  });

  it("hands the text over only after its picture went in", async () => {
    const order: string[] = [];
    let addPicture!: () => void;
    const picture = new Promise<void>((res) => (addPicture = res)).then(() => void order.push("picture"));
    // the walk answers first (a tiny window), the picture's copy is slower
    const text = captureTextAfter(picture, { path: "/w.png", text_pending: true }, async (p) => {
      order.push("read");
      return { text_path: p.replace(/\.png$/, ".txt") };
    }).then((p) => (order.push("text"), p));
    await Promise.resolve();
    expect(order).toEqual(["read"]); // started at once, not after the picture
    addPicture();
    expect(await text).toBe("/w.txt");
    expect(order).toEqual(["read", "picture", "text"]);
    // a picture that failed to go in doesn't swallow the text's answer
    expect(await captureTextAfter(Promise.reject(new Error("copy")), { path: "/w.png", text_pending: true }, async () => ({ text_path: "/w.txt" }))).toBe("/w.txt");
    // the "+" dialog waits for its picture; the global shortcut adds it at once
    expect(chatSrc).toContain("captureTextAfter(addAttachments([c.path], sid), c)");
    expect(chatSrc).not.toMatch(/void addAttachments\(\[c\.path\], sid\);/);
  });

  it("reads the Accessibility permission again when the window comes back", async () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    let granted = false;
    let reads = 0;
    const seen: boolean[] = [];
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const stop = watchAccessibility((g) => seen.push(g), async () => (reads++, { accessibility: granted }), win, doc);
    await tick();
    expect(seen).toEqual([false]);
    // granted in System Settings, then back to Renviel
    granted = true;
    win.dispatchEvent(new Event("focus"));
    await tick();
    expect(seen).toEqual([false, true]);
    // hidden: no read; shown again: a read
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await tick();
    expect(reads).toBe(2);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    await tick();
    expect(reads).toBe(3);
    // stopped: no more reads, and an answer in flight is dropped
    granted = false;
    win.dispatchEvent(new Event("focus"));
    stop();
    await tick();
    expect(seen).toEqual([false, true, true]);
    win.dispatchEvent(new Event("focus"));
    await tick();
    expect(reads).toBe(4);
    expect(rowSrc).toContain("watchAccessibility(setGranted)");
  });

  it("says why the text is missing, and nothing when it isn't", () => {
    expect(textNoteText(undefined)).toBeNull();
    expect(textNoteText("permission")).toMatch(/Accessibility permission/);
    expect(textNoteText("empty")).toMatch(/no text/);
    expect(textNoteText("unsupported")).toMatch(/doesn't offer/);
    expect(textNoteText("none")).toMatch(/couldn't be read/);
    setCurrentLanguage("tr");
    expect(textNoteText("permission")).toMatch(/Erişilebilirlik/);
  });
});
