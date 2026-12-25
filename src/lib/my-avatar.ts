// The person's own avatar (owner, 2026-11-30: the same kind as the other
// avatars, with a logic of its own). It is drawn like the
// suggestion agents (lib/agents.ts: one of the eight shapes, a colour, two
// eyes; AgentAvatar.tsx moves it) but it is the person's, separate from them:
// one face, a name and a look they choose, at the bottom of the rail.
//
// How it works:
//  - its motion IS the state of all sessions, no badge of its own: the
//    loudest one wins, in the attention ladder's order (a question or an
//    approval → waits with you; a failed turn → error; a turn running →
//    thinks before the first tool, then works; a reply nobody read → done;
//    else idle, eyes on the cursor);
//  - a turn that starts is acknowledged first (a short "think" and a hop),
//    then it gets to work;
//  - pointing at it lists what each session is doing (`summarize`), a click
//    goes to the loudest;
//  - it is the app's one voice (owner, 2026-12-02): an optional suggestion
//    is spoken by it
//    (components/Suggestion.tsx);
//  - a wait that runs past five minutes gets a nudge (`NUDGE_MS`). Until
//    2026-12-02 it learned the hours turns start in and how quickly the person
//    answers, to time that nudge; a fixed line does the job, so it no
//    longer learns (the old record,
//    `renviel-my-avatar-memory`, is dropped on start).
// It never sends, switches or answers anything on its own.
import { SHAPE_ORDER, type AgentShape } from "./agents";
import { ATTENTION_ORDER, IDLE, attentionRank, type Attention, type AttentionState } from "./attention";

/** the faces' states (AgentAvatar `AgentState`) */
export type FaceState = "idle" | "think" | "work" | "wait" | "done" | "error";

export interface MyLook {
  /** shown at the bottom of the rail */
  on: boolean;
  name: string;
  shape: AgentShape;
  /** HSL hue, 0–359 (kept at sat 0, so the picker remembers it) */
  hue: number;
  /** HSL saturation, 0–100; 0 = grey. The theme sets the lightness
   *  (lib/agents.ts fillL), so a colour reads on both themes. */
  sat: number;
  /** no motion at all (reduced motion stops it anyway) */
  still: boolean;
}

/** the shapes in the picker's order (lib/agents.ts SHAPE_ORDER: sixteen) */
export const MY_SHAPES: readonly AgentShape[] = SHAPE_ORDER;

export interface Swatch {
  hue: number;
  sat: number;
  /** its name: `myav.color.<key>` */
  key: string;
}
/** The palette (owner, 2026-12-02): the twelve bright hues it always had, six
 *  quiet tones and grey; any other colour comes from Custom. */
export const MY_PALETTE: readonly Swatch[] = [
  { hue: 8, sat: 80, key: "coral" },
  { hue: 28, sat: 80, key: "orange" },
  { hue: 46, sat: 80, key: "amber" },
  { hue: 72, sat: 80, key: "lime" },
  { hue: 128, sat: 80, key: "green" },
  { hue: 160, sat: 80, key: "mint" },
  { hue: 190, sat: 80, key: "cyan" },
  { hue: 215, sat: 80, key: "blue" },
  { hue: 242, sat: 80, key: "indigo" },
  { hue: 268, sat: 80, key: "violet" },
  { hue: 290, sat: 80, key: "orchid" },
  { hue: 330, sat: 80, key: "pink" },
  { hue: 355, sat: 26, key: "rosewood" },
  { hue: 30, sat: 36, key: "sand" },
  { hue: 65, sat: 28, key: "olive" },
  { hue: 155, sat: 24, key: "sage" },
  { hue: 210, sat: 36, key: "slate" },
  { hue: 268, sat: 26, key: "lavender" },
  { hue: 0, sat: 0, key: "grey" },
];
/** the swatch a colour is, if any (every grey is the grey one) */
export const swatchOf = (c: Pick<MyLook, "hue" | "sat">): Swatch | undefined =>
  MY_PALETTE.find((w) => (w.sat === 0 && c.sat === 0) || (w.hue === c.hue && w.sat === c.sat));

