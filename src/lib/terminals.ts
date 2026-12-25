import { select, toggleSplit, withNew, without } from "./term-split";
import { useSyncExternalStore } from "react";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { api, onTermExit, onTermOutput, termErrorText } from "../api";
import type { Profile, Provider, ToolPaths } from "../api";
import { tt } from "../i18n";
import { parseRgb } from "./appearance";
import { SIGN_IN_UNAVAILABLE } from "../providers";
import { providerAccountName } from "./account-name";

// Shells per session, kept outside React: the terminal panel can move
// between docks (right, bottom, a floating window) and every move remounts
// it — a shell tied to the component restarted each time and lost its
// output. The shell runs on a real pseudo-terminal (main.rs term_start) and
// is drawn by xterm.js; its Terminal and host element live here too, and a
// mounted panel only borrows the host (`attachTerminal`). A shell lives
// until the session is deleted, its Restart button is pressed, or it is
// the oldest one past MAX_LIVE. xterm (≈300 kB) loads with the first shell.

export type TermState = { dead: boolean; workdir: string };

/** A terminal that runs an ACCOUNT's own CLI instead of the login shell
 *  (main.rs term_start with a profile id): whose it is, for its tab. */
export type AccountTerm = { profileId: string; provider: Provider; label: string; account_hint?: string | null };
const accounts = new Map<string, AccountTerm>();
/** the account a terminal belongs to; null = a plain shell */
export const terminalAccount = (id: string): AccountTerm | null => accounts.get(id) ?? null;

/** A terminal that runs a CUSTOM CLI (Settings → Custom CLIs; custom_cli.rs):
 *  its entry's id and the name its tab shows. */
export type CustomTerm = { cliId: string; name: string };
const customs = new Map<string, CustomTerm>();
export const terminalCustom = (id: string): CustomTerm | null => customs.get(id) ?? null;

/** The accounts whose own CLI the terminal's "+" menu offers: signed in, the
 *  CLI installed, and a sign-in this OS can make. */
export function terminalAccounts(profiles: Profile[], tools: ToolPaths): Profile[] {
  // (Antigravity's agent speaks ACP only: it has no terminal interface)
  return profiles.filter(
    (p) => !!p.account_hint && !!tools[p.provider] && !SIGN_IN_UNAVAILABLE[p.provider] && p.provider !== "antigravity",
  );
}

/** "Codex · Work" — an account terminal's tab and menu entry */
/** with the accounts it is shown among, so two accounts on one sign-in read apart */
export const accountTermLabel = (
  a: { provider: Provider; label: string; account_hint?: string | null },
  all?: readonly { provider: Provider; label: string; account_hint?: string | null }[]
) => providerAccountName(a, all);

const MAX_LIVE = 8;

type Rec = {
  workdir: string;
  dead: boolean;
  /** xterm draws into this; a mounted panel adopts it */
  host: HTMLDivElement;
  term: Terminal | null;
  fit: FitAddon | null;
  /** output that arrived before xterm was ready */
  early: string[];
  /** the size the pty was last told */
  size: { cols: number; rows: number } | null;
  /** this view's current term_start — events of an earlier run are dropped */
  run: number;
  /** the account whose CLI runs here (null = the login shell) */
  profileId: string | null;
  /** the custom CLI that runs here (null = none) */
  customId: string | null;
  view: TermState;
  /** typed once the shell is up (a quick action's command) */
  pending: string[];
  flush: ReturnType<typeof setTimeout> | null;
};

const recs = new Map<string, Rec>();
const used = new Map<string, number>();
const subs = new Map<string, Set<() => void>>();
let listening = false;
let runs = 0;

function notify(id: string) {
  const r = recs.get(id);
  if (r) r.view = { dead: r.dead, workdir: r.workdir };
  subs.get(id)?.forEach((f) => f());
}

function write(r: Rec, data: string) {
  if (r.term) r.term.write(data);
  else r.early.push(data);
}

/** The terminal's colours from the theme tokens (a panel surface) and the
 *  code theme's ANSI colours (`--term-*`, Settings → Appearance; none set =
 *  xterm's own). */
