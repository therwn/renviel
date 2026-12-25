// The agent cursor (docs/agents/agent-tools.md → "Agent cursor"): a small arrow
// of dots with a caption pill, drawn wherever an agent acts (the in-app
// browser's page, the Device panel's phone screen, the desktop overlay over the
// app computer use drives). It is never the person's pointer.
//
// The drawing lives in agent-cursor-draw.ts as ONE self-contained function so
// that it can be injected into any web page as text. This module gives it its
// type, builds the script strings for the page, and keeps typed copies of the
// maths (agent-cursor.test.ts checks the installer's own copies agree).
import { installAgentCursor as install } from "./agent-cursor-draw";

/** Where the API lives: `window[Symbol.for(AGENT_CURSOR_KEY)]` (page) or the mount element's same key. */
export const AGENT_CURSOR_KEY = "renviel.agentCursor";

export type AgentCursorType = "move" | "click" | "type" | "swipe" | "rest" | "hide";

export interface Pt {
  x: number;
  y: number;
}

export interface AgentCursorEvent {
  type: AgentCursorType;
  /** viewport px in a page, container px in a mount; `rest` and `hide` need none */
  x?: number;
  y?: number;
  /** swipe: where the finger lifts */
  to?: Pt;
  /** type: the field being typed into (its dotted outline); x/y default to its left middle */
  rect?: { x: number; y: number; w: number; h: number };
  /** the pill's caption, "Clicking · Save" (≤ 60 chars kept); rest keeps the last one when absent */
  label?: string;
  theme?: "light" | "dark";
  reduce?: boolean;
  /** hide: fade out (a turn's end) instead of going at once (before a screenshot) */
  fade?: boolean;
}

export interface AgentCursorState {
  visible: boolean;
  x: number;
  y: number;
  rest: boolean;
  gliding: boolean;
  theme: "light" | "dark";
  reduce: boolean;
  label: string;
  scale: number;
  opacity: number;
}

export interface AgentCursorApi {
  version: number;
  send(ev: AgentCursorEvent): void;
  /** theme / reduced motion without moving */
  set(o: { theme?: "light" | "dark"; reduce?: boolean }): void;
  state(): AgentCursorState;
  /** takes the layer out and forgets the API (the next install starts afresh) */
  remove(): void;
  /** the installer's own maths, for the parity test */
  math: { glideMs(d: number): number; easeOut(t: number): number; control(a: Pt, b: Pt, bend?: number): Pt; curve(a: Pt, c: Pt, b: Pt, t: number): Pt };
}

/** Installs the drawing: over the whole page without `mount`, inside a positioned `mount` with it. Idempotent. */
export const installAgentCursor = install as unknown as (mount?: HTMLElement | null) => AgentCursorApi;

/** The installer as page script: evaluates to the page's API (installing it first if needed). */
export const AGENT_CURSOR_SCRIPT = `(${String(install)})()`;

/** Page script that installs if needed and sends one event. JSON is a JS expression, so the event can't break out. */
export function agentCursorScript(ev: AgentCursorEvent): string {
  return `${AGENT_CURSOR_SCRIPT}.send(${JSON.stringify(ev)})`;
}

// The maths, the same as the installer's.

/** Glide time by distance: 160 ms for a hop, 450 ms at most. */
export function glideMs(dist: number): number {
  return Math.min(450, Math.max(160, 120 + dist * 0.5));
}

/** Ease-out (cubic), clamped to 0..1. */
export function easeOut(t: number): number {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

/** The quadratic curve's control point: the midpoint pushed `bend` of the distance sideways, bowed upwards. */
export function curveControl(a: Pt, b: Pt, bend = 0.12): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let px = -dy * bend;
  let py = dx * bend;
  if (py > 0 || (py === 0 && px > 0)) {
    px = -px;
    py = -py;
  }
  return { x: (a.x + b.x) / 2 + px, y: (a.y + b.y) / 2 + py };
}

/** A point on the quadratic curve a → b with control c. */
export function curvePoint(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

/** The glide's path sampled at `n` frames (eased), for tests and previews. */
export function glidePath(a: Pt, b: Pt, n = 12): Pt[] {
  const c = curveControl(a, b);
  return Array.from({ length: n + 1 }, (_, i) => curvePoint(a, c, b, easeOut(i / n)));
}

/** The opaque colours per theme (also in the installer; the test checks both). */
export const AGENT_CURSOR_COLORS = {
  dark: { dot: "rgb(226 228 236)", edge: "rgb(16 16 17)", surface: "rgb(22 22 23)", text: "rgb(226 228 236)", line: "rgb(58 58 62)" },
  light: { dot: "rgb(17 17 18)", edge: "rgb(255 255 255)", surface: "rgb(255 255 255)", text: "rgb(17 17 18)", line: "rgb(222 222 225)" },
} as const;
