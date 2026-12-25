// Updates, as one small store the app draws from. An update that is waiting
// is a card at the bottom of the session list (UpdateCard, owner 2026-12-01:
// a picture with the version in it, a title, a line, Update and — when
// the release isn't required — Remind me later). Installing happens IN the
// card: its button fills from the left with the percent (no dialog). Turns
// that are running are asked about first (Update anyway / Install when they
// finish). An update an earlier run already saw installs by itself at the next
// launch, over the whole window (LaunchUpdate). After the install the window
// starts again with Renviel's mark (RelaunchCover, or LaunchUpdate's gathered
// dots for the launch install), and the new version offers its "What's new"
// (lib/whats-new-tour.ts). On Windows the installer ends the app inside
// `update_install`, which says so first (`update-restarting`), so the same
// cover shows there.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, onUpdateProgress, onUpdateRestarting, type UpdateInfo } from "../api";
import { currentLang } from "../i18n";

export type UpdatePhase =
  | "idle"
  /** turns are running: Update anyway, or install when they finish */
  | "ask"
  /** waiting for the running turns to finish, then it installs by itself */
  | "waiting"
  | "downloading"
  | "installing"
  | "restarting"
  /** installed while a turn ran: the restart waits for a click */
  | "installed"
  | "failed";

export interface UpdateState {
  /** the update the last check found, or null */
  info: UpdateInfo | null;
  phase: UpdatePhase;
  /** bytes downloaded / the download's size (null until the server says) */
  got: number;
  total: number | null;
  error: string | null;
  /** started by itself at launch: it runs over the whole window */
  auto: boolean;
  /** turns running when the person agreed to stop them */
  running: number;
  /** "Remind me later" was chosen for this version (for `SNOOZE_MS`) */
  snoozed: boolean;
}

const IDLE: UpdateState = { info: null, phase: "idle", got: 0, total: null, error: null, auto: false, running: 0, snoozed: false };
let state: UpdateState = IDLE;
/** the launch check ran (its doubled run in development installs nothing twice) */
let launchChecked = false;
let waitTimer: ReturnType<typeof setTimeout> | null = null;
const subs = new Set<() => void>();

function set(p: Partial<UpdateState>) {
  state = { ...state, ...p };
  subs.forEach((f) => f());
}

export function updateState(): UpdateState {
  return state;
}

export function useUpdate(): UpdateState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
    () => state
  );
}

// ---------------------------------------------------------------- storage

const SEEN = "renviel-update-seen";
const FAILED = "renviel-update-auto-failed";
/** update_install's refusal on macOS: another account owns the installed app
 *  and this one isn't an administrator (main.rs UPDATE_NEEDS_OWNER). The
 *  check says so first (`info.needs_owner`), so it is rarely seen */
export const UPDATE_NEEDS_OWNER = "update-needs-owner";
/** its other refusal on macOS: this copy runs from the disk image or another
 *  read-only place (main.rs UPDATE_NEEDS_MOVE; the check says `info.needs_move`) */
export const UPDATE_NEEDS_MOVE = "update-needs-move";
/** {version, until}: "Remind me later" hides the card for a day */
const SNOOZE = "renviel-update-snoozed";
/** {from, to}: written just before the relaunch, read by the new version */
const UPDATED = "renviel-updated";
/** sessionStorage: set by this process's first launch check, so a reloaded
 *  webview (crash recovery, a reload) isn't taken for a new launch. */
const LAUNCHED = "renviel-update-launched";
/** how long "Remind me later" hides the card */
export const SNOOZE_MS = 24 * 60 * 60 * 1000;
/** how often "Install when they finish" looks at the running turns */
const WAIT_POLL_MS = 3000;
/** while Renviel stays open: a check this often, and one when the window
 *  comes back after this long (App) */
export const UPDATE_EVERY_MS = 30 * 60 * 1000;
export const UPDATE_ON_RETURN_MS = 15 * 60 * 1000;
/** the mark draws itself before the window goes (RelaunchCover, or
 *  LaunchUpdate's dots gathering for the launch install). Windows' installer
 *  ends the app itself: main.rs UPDATE_RELAUNCH_MS waits as long after
 *  `update-restarting` before it runs. */
