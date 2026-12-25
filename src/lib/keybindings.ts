// The app's own keyboard shortcuts, one registry: each has an id, its
// default and what it is called; Settings →
// Shortcuts lets the person record another key combination or turn one off
// (`Settings.keybindings`, id → combination, "" = off), and App's window keys
// read the effective ones from here. A combination another shortcut already
// uses, or one that belongs to text editing or the system, is refused.
// Pure, so the matching and the conflict rules are tested without a DOM.
import type { I18nKey } from "../i18n";
import { IS_MAC } from "./platform";

export type BindingId = "palette" | "settings" | "editor" | "bottomDock" | "rightDock" | "split" | "nextAttention";

export interface BindingDef {
  id: BindingId;
  label: I18nKey;
  /** "Mod+K": Mod = ⌘ on macOS, Ctrl elsewhere */
  def: string;
  /** only Ctrl on Windows, not ⊞ too (on macOS every shortcut is ⌘ alone:
   *  comboFromEvent) */
  strict?: boolean;
}

export const BINDINGS: readonly BindingDef[] = [
  { id: "palette", label: "keys.palette", def: "Mod+K" },
  { id: "settings", label: "keys.settings", def: "Mod+," },
  { id: "editor", label: "keys.editor", def: "Mod+E" },
  { id: "bottomDock", label: "keys.bottomDock", def: "Mod+J" },
  { id: "rightDock", label: "keys.rightDock", def: "Mod+Alt+B" },
  { id: "split", label: "keys.split", def: "Mod+D", strict: true },
  { id: "nextAttention", label: "keys.nextAttention", def: "Mod+Alt+A" },
];

/** The keys the app already uses outside this registry, each where its own
 *  handler listens (they would run together with a shortcut moved onto them):
 *  the sidebar (ui/sidebar.tsx ⌘B), the chat's find (Chat.tsx: ⌘F with or
 *  without Shift and Alt), the account and model picker (⌘⇧M, Alt ignored),
 *  the composer's stash (⌘⇧S, Alt ignored), quoting the selected part of an
 *  answer (⌘L), the side question with Alt (⌘; is below), and the composer's
 *  sends ⌘Enter / ⌘⌥Enter (Enter is no key a combination may end on, listed
 *  so this set names every one). */
export const APP_KEYS: readonly string[] = [
  "Mod+B",
  "Mod+F",
  "Mod+Shift+F",
  "Mod+Alt+F",
  "Mod+Alt+Shift+F",
  "Mod+Shift+M",
  "Mod+Alt+Shift+M",
  "Mod+Shift+S",
  "Mod+Alt+Shift+S",
  "Mod+L",
  "Mod+Alt+;",
  "Mod+Enter",
  "Mod+Alt+Enter",
];

/** The code editor's own (CodeMirror's default, search, history and fold
 *  keymaps as CodeEditor.tsx installs them): comment, indent, select the
 *  parent, find next / previous, go to line, delete line, select matches, the
 *  matching bracket, undo selection, fold and unfold. ⌘D (select the next
 *  match) stays the split's: App leaves it to the editor there. */
export const EDITOR_KEYS: readonly string[] = [
  "Mod+/",
  "Mod+[",
  "Mod+]",
  "Mod+I",
  "Mod+G",
  "Mod+Shift+G",
  "Mod+Alt+G",
  "Mod+U",
  "Mod+Shift+U",
  "Mod+Shift+K",
  "Mod+Shift+L",
  "Mod+Shift+\\",
  "Mod+Alt+\\",
  "Mod+Alt+[",
  "Mod+Alt+]",
  "Mod+Shift+[",
  "Mod+Shift+]",
];

/** Combinations no app shortcut may take: text editing, the find bar, the
 *  editor's own (save, quick open, `EDITOR_KEYS`), the side question, the
 *  app's other fixed keys (`APP_KEYS`), what the system does with the window,
 *  and the quick actions' ⌥⌘1…9. */