function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
  const ansi = (n: string) => css.getPropertyValue(`--term-${n}`).trim() || undefined;
  const ring = parseRgb(css.getPropertyValue("--ring")) ?? [73, 176, 255];
  const colors = {
    red: ansi("red"),
    green: ansi("green"),
    yellow: ansi("yellow"),
    blue: ansi("blue"),
    magenta: ansi("magenta"),
    cyan: ansi("cyan"),
  };
  return {
    background: v("--background", "#101011"),
    foreground: v("--foreground", "#e2e4ec"),
    cursor: v("--foreground", "#e2e4ec"),
    cursorAccent: v("--background", "#101011"),
    selectionBackground: `rgba(${ring[0]}, ${ring[1]}, ${ring[2]}, 0.3)`,
    ...colors,
    brightRed: colors.red,
    brightGreen: colors.green,
    brightYellow: colors.yellow,
    brightBlue: colors.blue,
    brightMagenta: colors.magenta,
    brightCyan: colors.cyan,
  };
}

const monoFont = () => getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace";

function listen() {
  if (listening) return;
  listening = true;
  void onTermOutput((p) => {
    const r = recs.get(p.id);
    if (r && p.run === r.run) {
      write(r, p.data);
      // the prompt is drawing: type once the shell has been quiet a moment
      // (typed ahead, the tty would echo it before the prompt)
      if (r.pending.length) flushLater(p.id, r, 250);
    }
  });
  void onTermExit(({ id, run }) => {
    const r = recs.get(id);
    if (!r || r.dead || run !== r.run) return;
    r.dead = true;
    write(r, `\r\n\x1b[2m${tt("panel.term.stopped")}\x1b[0m\r\n`);
    notify(id);
  });
  // light / dark and Settings → Appearance (inline variables on <html>): the open terminals follow
  new MutationObserver(() => {
    const t = theme();
    const font = monoFont();
    recs.forEach((r, id) => {
      if (!r.term) return;
      r.term.options.theme = t;
      if (r.term.options.fontFamily !== font) {
        r.term.options.fontFamily = font;
        resizeTerminal(id); // another font, another cell grid
      }
    });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
}

async function createTerm(id: string, r: Rec) {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
  await import("@xterm/xterm/css/xterm.css");
  if (recs.get(id) !== r) return; // stopped while loading
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: monoFont(),
    fontSize: 12,
    lineHeight: 1.2,
    scrollback: 5000,
    macOptionIsMeta: true,
    theme: theme(),
    // xterm's own ANSI colours are a dark palette: on the light panel white,
    // bright white and the bright yellows / greens were 1–2:1, and black on the
    // dark one 1.5:1. xterm moves any foreground that falls short
    minimumContrastRatio: 4.5,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(r.host);
  term.onData((d) => {
    if (!r.dead) api.termInput(id, d).catch(() => {});
  });
  r.term = term;
  r.fit = fit;
  for (const d of r.early.splice(0)) term.write(d);
  const dims = fitNow(r);
  start(id, r, dims);
}

function start(id: string, r: Rec, dims: { cols: number; rows: number } | null) {
  r.size = dims;
  r.run = ++runs;
  api
    .termStart(id, r.workdir, r.run, dims?.cols, dims?.rows, r.profileId, r.customId)
    // a shell that prints no prompt still gets its command
    .then(() => r.pending.length && flushLater(id, r, 3000))
    .catch((e) => {
      r.dead = true;
      write(r, `${tt("panel.term.failed", { error: termErrorText(e) })}\r\n`);
      notify(id);
    });
}

function flushLater(id: string, r: Rec, ms: number) {
  if (r.flush) clearTimeout(r.flush);
  r.flush = setTimeout(() => {
    r.flush = null;
    if (recs.get(id) !== r || r.dead || !r.pending.length) return;
    api.termInput(id, r.pending.splice(0).join("")).catch(() => {});
  }, ms);
}

/** Fits the terminal to its host; the new size, or null while it has none
 *  (a hidden tab, a collapsed dock). */
function fitNow(r: Rec): { cols: number; rows: number } | null {
  if (!r.term || !r.fit || !r.host.isConnected || r.host.clientWidth === 0 || r.host.clientHeight === 0) return null;
  try {
    r.fit.fit();
  } catch {
    return null;
  }
  return { cols: r.term.cols, rows: r.term.rows };
}

/** Starts the session's shell in `workdir` unless it already runs there
 *  (a new folder restarts it). */
export function ensureTerminal(id: string, workdir: string): void {
  listen();
  used.set(id, Date.now());
  const cur = recs.get(id);
  if (cur && cur.workdir === workdir) return;
  // another folder restarts it — as the same account, and as the same tab: only
  // the shell goes (stopTerminal would also take the tab out of the session's
  // list, leaving the new shell in no list, unseen and never stopped)
  const who = accounts.get(id);
  const custom = customs.get(id);
  if (cur) teardown(id);
  if (who) accounts.set(id, who);
  if (custom) customs.set(id, custom);
  const host = document.createElement("div");
  host.className = "h-full w-full";
  const r: Rec = {
    workdir,
    dead: false,
    host,
    term: null,
    fit: null,
    early: [],
    size: null,
    run: 0,
    profileId: accounts.get(id)?.profileId ?? null,
    customId: customs.get(id)?.cliId ?? null,
    view: { dead: false, workdir },
    pending: [],
    flush: null,
  };
  recs.set(id, r);
  notify(id);
  void createTerm(id, r);
  // the oldest shells go past the cap
  const others = [...recs.keys()].filter((k) => k !== id).sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0));
  while (others.length + 1 > MAX_LIVE) stopTerminal(others.shift()!);
}