export const RELAUNCH_MS = 1400;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v);
  } catch {
    /* storage off: the update just waits for a click */
  }
}
function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeSession(key: string, v: string) {
  try {
    sessionStorage.setItem(key, v);
  } catch {
    /* storage off: every load counts as a launch, the running check still holds */
  }
}
function readJson<T>(key: string): T | null {
  const s = read(key);
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- deciding

/** Nothing this copy, or this account, can install: the card's line says what to do. */
export function updateBlocked(info: UpdateInfo): boolean {
  return !!info.needs_owner || !!info.needs_move;
}

/** Install at launch without asking? Only when an earlier run already saw an
 *  update waiting (the person closed Renviel with it there), and not a
 *  version whose automatic install failed before (no loop of failing
 *  restarts: that one waits for a click). */
export function autoInstallDue(found: UpdateInfo, seenBefore: string | null, failedBefore: string | null): boolean {
  return seenBefore !== null && failedBefore !== found.version && !updateBlocked(found);
}

/** Is the card hidden by "Remind me later" for this version, at `now`? A
 *  newer version than the one snoozed shows again. */
export function snoozedFor(info: UpdateInfo | null, now = Date.now()): boolean {
  if (!info || info.required) return false;
  const s = readJson<{ version: string; until: number }>(SNOOZE);
  return !!s && s.version === info.version && now < s.until;
}

/** An install is under way: auto-continue and scheduled runs wait instead of
 *  starting a turn the restart would kill. "waiting" counts too: it installs
 *  the moment the running turns finish, so no new one should start. */
export function updateBusy(): boolean {
  return (
    state.phase === "waiting" || state.phase === "downloading" || state.phase === "installing" || state.phase === "restarting"
  );
}

/** How far the button's fill is, 0–1: the download is most of it, then the
 *  install, then the restart. A download whose size the server doesn't say
 *  still moves: it nears 0.9 as the bytes come (half-way at ~14 MB). */
export function updateProgress(phase: UpdatePhase, got: number, total: number | null): number {
  if (phase === "installing") return 0.94;
  if (phase === "restarting" || phase === "installed") return 1;
  if (phase !== "downloading") return 0;
  if (total) return Math.min(0.9, (got / total) * 0.9);
  return Math.max(0.02, 0.9 * (1 - Math.exp(-got / 20e6)));
}

// The fill climbs; it doesn't jump (2026-12-02: the button's fill went
// from empty to full in one step). A fast connection brings the whole
// update in well under a second, and the progress events arrive in a burst, so
// what the button shows runs after the real value at a bounded pace, and the
// install waits until the fill has had time to get there.

/** how fast the shown fill may climb, per second (0 → 0.9 in ~1.6 s) */
export const FILL_PER_S = 0.55;
/** the download's part of the fill takes at least this long to show */
export const MIN_FILL_MS = 1800;

/** one step of the shown fill toward the real one: up at FILL_PER_S at most,
 *  down (a new install) at once */
export function easeFill(shown: number, target: number, dtMs: number): number {
  if (target <= shown) return target;
  return Math.min(target, shown + (FILL_PER_S * dtMs) / 1000);
}

/** The fill to draw for `target`, eased frame by frame (at once under
 *  reduced motion). ONE loop runs while the fill is behind and reads the
 *  latest target from a ref: restarting it on every progress event (they
 *  come several per frame) reset its clock each time, and the fill crawled
 *  far behind the download. */
export function useEasedFill(target: number, still = false): number {
  const [shown, setShown] = useState(target);
  const cur = useRef(target);
  const want = useRef(target);
  const raf = useRef(0);
  const last = useRef(0);
  want.current = target;
  useEffect(() => {
    if (still || target <= cur.current) {
      // down (a new install) or no motion: at once
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
      cur.current = target;
      setShown(target);
      return;
    }
    if (raf.current) return; // the running loop picks the new target up
    last.current = performance.now();
    const step = (now: number) => {
      cur.current = easeFill(cur.current, want.current, now - last.current);
      last.current = now;
      setShown(cur.current);
      raf.current = cur.current < want.current ? requestAnimationFrame(step) : 0;
    };
    raf.current = requestAnimationFrame(step);
  }, [target, still]);
  // the loop stops with the button
  useEffect(
    () => () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
    },
    []
  );
  return shown;
}

/** What a check found. `atLaunch`: the first check of this run, which may
 *  install by itself. Returns whether an automatic install is due; it starts
 *  only once `running_turns` says nothing runs (else the card waits). */
