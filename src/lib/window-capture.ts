// The person's words for a window-snapshot refusal (backend window_capture.rs
// answers `capture:<code>[:<detail>]`), and what the toast offers.
import { toast } from "sonner";
import { api, type Captured, type CapturedText } from "../api";
import { tt } from "../i18n";

export function captureErrorCode(e: unknown): string | null {
  const m = /capture:([a-z]+)/.exec(String(e));
  return m ? m[1] : null;
}

export function captureErrorText(e: unknown): string {
  switch (captureErrorCode(e)) {
    case "permission":
      return tt("capture.err.permission");
    case "gone":
      return tt("capture.err.gone");
    case "none":
      return tt("capture.err.none");
    case "failed":
      return tt("capture.err.failed");
    default:
      return String(e).replace(/^Error:\s*/, "");
  }
}

/** a refusal as a toast; the missing permission offers the system's page */
export function toastCaptureError(e: unknown) {
  const permission = captureErrorCode(e) === "permission";
  toast.error(captureErrorText(e), {
    action: permission ? { label: tt("capture.openSettings"), onClick: () => void api.openSystemSettings("privacy-screen").catch(() => {}) } : undefined,
  });
}

/** The window's text after its picture (Settings → Shortcuts "Also attach
 *  the window's text"): the `.txt` once read, or null with a toast saying
 *  why. The picture is in the message already; the walk can take seconds. */
export async function captureText(
  c: Pick<Captured, "path" | "text_pending" | "text_note">,
  read: (path: string) => Promise<CapturedText> = api.captureWindowText
): Promise<string | null> {
  if (!c.text_pending) {
    toastTextNote(c.text_note);
    return null;
  }
  const r = await read(c.path).catch((): CapturedText => ({ text_note: "failed" }));
  toastTextNote(r.text_note);
  return r.text_path ?? null;
}

/** captureText once the picture is in the message too: the walk starts at
 *  once, but its `.txt` goes in only `beside` the picture, so an answer that
 *  comes before the picture was added (the "+" dialog copies it in through
 *  an IPC round trip first) waits for it instead of being dropped. A picture
 *  that failed to go in still lets the text through to the same check. */
export async function captureTextAfter(
  picture: Promise<unknown>,
  c: Pick<Captured, "path" | "text_pending" | "text_note">,
  read?: (path: string) => Promise<CapturedText>
): Promise<string | null> {
  const [, text] = await Promise.all([picture.catch(() => {}), captureText(c, read)]);
  return text;
}

/** why the window's text asked for isn't attached (window_capture.rs
 *  `text_note`), in the person's words; null when nothing is missing */
export function textNoteText(note: string | null | undefined): string | null {
  switch (note) {
    case undefined:
    case null:
    case "":
      return null;
    case "permission":
      return tt("capture.text.permission");
    case "empty":
      return tt("capture.text.empty");
    case "unsupported":
      return tt("capture.text.unsupported");
    default:
      return tt("capture.text.failed");
  }
}

/** the picture went in, the text didn't: say so; the missing permission
 *  offers the system's Accessibility page */
export function toastTextNote(note: string | null | undefined) {
  const msg = textNoteText(note);
  if (!msg) return;
  toast.warning(msg, {
    action:
      note === "permission"
        ? { label: tt("capture.openSettings"), onClick: () => void api.openSystemSettings("privacy-accessibility").catch(() => {}) }
        : undefined,
  });
}

/** Settings → Shortcuts' Accessibility line (CaptureTextRow): read now and
 *  again whenever the window comes back (focus, or shown again), so granting
 *  the permission in System Settings and coming back reads "Granted" without
 *  touching the switch. Returns the stop; an answer after it is dropped. */
export function watchAccessibility(
  onRead: (granted: boolean) => void,
  read: () => Promise<{ accessibility: boolean }> = api.computerUseAccess,
  win: EventTarget = window,
  doc: EventTarget & { visibilityState: DocumentVisibilityState } = document
): () => void {
  let alive = true;
  const now = () => void read().then((a) => alive && onRead(a.accessibility), () => {});
  const check = () => doc.visibilityState !== "hidden" && now();
  now();
  win.addEventListener("focus", check);
  doc.addEventListener("visibilitychange", check);
  return () => {
    alive = false;
    win.removeEventListener("focus", check);
    doc.removeEventListener("visibilitychange", check);
  };
}
