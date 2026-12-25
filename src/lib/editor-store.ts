import { useSyncExternalStore } from "react";
import { api } from "../api";
import { applyDiskRead, discardEdits, EditorBuffer, editorErrorKey, isDirty, markSaved } from "./editor";
import type { I18nKey } from "../i18n";
import { nativePath } from "./platform";

// The editor's open files per session: tabs, the active one and each file's
// buffer. Kept outside React so switching between the agent and the editor,
// or to another session, never drops unsaved edits. (CodeMirror's own
// per-file state — undo history, selection — lives in CodeEditor's cache.)

export type OpenFile = {
  path: string;
  /** null while the first read is on its way */
  buffer: EditorBuffer | null;
  /** why the file can't be edited (a message key, or the raw error) */
  error: { key: I18nKey | null; raw: string } | null;
};

export type EditorSessionState = {
  files: OpenFile[];
  active: string | null;
};

const EMPTY: EditorSessionState = { files: [], active: null };
const states = new Map<string, EditorSessionState>();
const subs = new Set<() => void>();

function set(sid: string, next: EditorSessionState) {
  states.set(sid, next);
  subs.forEach((f) => f());
}

export function editorState(sid: string): EditorSessionState {
  return states.get(sid) ?? EMPTY;
}

export function useEditorState(sid: string): EditorSessionState {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
    () => editorState(sid),
  );
}

function patchFile(sid: string, path: string, fn: (f: OpenFile) => OpenFile) {
  const s = editorState(sid);
  if (!s.files.some((f) => f.path === path)) return;
  set(sid, { ...s, files: s.files.map((f) => (f.path === path ? fn(f) : f)) });
}

/** Re-reads under way after a rename (`renamePath`), by session and path:
 *  a save waits for them, so it never goes out with no `real` to check. */
const relearning = new Map<string, Promise<void>>();
const relearnKey = (sid: string, path: string) => `${sid}\n${path}`;

async function read(sid: string, path: string) {
  try {
    const file = await api.readFile(path);
    patchFile(sid, path, (f) => ({ ...f, buffer: applyDiskRead(f.buffer, path, file), error: null }));
  } catch (e) {
    // a failed re-read keeps an open buffer — saving surfaces the problem
    patchFile(sid, path, (f) => (f.buffer ? f : { ...f, error: { key: editorErrorKey(e), raw: String(e) } }));
  }
}

/** Opens `path` in a tab (or brings its tab forward) and reads it. */
export function openFile(sid: string, given: string): void {
  const path = nativePath(given);
  const s = editorState(sid);
  const had = s.files.find((f) => f.path === path);
  set(sid, {
    files: had ? s.files : [...s.files, { path, buffer: null, error: null }],
    active: path,
  });
  // a file opened again picks up what changed on disk since
  void read(sid, path);
}

export function setActive(sid: string, path: string): void {
  const s = editorState(sid);
  if (s.active !== path && s.files.some((f) => f.path === path)) set(sid, { ...s, active: path });
}

/** Closes a tab (the caller asks first when it holds unsaved edits). */
export function closeFile(sid: string, path: string): void {
  const s = editorState(sid);
  const i = s.files.findIndex((f) => f.path === path);
  if (i < 0) return;
  const files = s.files.filter((f) => f.path !== path);
  const active = s.active === path ? (files[Math.min(i, files.length - 1)]?.path ?? null) : s.active;
  set(sid, { files, active });
}

export function updateText(sid: string, path: string, text: string): void {
  patchFile(sid, path, (f) => (f.buffer && f.buffer.text !== text ? { ...f, buffer: { ...f.buffer, text } } : f));
}

/** A file renamed in the explorer: its tab follows. */
export function renamePath(sid: string, from: string, to: string): void {
  const s = editorState(sid);
  const moved = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
  if (!s.files.some((f) => moved(f.path) !== f.path)) return;
  set(sid, {
    active: s.active ? moved(s.active) : null,
    files: s.files.map((f) => {
      const p = moved(f.path);
      // the file it was read from is elsewhere now: learned by the re-read
      // below (a tab already flagged `movedTo` keeps its old `real`: still
      // not the file it opened, still not saved)
      if (p === f.path) return f;
      const b = f.buffer;
      return { ...f, path: p, buffer: b ? { ...b, path: p, real: b.movedTo ? b.real : undefined } : null };
    }),
  });
  for (const f of s.files) {
    const p = moved(f.path);
    if (p === f.path) continue;
    const key = relearnKey(sid, p);
    const r = read(sid, p).finally(() => {
      if (relearning.get(key) === r) relearning.delete(key);
    });
    relearning.set(key, r);
  }
}

/** Saves `path`. Resolves "changed" when the file changed on disk since it
 *  was read (the caller asks, then saves with `force`). */
export async function saveFile(sid: string, path: string, force = false): Promise<"ok" | "changed" | "clean"> {
  await relearning.get(relearnKey(sid, path));
  const f = editorState(sid).files.find((x) => x.path === path);
  const b = f?.buffer;
  if (!b || !isDirty(b)) return "clean";
  const text = b.text;
  try {
    // `expected` = the version the buffer was read from: a file the agent
    // changed meanwhile is refused instead of overwritten
    // `real` even when forced: "overwrite" never follows a swapped-in link
    const version = await api.saveEditorFile(path, text, b.crlf, force ? null : b.version, b.real);
    patchFile(sid, path, (x) => (x.buffer ? { ...x, buffer: markSaved(x.buffer, text, version) } : x));
    return "ok";
  } catch (e) {
    if (!force && String(e) === "editor:changed") return "changed";
    throw e;
  }
}

/** Re-reads every open file of the session: a clean buffer follows the
 *  disk (the agent may have rewritten it), a dirty one gets flagged. */
export function reloadAll(sid: string): void {
  for (const f of editorState(sid).files) void read(sid, f.path);
}

/** Drops the buffer's edits and reads the disk again (the file the tab
 *  opened: a path that leads elsewhere now stays flagged, `movedTo`). */
export async function revertFile(sid: string, path: string): Promise<void> {
  const file = await api.readFile(path);
  patchFile(sid, path, (f) => ({
    ...f,
    buffer: f.buffer ? discardEdits(f.buffer, path, file) : applyDiskRead(null, path, file),
    error: null,
  }));
}

/** The person opens the file the path leads to now (`movedTo`): the tab
 *  shows, and saves to, that file from here on. Drops unsaved edits (the
 *  caller asks first). */
export async function adoptFile(sid: string, path: string): Promise<void> {
  const file = await api.readFile(path);
  patchFile(sid, path, (f) => ({ ...f, buffer: applyDiskRead(null, path, file), error: null }));
}

/** A deleted session's editor goes too. */
export function dropSession(sid: string): void {
  if (states.delete(sid)) subs.forEach((f) => f());
}
