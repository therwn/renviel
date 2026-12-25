// Computer use in the frontend (computer_use.rs, computer_cursor.rs): the
// main window's queue of questions, and what the desktop cursor overlay
// (components/ComputerUseCursor.tsx) makes of the backend's steps.
import type { ComputerUseRequest } from "../api";
import type { I18nKey } from "../i18n";
import type { AgentCursorEvent } from "./agent-cursor";

/** One question per app and session on screen, in the order asked. A
 *  question sent again (a retry after the wait ran out) keeps its place;
 *  `gone` (the turn ended, or Esc) takes a turn's questions away. `answered`
 *  = the requests the person already answered or that went (`closeComputerAsks`):
 *  a re-send that crossed the answer, or an ask that came after its `gone`,
 *  never puts a dead question back up. */
/** Notes the requests a `gone` closed in `closed` (the set `queueComputerAsk`
 *  takes as `answered`): an "ask" sent just before the turn ended can arrive
 *  after its `gone`. */
export function closeComputerAsks(closed: Set<number>, r: ComputerUseRequest): void {
  if (r.kind === "gone") for (const req of r.reqs ?? []) closed.add(req);
}

export function queueComputerAsk(q: ComputerUseRequest[], r: ComputerUseRequest, answered?: ReadonlySet<number>): ComputerUseRequest[] {
  if (r.kind === "gone") {
    const gone = new Set(r.reqs ?? []);
    return q.filter((a) => !gone.has(a.req));
  }
  if (r.kind !== "ask") return q;
  if (answered?.has(r.req)) return q;
  if (q.some((a) => a.req === r.req || (a.session_id === r.session_id && a.bundle === r.bundle))) return q;
  return [...q, r];
}

/** What the overlay hears (`cu-cursor`): one step, numbered. */
export interface CursorPayload {
  seq: number;
  ev: AgentCursorEvent;
  /** click | double | right | scroll | scrollUp | type | key, or "" (rest, hide) */
  verb: string;
  /** the element's name, the key, or "" */
  target: string;
  lang: string;
}

const VERBS: Record<string, I18nKey> = {
  click: "cu.cursor.click",
  double: "cu.cursor.double",
  right: "cu.cursor.right",
  scroll: "cu.cursor.scroll",
  scrollUp: "cu.cursor.scrollUp",
  type: "cu.cursor.type",
  key: "cu.cursor.key",
};

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** The pill's caption: "Click · Save", "Type", "Key · Enter". Undefined for a
 *  step without a verb (rest keeps the caption it has). */
export function cursorLabel(verb: string, target: string, t: T): string | undefined {
  const key = VERBS[verb];
  if (!key) return undefined;
  const said = t(key);
  const what = target.replace(/\s+/g, " ").trim();
  return what ? `${said} · ${what}` : said;
}

/** The drawing's event for a payload (its caption in the app's language). */
export function cursorEvent(p: CursorPayload, t: T): AgentCursorEvent {
  const label = cursorLabel(p.verb, p.target, t);
  return label === undefined ? { ...p.ev } : { ...p.ev, label };
}

/** A key as the backend's `key_label` says it ("cmd+shift+left" →
 *  "Cmd+Shift+Left", Option for alt on macOS, Win for cmd on Windows), so
 *  the chat row, the cursor's caption and the result agree. */
export function keyLabel(spec: string, mac: boolean): string {
  const parts = spec.split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop() ?? "";
  if (!key) return spec.trim();
  const mods = new Set<string>();
  for (const p of parts) {
    if (["cmd", "command", "meta", "win", "super"].includes(p)) mods.add("cmd");
    else if (p === "ctrl" || p === "control") mods.add("ctrl");
    else if (["alt", "option", "opt"].includes(p)) mods.add("alt");
    else if (p === "shift") mods.add("shift");
    else return spec.trim();
  }
  const ALIAS: Record<string, string> = {
    return: "enter",
    esc: "escape",
    del: "delete",
    forwarddelete: "delete",
    back: "backspace",
    arrowleft: "left",
    arrowright: "right",
    arrowup: "up",
    arrowdown: "down",
    pgup: "pageup",
    pgdn: "pagedown",
  };
  const k = ALIAS[key] ?? key;
  const NAMED: Record<string, string> = { pageup: "PageUp", pagedown: "PageDown", backspace: "Backspace" };
  const said = NAMED[k] ?? ([...k].length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1));
  const out: string[] = [];
  if (mods.has("cmd")) out.push(mac ? "Cmd" : "Win");
  if (mods.has("ctrl")) out.push("Ctrl");
  if (mods.has("alt")) out.push(mac ? "Option" : "Alt");
  if (mods.has("shift")) out.push("Shift");
  out.push(said);
  return out.join("+");
}

/** What a computer_* call's result says it did (computer_use.rs's first
 *  line: "clicked “Save” in Notes; take a snapshot…", "scrolled down in
 *  Notes", "typed in Notes", "pressed Cmd+S in Notes"). Null for anything
 *  else (an error, a snapshot, no result yet). */
export interface ComputerDone {
  verb: "click" | "double" | "right" | "scrollDown" | "scrollUp" | "type" | "key";
  label: string;
  key: string;
  app: string;
}

export function computerDone(result: string | null | undefined): ComputerDone | null {
  const line = (result ?? "").split("\n")[0].trim();
  const m = /^(clicked|double-clicked|right-clicked|scrolled|typed|pressed (\S+))(?: “([^”]*)”)?(?: (up|down))? in (.+?)(?:; take a snapshot to see the result)?$/.exec(line);
  if (!m) return null;
  const [, what, key, label = "", dir, app] = m;
  const verb: ComputerDone["verb"] | null =
    what === "clicked"
      ? "click"
      : what === "double-clicked"
        ? "double"
        : what === "right-clicked"
          ? "right"
          : what === "scrolled"
            ? dir === "up"
              ? "scrollUp"
              : dir === "down"
                ? "scrollDown"
                : null
            : what === "typed"
              ? "type"
              : key
                ? "key"
                : null;
  if (!verb || !app.trim()) return null;
  return { verb, label: label.trim(), key: key ?? "", app: app.trim() };
}