export const RESERVED: ReadonlySet<string> = new Set([
  ...APP_KEYS,
  ...EDITOR_KEYS,
  "Mod+A",
  "Mod+C",
  "Mod+V",
  "Mod+X",
  "Mod+Z",
  "Mod+Shift+Z",
  "Mod+Y",
  "Mod+F",
  "Mod+P",
  "Mod+S",
  "Mod+;",
  "Mod+Q",
  "Mod+W",
  "Mod+H",
  "Mod+M",
  "Mod+N",
  "Mod+T",
  "Mod+R",
  "Mod+Shift+R",
  "Mod+=",
  "Mod+-",
  "Mod+0",
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Mod+Alt+${n}`),
]);

/** the keys a combination may end on, by `KeyboardEvent.code` */
const CODE_KEY: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
};
const PLAIN_KEY = /^[A-Z0-9,./;'[\]\\`=-]$/;

/** A well-formed combination: Mod, then Alt and Shift in that order, a key. */
export function isCombo(s: string): boolean {
  const m = /^Mod\+(?:Alt\+)?(?:Shift\+)?(.)$/.exec(s);
  return !!m && PLAIN_KEY.test(m[1]);
}

type KeyEv = Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key" | "code"> & {
  getModifierState?: (k: string) => boolean;
};

/** The combination a key press makes, null for none (no ⌘ / Ctrl, AltGr, a
 *  key that isn't one of ours). Without Alt or Shift the key is read by the
 *  character it types (⌘K on any Latin layout), by its place otherwise, and on
 *  a layout without Latin letters. On macOS always ⌘ alone (Ctrl+E/K/F/J… are
 *  a text field's keys there). On Windows `strict` = Ctrl alone, else Ctrl
 *  or ⊞, not both. */
export function comboFromEvent(e: KeyEv, mac: boolean = IS_MAC, strict = true): string | null {
  if (e.getModifierState?.("AltGraph")) return null;
  const mod = mac ? e.metaKey && !e.ctrlKey : strict ? e.ctrlKey && !e.metaKey : e.metaKey !== e.ctrlKey;
  if (!mod) return null;
  let key: string | undefined;
  const typed = e.key.length === 1 ? e.key.toUpperCase() : "";
  if (!e.altKey && !e.shiftKey && PLAIN_KEY.test(typed)) key = typed;
  else {
    const letter = /^Key([A-Z])$/.exec(e.code);
    const digit = /^Digit([0-9])$/.exec(e.code);
    key = letter?.[1] ?? digit?.[1] ?? CODE_KEY[e.code];
  }
  if (!key) return null;
  return `Mod+${e.altKey ? "Alt+" : ""}${e.shiftKey ? "Shift+" : ""}${key}`;
}

/** Every shortcut's combination in effect ("" = off): the saved ones that are
 *  well formed, the defaults for the rest. */
export function effectiveBindings(saved?: Readonly<Record<string, string>> | null): Record<BindingId, string> {
  const out = {} as Record<BindingId, string>;
  for (const b of BINDINGS) {
    const v = saved?.[b.id];
    out[b.id] = v === "" ? "" : typeof v === "string" && isCombo(v) && !RESERVED.has(v) ? v : b.def;
  }
  return out;
}

/** the split's second key while it keeps its default (US / UK keyboards) */
export const SPLIT_ALIAS = "Mod+\\";
const SPLIT_DEF = BINDINGS.find((b) => b.id === "split")!.def;

/** The shortcut a key press means, null for none. The split also answers ⌘\
 *  while it keeps its default (`SPLIT_ALIAS`), after every shortcut's own
 *  combination: one recorded on ⌘\ wins over the alias. */
export function bindingFor(saved: Readonly<Record<string, string>> | null | undefined, e: KeyEv, mac: boolean = IS_MAC): BindingId | null {
  const eff = effectiveBindings(saved);
  const loose = comboFromEvent(e, mac, false);
  const strict = comboFromEvent(e, mac, true);
  for (const b of BINDINGS) {
    const c = b.strict ? strict : loose;
    if (c && eff[b.id] && eff[b.id] === c) return b.id;
  }
  if (eff.split === SPLIT_DEF && strict === SPLIT_ALIAS) return "split";
  return null;
}