/** a hue's name, for a slider's spoken value (`myav.hueName.<band>`) */
export function hueBand(h: number): string {
  const B: [number, string][] = [
    [14, "red"],
    [40, "orange"],
    [60, "amber"],
    [95, "lime"],
    [145, "green"],
    [175, "mint"],
    [200, "cyan"],
    [230, "blue"],
    [255, "indigo"],
    [280, "violet"],
    [310, "orchid"],
    [344, "pink"],
  ];
  return B.find(([to]) => h <= to)?.[1] ?? "red";
}
/** a saturation's word (`myav.satName.<band>`) */
export const satBand = (s: number) => (s === 0 ? "grey" : s < 40 ? "quiet" : s < 70 ? "soft" : "bright");

export const DEFAULT_NAME = "Lio";
export const DEFAULT_LOOK: MyLook = { on: true, name: DEFAULT_NAME, shape: "squircle", hue: 160, sat: 80, still: false };

/** the face as AgentAvatar takes it */
export const faceOf = (l: Pick<MyLook, "shape" | "hue" | "sat">) => ({ shape: l.shape, hue: l.hue, sat: l.sat });

/** A stored colour, cleaned. Before 2026-12-02 a look kept only a hue from
 *  twelve (saturation 80) or -1 for grey; each lands on its own swatch. */
export function cleanColour(rawHue: unknown, rawSat: unknown): { hue: number; sat: number } {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const h = num(rawHue);
  if (h === -1 && rawSat === undefined) return { hue: 0, sat: 0 };
  if (h === null) return { hue: DEFAULT_LOOK.hue, sat: DEFAULT_LOOK.sat };
  const hue = ((Math.round(h) % 360) + 360) % 360;
  const s = num(rawSat);
  return { hue, sat: s === null ? 80 : Math.min(100, Math.max(0, Math.round(s))) };
}

export function cleanLook(raw: unknown): MyLook {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<MyLook>;
  const d = DEFAULT_LOOK;
  return {
    on: typeof r.on === "boolean" ? r.on : d.on,
    name: typeof r.name === "string" ? r.name.trim().slice(0, 24) : d.name,
    shape: MY_SHAPES.includes(r.shape as AgentShape) ? (r.shape as AgentShape) : d.shape,
    ...cleanColour(r.hue, r.sat),
    still: typeof r.still === "boolean" ? r.still : d.still,
  };
}

/** the name it answers to: the one given, else the default */
export const nameOf = (l: MyLook) => l.name.trim() || DEFAULT_NAME;

// ---- what all the sessions are doing ---------------------------------------

export interface SummaryItem {
  id: string;
  attention: Attention;
}

export interface Summary {
  /** the face's state: the loudest session's */
  state: FaceState;
  /** sessions with something going on, the loudest first (then the newest) */
  items: SummaryItem[];
  /** how many sessions are in each state */
  counts: Record<AttentionState, number>;
}

/** what a session's state looks like on the face; a running turn thinks
 *  until its first tool (no step yet), then works */
export function faceFor(a: AttentionState, step: string | null): FaceState {
  switch (a) {
    case "needs-you":
      return "wait";
    case "error":
      return "error";
    case "running":
      return step ? "work" : "think";
    case "done-unread":
      return "done";
    default:
      return "idle";
  }
}

