import type { EditableFile } from "../api";
import type { I18nKey } from "../i18n";

/** The side panel's open file. */
export type EditorBuffer = {
  path: string;
  /** what the textarea edits — LF line breaks */
  text: string;
  /** the text as last read from / written to disk */
  saved: string;
  /** the file's own CRLF breaks, restored on save */
  crlf: boolean;
  /** on-disk version `saved` came from — saving refuses a file changed since */
  version: string;
  /** the file the path led to when the tab opened it (`EditableFile.real`):
   *  a re-read never replaces it, and saving refuses a path that leads
   *  elsewhere now, even when forced */
  real?: string;
  /** where the path leads now when that is not `real` (the entry was
   *  swapped, perhaps for a link): the tab neither shows nor saves that
   *  file until the person opens it (`adoptFile`) */
  movedTo?: string;
  /** the disk moved on while this buffer had unsaved edits */
  changedOnDisk?: boolean;
};

export const isDirty = (b: EditorBuffer | null): boolean => !!b && b.text !== b.saved;

/**
 * The buffer after (re)reading `path` from disk. A clean buffer follows the
 * disk — the agent may have rewritten the file during a turn, and a stale
 * copy saved later would silently undo that. A dirty one keeps the user's
 * text and only notes that the file changed; saving then asks before
 * overwriting. A path that leads to another file than the one the tab
 * opened (`real`) is neither followed nor saved, clean or dirty: `movedTo`
 * says where it leads, and only the person's own `adoptFile` opens that.
 * Returns `buf` itself when nothing changed (no re-render).
 */
export function applyDiskRead(
  buf: EditorBuffer | null,
  path: string,
  file: EditableFile,
): EditorBuffer {
  const fresh: EditorBuffer = {
    path,
    text: file.text,
    saved: file.text,
    crlf: file.crlf,
    version: file.version,
    ...(file.real ? { real: file.real } : {}),
  };
  if (!buf || buf.path !== path) return fresh;
  if (buf.real && file.real && buf.real !== file.real) {
    return buf.movedTo === file.real ? buf : { ...buf, movedTo: file.real };
  }
  let b = buf;
  // back where it was (the swap undone)
  if (b.movedTo) b = withoutMoved(b);
  // a buffer whose file could not be resolved when read learns it now
  if (b.real === undefined && file.real) b = { ...b, real: file.real };
  if (!isDirty(b)) {
    if (b.version === file.version && !b.changedOnDisk) return b;
    // `real` stays the one the tab opened (unresolvable now: saving refuses)
    return b.real ? { ...fresh, real: b.real } : fresh;
  }
  const changedOnDisk = b.version !== file.version;
  return changedOnDisk === !!b.changedOnDisk ? b : { ...b, changedOnDisk };
}

function withoutMoved(b: EditorBuffer): EditorBuffer {
  const { movedTo: _, ...rest } = b;
  return rest;
}

/** Reload: the buffer's edits dropped, the disk read again — still the file
 *  the tab opened (a path that leads elsewhere now stays `movedTo`). */
export function discardEdits(buf: EditorBuffer, path: string, file: EditableFile): EditorBuffer {
  return applyDiskRead({ ...buf, text: buf.saved, changedOnDisk: false }, path, file);
}

/** After a successful save of `text` (the user may have typed on meanwhile). */
export function markSaved(buf: EditorBuffer, text: string, version: string): EditorBuffer {
  // saved = the path led to `real` (write_file checked it)
  return { ...withoutMoved(buf), saved: text, version, changedOnDisk: false };
}

const READ_ERRORS: Record<string, I18nKey> = {
  "editor:too-large": "panel.editor.err.tooLarge",
  "editor:binary": "panel.editor.err.binary",
  "editor:not-utf8": "panel.editor.err.notUtf8",
  // main.rs refuse_dot_dot: a path with `..` isn't looked up
  "file:dot-dot": "panel.editor.err.dotDot",
  // main.rs open_for_editor: the path, or a link on its way, leads to
  // another computer (or the automounter); refused before the lookup
  "file:remote": "panel.editor.err.remote",
};

/** `read_file`'s `editor:*` codes → message key (null = show the raw error). */
export function editorErrorKey(err: unknown): I18nKey | null {
  return READ_ERRORS[String(err)] ?? null;
}

/** `write_file` refused: the file changed on disk since the buffer's version. */
export const isChangedOnDisk = (err: unknown): boolean => String(err) === "editor:changed";

/** `write_file` refused: the path leads to another file than the one read
 *  (replaced, perhaps by a link to somewhere outside the folder). */
export const isMoved = (err: unknown): boolean => String(err) === "editor:moved";