/** The global hotkeys (Settings → Shortcuts → Keyboard): show / hide Renviel
 *  and the window snapshot. */
export type HotkeyId = "toggle" | "capture";
/** their accelerators in effect on the page ("" or none = off) */
export type Hotkeys = Readonly<Partial<Record<HotkeyId, string | null | undefined>>>;
const HOTKEY_IDS: readonly HotkeyId[] = ["toggle", "capture"];

export type BindingProblem =
  | { kind: "bad" }
  | { kind: "reserved" }
  | { kind: "conflict"; with: BindingId }
  | { kind: "hotkey"; with: HotkeyId };

/** Why `combo` can't be `id`'s, null when it can ("" = off, always fine).
 *  ⌘\ counts as the split's while the split keeps its default. A global
 *  hotkey on those keys (`hotkeys`) holds them too: the system hands them to
 *  it before Renviel sees them (`hotkeyPresses`, the rule `hotkeyClash`
 *  applies the other way). */
export function bindingProblem(
  saved: Readonly<Record<string, string>> | null | undefined,
  id: BindingId,
  combo: string,
  hotkeys?: Hotkeys | null,
  mac: boolean = IS_MAC
): BindingProblem | null {
  if (combo === "") return null;
  if (!isCombo(combo)) return { kind: "bad" };
  if (RESERVED.has(combo)) return { kind: "reserved" };
  const eff = effectiveBindings(saved);
  const other = BINDINGS.find((b) => b.id !== id && eff[b.id] === combo);
  if (other) return { kind: "conflict", with: other.id };
  if (id !== "split" && combo === SPLIT_ALIAS && eff.split === SPLIT_DEF) return { kind: "conflict", with: "split" };
  const hk = HOTKEY_IDS.find((h) => hotkeyPresses(hotkeys?.[h], id, combo, mac));
  return hk ? { kind: "hotkey", with: hk } : null;
}

/** The combination of ours a global hotkey's accelerator presses
 *  ("CmdOrControl+Shift+K" → "Mod+Shift+K", Settings' `accelFromEvent`), null
 *  when it is none of ours (⌃ or ⊞ in it, a key ours never end on). */
export function comboFromAccel(accel: string, mac: boolean = IS_MAC): string | null {
  const parts = accel.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set(parts);
  if (!mods.has("CmdOrControl") || mods.has("Super") || (mac && mods.has("Control"))) return null;
  const k = /^[A-Z0-9]$/.test(key) ? key : CODE_KEY[key];
  if (!k) return null;
  return `Mod+${mods.has("Alt") ? "Alt+" : ""}${mods.has("Shift") ? "Shift+" : ""}${k}`;
}

/** Why a global hotkey (Settings → Shortcuts → Keyboard) can't be `accel`: it
 *  is registered with the system, which then takes the keys before the app,
 *  so one of the app's own shortcuts (`saved` = the keybindings in effect on
 *  the page) or a reserved combination would stop working in Renviel. */
export function hotkeyClash(saved: Readonly<Record<string, string>> | null | undefined, accel: string, mac: boolean = IS_MAC): BindingProblem | null {
  const combo = comboFromAccel(accel, mac);
  if (!combo) return null;
  if (RESERVED.has(combo)) return { kind: "reserved" };
  const eff = effectiveBindings(saved);
  const b = BINDINGS.find((x) => hotkeyPresses(accel, x.id, eff[x.id], mac));
  return b ? { kind: "conflict", with: b.id } : null;
}

/** Whether a global hotkey's accelerator presses keys the shortcut `id`
 *  answers on `combo` (its own, and ⌘\ for the split on its default). One
 *  rule for both directions: `hotkeyClash` (a hotkey recorded over the app's
 *  shortcuts) and `bindingProblem` (a shortcut recorded over a hotkey). */