/** Puts the session's terminal into `container` (the mounted panel); the
 *  returned function takes it out again without ending the shell. */
export function attachTerminal(id: string, workdir: string, container: HTMLElement): () => void {
  ensureTerminal(id, workdir);
  const r = recs.get(id)!;
  container.appendChild(r.host);
  resizeTerminal(id);
  return () => {
    if (r.host.parentElement === container) container.removeChild(r.host);
  };
}

/** After the panel changed size: refit, and tell the pty when the cell
 *  grid did change (full-screen programs redraw on it). */
export function resizeTerminal(id: string): void {
  const r = recs.get(id);
  if (!r) return;
  const dims = fitNow(r);
  if (!dims || r.dead || (r.size && r.size.cols === dims.cols && r.size.rows === dims.rows)) return;
  r.size = dims;
  api.termResize(id, dims.cols, dims.rows).catch(() => {});
}

export function focusTerminal(id: string): void {
  recs.get(id)?.term?.focus();
}

/** Ends the shell and drops its view; the tab stays in its session's list. */
function teardown(id: string): void {
  const r = recs.get(id);
  if (!r) return;
  if (r.flush) clearTimeout(r.flush);
  void api.termStop(id).catch(() => {});
  recs.delete(id);
  used.delete(id);
  accounts.delete(id);
  customs.delete(id);
  r.term?.dispose();
  r.host.remove();
  subs.get(id)?.forEach((f) => f());
}

export function stopTerminal(id: string): void {
  teardown(id);
  // out of its session's list too (closed, or the oldest past MAX_LIVE)
  const sid = sessionOf(id);
  const l = lists.get(sid);
  if (l?.ids.includes(id)) setList(sid, without(l, id));
}

/** A fresh shell in the same view (scrollback cleared). */
export function restartTerminal(id: string, workdir: string): void {
  const r = recs.get(id);
  if (!r || r.workdir !== workdir || !r.term) {
    // the same tab, a new shell (as the same account / custom CLI)
    const who = accounts.get(id);
    const custom = customs.get(id);
    teardown(id);
    if (who) accounts.set(id, who);
    if (custom) customs.set(id, custom);
    ensureTerminal(id, workdir);
    return;
  }
  void api.termStop(id).catch(() => {});
  r.dead = false;
  r.term.reset();
  notify(id);
  start(id, r, fitNow(r) ?? r.size);
}

export function clearTerminal(id: string): void {
  recs.get(id)?.term?.clear();
}

const EMPTY: TermState = { dead: false, workdir: "" };