export function updateFound(found: UpdateInfo | null, atLaunch: boolean): boolean {
  if (!found) {
    write(SEEN, null);
    write(FAILED, null);
    write(SNOOZE, null);
    if (state.phase === "idle") set({ info: null, snoozed: false });
    return false;
  }
  // only the run's first launch check decides, reading what EARLIER runs left
  // before writing its own (React runs effects twice in development)
  const first = atLaunch && !launchChecked;
  const reloaded = first && readSession(LAUNCHED) !== null;
  if (first) writeSession(LAUNCHED, "1");
  const auto = first && !reloaded && autoInstallDue(found, read(SEEN), read(FAILED));
  if (atLaunch) launchChecked = true;
  write(SEEN, found.version);
  if (state.phase !== "idle" && state.phase !== "failed") return false;
  set({ info: found, snoozed: snoozedFor(found) });
  if (!auto) return false;
  // a turn may already run (auto-continue, a missed scheduled run, turns a
  // reloaded window resynced): then the card waits for a click
  void api
    .runningTurns()
    .then((r) => {
      if (r.length === 0 && state.phase === "idle" && state.info?.version === found.version) void startInstall(true);
    })
    .catch(() => {});
  return true;
}

// ---------------------------------------------------------------- the card's buttons

/** "Update": asks first while turns run, else installs. A failed install is
 *  tried again the same way. */
export async function pressUpdate(): Promise<void> {
  if (!state.info || updateBlocked(state.info)) return;
  if (state.phase === "installed") return void restartToFinish();
  if (state.phase !== "idle" && state.phase !== "failed") return;
  const n = await api.runningTurns().then(
    (r) => r.length,
    () => 0
  );
  if (n > 0) return set({ phase: "ask", running: n, error: null, auto: false });
  void startInstall(false);
}

/** "Update anyway": the turns it named stop */
export function updateAnyway() {
  if (state.phase === "ask") void startInstall(false, state.running);
}

/** "Install when they finish": looks again every few seconds and installs
 *  once nothing runs (Renviel starts no turn of its own meanwhile: `updateBusy`) */
export function installAfterTurns() {
  if (state.phase !== "ask") return;
  set({ phase: "waiting" });
  const look = () => {
    waitTimer = null;
    if (state.phase !== "waiting") return;
    void api
      .runningTurns()
      .then(
        (r) => r.length,
        () => 0
      )
      .then((n) => {
        if (state.phase !== "waiting") return;
        if (n === 0) void startInstall(false);
        else waitTimer = setTimeout(look, WAIT_POLL_MS);
      });
  };
  waitTimer = setTimeout(look, WAIT_POLL_MS);
}

/** "Remind me later": the card goes for a day (or until a newer version);
 *  the update still installs by itself at the next launch */
export function remindLater() {
  if (!state.info || state.info.required) return;
  if (state.phase !== "idle" && state.phase !== "failed" && state.phase !== "ask") return;
  write(SNOOZE, JSON.stringify({ version: state.info.version, until: Date.now() + SNOOZE_MS }));
  set({ snoozed: true, phase: "idle", error: null });
}

/** the snooze is over (a timer in App looks now and then) */
export function wakeSnooze() {
  if (state.snoozed && !snoozedFor(state.info)) set({ snoozed: false });
}

/** leave the launch install's screen after a failure: the card takes over */
export function dismissFailure() {
  if (state.phase === "failed") set({ phase: "idle", auto: false, error: null });
}

// ---------------------------------------------------------------- installing

/** download → install → restart, the card's button (or the launch screen)
 *  showing how far it is. `agreed`: turns the person agreed to stop. */
export async function startInstall(auto = false, agreed = 0): Promise<boolean> {
  if (!state.info) return false;
  if (waitTimer) clearTimeout(waitTimer);
  waitTimer = null;
  set({ phase: "downloading", got: 0, total: null, error: null, auto, running: agreed });
  const t0 = Date.now();
  const un = await onUpdateProgress(({ got, total }) => set({ got, total }));
  // Windows: the installer is about to end this process inside
  // `update_install` (main.rs waits RELAUNCH_MS first): the window goes quiet
  // with the mark as on macOS, instead of vanishing with the button half full
  const unRestarting = await onUpdateRestarting(() => {
    if (state.phase === "downloading" || state.phase === "installing") markRestarting();
  });
  // the new version opens its What's new from this. Written BEFORE the
  // install: on Windows the installer ends this process inside
  // `update_install`, so nothing after it runs. A record
  // left by a failed install is harmless: `justUpdated` drops one whose `to`
  // isn't the running version.
  const info = state.info;
  write(UPDATED, JSON.stringify({ from: info.current_version, to: info.version }));
  // and its notes in the person's language, read while it downloads: the new
  // version opens What's new with them at once instead of waiting for GitHub
  // on launch (owner, 2026-12-07)
  keepNotes(info.version);
  try {
    await api.updateInstall();
    // a download faster than the fill: the button gets there first
    set({ got: 1, total: 1 });
    const left = MIN_FILL_MS - (Date.now() - t0);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
    set({ phase: "installing" });
    write(FAILED, null);
    // a beat so the full button is seen before the window goes
    await new Promise((r) => setTimeout(r, 600));
    // a turn that started meanwhile, which nobody agreed to stop: the restart
    // waits for the person, on the card
    const now = await api.runningTurns().then(
      (r) => r.length,
      () => 0
    );
    if (now > agreed) {
      // the card takes it (Restart now), so its restart gets RelaunchCover
      set({ phase: "installed", auto: false });
      return true;
    }
    return await restart();
  } catch (e) {
    write(UPDATED, null);
    if (auto) write(FAILED, state.info.version);
    // Windows: `update-restarting` may have come first and cleared it; the
    // update still waits, as an earlier run's sighting
    if (read(SEEN) === null) write(SEEN, state.info.version);
    set({ phase: "failed", error: String(e) });
    return false;
  } finally {
    un();
    unRestarting();
  }
}