export function hotkeyPresses(accel: string | null | undefined, id: BindingId, combo: string, mac: boolean = IS_MAC): boolean {
  if (!accel || !combo) return false;
  const c = comboFromAccel(accel, mac);
  return !!c && (c === combo || (id === "split" && combo === SPLIT_DEF && c === SPLIT_ALIAS));
}

/** Imported keybindings (already through `cleanBindings`) against the global
 *  hotkeys on the page: a file never sets those, so a binding it brings, or
 *  one it leaves on its default, may sit on keys the system hands to a hotkey
 *  first. Each such shortcut goes back to its default, or off when a hotkey or
 *  another shortcut holds that too; `moved` names them, in registry order. */
export function unclashBindings(
  bindings: Readonly<Record<string, string>> | null | undefined,
  hotkeys: Hotkeys | null | undefined,
  mac: boolean = IS_MAC
): { bindings: Record<string, string>; moved: BindingId[] } {
  const out: Record<string, string> = { ...(bindings ?? {}) };
  const moved: BindingId[] = [];
  const held = (id: BindingId, combo: string) => HOTKEY_IDS.some((h) => hotkeyPresses(hotkeys?.[h], id, combo, mac));
  for (const b of BINDINGS) {
    const eff = effectiveBindings(out);
    if (!held(b.id, eff[b.id])) continue;
    // (the split's default brings ⌘\ back with it: free only when no other has it)
    const taken = (c: string) => BINDINGS.some((x) => x.id !== b.id && eff[x.id] === c);
    const free = eff[b.id] !== b.def && !held(b.id, b.def) && !taken(b.def) && !(b.id === "split" && taken(SPLIT_ALIAS));
    if (free) delete out[b.id];
    else out[b.id] = "";
    moved.push(b.id);
  }
  return { bindings: out, moved };
}

/** What may be stored: known ids, "" or a well-formed combination that isn't
 *  reserved, the default left out (it follows the default), and never two
 *  shortcuts on one combination (the later one goes back to its default, or
 *  off when that default is taken too). Imports go through it. */
export function cleanBindings(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  const src = v as Record<string, unknown>;
  for (const b of BINDINGS) {
    const x = src[b.id];
    if (typeof x !== "string" || x === b.def) continue;
    if (x !== "" && (!isCombo(x) || RESERVED.has(x))) continue;
    out[b.id] = x;
  }
  // ⌘\ is the split's while it keeps its default: another goes back to its own
  if (!("split" in out)) for (const b of BINDINGS) if (b.id !== "split" && out[b.id] === SPLIT_ALIAS) delete out[b.id];
  // a combination used twice: the first keeps it
  const seen = new Set<string>();
  for (const b of BINDINGS) {
    let c = b.id in out ? out[b.id] : b.def;
    if (c && seen.has(c)) {
      // taken by an earlier one: back to its default, or off when that is taken too
      c = seen.has(b.def) ? "" : b.def;
      out[b.id] = c;
    }
    if (c) seen.add(c);
  }
  for (const b of BINDINGS) if (out[b.id] === b.def) delete out[b.id];
  return out;
}

/** ⌘K, ⌥⌘A, ⇧⌘P on macOS; Ctrl+K, Ctrl+Alt+A, Ctrl+Shift+P elsewhere; "" off */
export function comboLabel(combo: string, mac: boolean = IS_MAC): string {
  if (!combo) return "";
  const m = /^Mod\+(Alt\+)?(Shift\+)?(.)$/.exec(combo);
  if (!m) return combo;
  const [, alt, shift, key] = m;
  return mac ? `${alt ? "⌥" : ""}${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${alt ? "Alt+" : ""}${shift ? "Shift+" : ""}${key}`;
}

/** a shortcut's label as the app shows it now ("" when it is off) */
export const bindingLabel = (saved: Readonly<Record<string, string>> | null | undefined, id: BindingId, mac: boolean = IS_MAC): string =>
  comboLabel(effectiveBindings(saved)[id], mac);