/** The session's shell state (running / ended), re-rendering on change. */
export function useTerminal(id: string): TermState {
  return useSyncExternalStore(
    (cb) => {
      let s = subs.get(id);
      if (!s) subs.set(id, (s = new Set()));
      s.add(cb);
      return () => {
        s!.delete(cb);
      };
    },
    () => recs.get(id)?.view ?? EMPTY,
  );
}

/* ------------------------------------------------- several shells a session */
// A session can run several shells (the panel's + and trash). Their ids are
// `<session>#<n>`; the list, the one on screen and the next number live
// here, like the shells themselves.

export type SessionTerms = {
  ids: string[];
  active: string | null;
  /** two shells side by side (lib/term-split.ts), or null for one */
  pair: [string, string] | null;
  next: number;
  /** a shell was ever opened: after the user closed them all the panel
   *  stays empty instead of starting a new one by itself */
  opened: boolean;
};

const lists = new Map<string, SessionTerms>();
const listSubs = new Map<string, Set<() => void>>();
const NO_TERMS: SessionTerms = { ids: [], active: null, pair: null, next: 1, opened: false };

const sessionOf = (id: string) => (id.includes("#") ? id.slice(0, id.lastIndexOf("#")) : id);

/** The shell's number in its session ("2" for `<session>#2`). */
export const terminalNumber = (id: string) => id.slice(id.lastIndexOf("#") + 1);

function setList(sid: string, l: SessionTerms) {
  lists.set(sid, l);
  listSubs.get(sid)?.forEach((f) => f());
}

/** Opens another shell in the session's folder and shows it — or, with an
 *  `account`, that account's own CLI (its interactive UI) in the folder, or
 *  with a `custom` one, that entry's program. */
export function newTerminal(sid: string, workdir: string, account?: AccountTerm, custom?: CustomTerm): string {
  const l = lists.get(sid) ?? NO_TERMS;
  const id = `${sid}#${l.next}`;
  // before the list changes: the tab reads it
  if (account) accounts.set(id, account);
  if (custom) customs.set(id, custom);
  setList(sid, { ...withNew(l, id), next: l.next + 1, opened: true });
  ensureTerminal(id, workdir);
  return id;
}

/** The split button: a new shell beside the active one, or the split closed
 *  (both shells keep running; the second stays as a tab). */
export function splitTerminal(sid: string, workdir: string): string | null {
  const l = lists.get(sid) ?? NO_TERMS;
  if (l.pair) {
    setList(sid, toggleSplit(l, ""));
    return null;
  }
  const id = `${sid}#${l.next}`;
  setList(sid, { ...toggleSplit(l, id), next: l.next + 1, opened: true });
  ensureTerminal(id, workdir);
  return id;
}

/** Opens another shell and types `command` into it once the shell is up
 *  (a quick action) — it runs and stays in the history like a typed one. */
export function runInNewTerminal(sid: string, workdir: string, command: string): string {
  const id = newTerminal(sid, workdir);
  recs.get(id)?.pending.push(`${command}\r`);
  return id;
}

/** The panel's first showing opens a shell — once per session. */
export function openFirstTerminal(sid: string, workdir: string): void {
  if (!lists.get(sid)?.opened) newTerminal(sid, workdir);
}

export function selectTerminal(sid: string, id: string): void {
  const l = lists.get(sid);
  if (l) {
    const next = select(l, id);
    if (next !== l) setList(sid, next);
  }
}

/** Ends one shell (and what runs in it) and drops it from the list. */
export function closeTerminal(id: string): void {
  stopTerminal(id);
}

/** Session deleted: every shell it had. */
export function stopSessionTerminals(sid: string): void {
  for (const id of lists.get(sid)?.ids ?? []) stopTerminal(id);
  lists.delete(sid);
  listSubs.get(sid)?.forEach((f) => f());
}

/** The session's shells and the one on screen. */
export function useSessionTerminals(sid: string): SessionTerms {
  return useSyncExternalStore(
    (cb) => {
      let s = listSubs.get(sid);
      if (!s) listSubs.set(sid, (s = new Set()));
      s.add(cb);
      return () => {
        s!.delete(cb);
      };
    },
    () => lists.get(sid) ?? NO_TERMS,
  );
}