/** The restart's part before the window goes, shared by `restart` and
 *  Windows' `update-restarting`: the cover (phase "restarting"), what this
 *  run remembered cleared, the record the new version reads rewritten. */
function markRestarting() {
  const info = state.info;
  set({ phase: "restarting" });
  write(SEEN, null);
  write(FAILED, null);
  write(SNOOZE, null);
  // the new version reads this and offers its What's new; the notes
  // `keepNotes` added while it downloaded stay (this write once dropped them
  // on macOS, where the install returns before it)
  if (info) {
    const prev = readJson<Updated>(UPDATED);
    const notes = prev?.to === info.version ? prev.notes : undefined;
    write(UPDATED, JSON.stringify({ from: info.current_version, to: info.version, ...(notes ? { notes } : {}) }));
  }
}

async function restart(): Promise<boolean> {
  markRestarting();
  // the mark draws itself over the window first (RelaunchCover)
  await new Promise((r) => setTimeout(r, RELAUNCH_MS));
  try {
    // not the process plugin's relaunch: that one starts the new version in
    // the background on macOS, behind whatever is in front (main.rs
    // update_relaunch)
    await api.updateRelaunch();
    return true;
  } catch (e) {
    write(UPDATED, null);
    // Restart now on the card, which gets RelaunchCover then
    set({ phase: "installed", error: String(e), auto: false });
    return false;
  }
}

/** the card's "Restart now" for an update installed while a turn ran */
export async function restartToFinish(): Promise<boolean> {
  if (state.phase !== "installed") return false;
  return restart();
}

/** Settings → About's "Check now": the update shows (also if it was snoozed) */
export function showUpdate(info: UpdateInfo) {
  write(SEEN, info.version);
  write(SNOOZE, null);
  if (state.phase === "idle" || state.phase === "failed") set({ info, snoozed: false });
}

// ---------------------------------------------------------------- after the update

/** what `startInstall` keeps for the new version: where it came from, and
 *  its release notes once they were read (all languages' blocks dropped but
 *  the one the person reads in) */
export interface Updated {
  from: string;
  to: string;
  notes?: string;
}

/** the version's release notes, in the app's language, added to the record
 *  the new version opens What's new from — if they come before the restart
 *  (a failed read just leaves them out: What's new then reads them itself) */
function keepNotes(version: string) {
  const bare = (x: string) => x.replace(/^v/, "");
  // never in the install's way: a throw here would stop the update
  Promise.resolve()
    .then(() => api.whatsNew(currentLang()))
    .then((list) => {
      const notes = list.find((r) => bare(r.version) === bare(version))?.notes?.trim();
      const u = readJson<Updated>(UPDATED);
      if (notes && u && u.to === version) write(UPDATED, JSON.stringify({ ...u, notes }));
    })
    .catch(() => {});
}

/** The update that brought this version, once: {from, to, notes?} when the
 *  previous run installed `current` (written by `startInstall`), else null.
 *  Reading it clears it unless `keep`. */
export function justUpdated(current: string, keep = false): Updated | null {
  const u = readJson<Updated>(UPDATED);
  if (!u || u.to !== current) {
    if (u && !keep) write(UPDATED, null);
    return null;
  }
  if (!keep) write(UPDATED, null);
  return u;
}

/** tests only */
export function resetUpdateForTests() {
  state = IDLE;
  launchChecked = false;
  if (waitTimer) clearTimeout(waitTimer);
  waitTimer = null;
  subs.forEach((f) => f());
}