/** `sessions` newest first (the order a tie keeps) */
export function summarize(
  sessions: readonly { id: string; archived_at?: number | null }[],
  byId: ReadonlyMap<string, Attention>,
  stepOf: (id: string) => string | null
): Summary {
  const counts = Object.fromEntries(ATTENTION_ORDER.map((s) => [s, 0])) as Record<AttentionState, number>;
  const items: SummaryItem[] = [];
  for (const s of sessions) {
    const a = byId.get(s.id) ?? IDLE;
    counts[a.state]++;
    // an archived session that needs nothing is out of sight
    if (a.state === "idle" || (s.archived_at && a.state === "done-unread")) continue;
    items.push({ id: s.id, attention: a });
  }
  // a stable sort: same state keeps the given (newest first) order
  items.sort((x, y) => attentionRank(x.attention.state) - attentionRank(y.attention.state));
  const top = items[0];
  return { state: top ? faceFor(top.attention.state, stepOf(top.id)) : "idle", items, counts };
}

/** how long the acknowledgement lasts before a started turn's face gets to work */
export const ACK_MS = 900;
/** a turn that starts from rest is acknowledged first */
export const acknowledges = (from: FaceState, to: FaceState) => (to === "work" || to === "think") && (from === "idle" || from === "done");

// ---- the nudge ------------------------------------------------------------

/** a wait longer than this gets a nudge */
export const NUDGE_MS = 5 * 60e3;

/** What one change of the attention map says: turns that started from rest,
 *  and how long the waits that ended took. `since` (session → when its wait
 *  began, for the nudge) is updated in place. */
export function track(
  prev: ReadonlyMap<string, Attention>,
  next: ReadonlyMap<string, Attention>,
  since: Map<string, number>,
  now: number
): { started: number; answered: number[] } {
  let started = 0;
  const answered: number[] = [];
  for (const [id, a] of next) {
    const was = (prev.get(id) ?? IDLE).state;
    const is = a.state;
    if (is === "running" && was !== "running" && was !== "needs-you") started++;
    if (is === "needs-you" && was !== "needs-you") since.set(id, now);
    if (was === "needs-you" && is !== "needs-you") {
      const at = since.get(id);
      if (at != null && is === "running") answered.push(now - at);
      since.delete(id);
    }
  }
  for (const id of [...since.keys()]) if (!next.has(id)) since.delete(id);
  return { started, answered };
}

// ---- the stores: localStorage, shared by the app's windows ----------------

export const LOOK_KEY = "renviel-my-avatar";
/** what it learned until 2026-12-02: dropped on start (`dropOldMemory`) */
export const MINE_KEY = "renviel-my-avatar-memory";
/** the face's state and its sentence, written by the main window for the
 *  notch island and the tray popover (they show the same face) */
export const FACE_KEY = "renviel-my-avatar-face";
const EVENT = "renviel-my-avatar";

function read<T>(key: string, clean: (raw: unknown) => T): T {
  try {
    return clean(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return clean(null);
  }
}

function write(key: string, v: unknown) {
  try {
    if (v == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* it lasts this run */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const loadLook = (): MyLook => read(LOOK_KEY, cleanLook);
export const saveLook = (l: MyLook) => write(LOOK_KEY, cleanLook(l));

/** the record of what it learned before 2026-12-02, gone */
export function dropOldMemory(): void {
  try {
    localStorage.removeItem(MINE_KEY);
  } catch {
    /* nothing to drop */
  }
}

export interface SharedFace {
  state: FaceState;
  line: string;
}

const FACES: readonly FaceState[] = ["idle", "think", "work", "wait", "done", "error"];
function cleanFace(raw: unknown): SharedFace {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<SharedFace>;
  return { state: FACES.includes(r.state as FaceState) ? (r.state as FaceState) : "idle", line: typeof r.line === "string" ? r.line.slice(0, 120) : "" };
}

export const loadFace = (): SharedFace => read(FACE_KEY, cleanFace);

/** the main window's face, for the other windows; only a change is written */
export function publishFace(f: SharedFace): void {
  const now = loadFace();
  if (now.state === f.state && now.line === f.line) return;
  write(FACE_KEY, cleanFace(f));
}

/** the look or the face changed (this window or another) */
export function onMyAvatar(fn: () => void): () => void {
  const st = (e: StorageEvent) => (e.key === LOOK_KEY || e.key === FACE_KEY) && fn();
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", st);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", st);
  };
}
