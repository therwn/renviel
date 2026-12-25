import { stripInvisible } from "./untrusted";

// Agents' visuals in the chat (backend visuals.rs): where a tool row's visual
// lives, the address its sandboxed frame loads, and the theme colours the chat
// sends into it. Pure but for `themeVars`, which reads the document.
// Windows: a user agent that says so (WebView2)
const onWindows = () => typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** the visual a `show_visual` call made, from its result text */
export function visualRef(output: string | null | undefined): { session: string; id: string; title: string } | null {
  const m = /renviel-visual:([A-Za-z0-9_-]{1,80})\/([A-Za-z0-9_-]{1,80})\)(?: titled "([^"\n]{0,120})")?/.exec(output ?? "");
  return m ? { session: m[1], id: m[2], title: m[3] ?? "" } : null;
}

/** a show_visual call: the row is named after the tool — `mcp__renviel__show_visual`
 *  on Claude, and on OpenCode, Copilot, Grok and Cursor too (engine.rs gives
 *  their rows that name), whatever ends in it on Pi —, while Codex calls every
 *  MCP row `mcp_tool_call` with the tool's name as its text (Antigravity's
 *  text is the call's title, perhaps with the server in front) */
export function isVisualRow(kind: string, text: string): boolean {
  return /show_visual$/.test(kind) || (kind === "mcp_tool_call" && /^(?:renviel[/:._ -]+)?show_visual\b/.test(text));
}

/** the visuals a session's agents showed, newest first, each once (the
 *  Visuals block in the session's column) */
export function sessionVisuals(messages: readonly { role: string; kind?: string; text: string; tool?: { output?: string | null } | null }[]): { id: string; title: string; owner: string }[] {
  const seen = new Set<string>();
  const out: { id: string; title: string; owner: string }[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "tool" || !isVisualRow(m.kind ?? "", m.text)) continue;
    const ref = visualRef(m.tool?.output);
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push({ id: ref.id, title: ref.title || visualTitle(m.text), owner: ref.session });
  }
  return out;
}

/** "show me that visual" from the session's column to its chat: the card,
 *  or the visual in a dialog when the card isn't drawn */
export const SHOW_VISUAL_EVENT = "renviel-show-visual";
export interface ShowVisual {
  session: string;
  id: string;
  title: string;
  /** the session that keeps it: another one in a fork */
  owner: string;
}

/** the title the agent gave it (the call's input is JSON), else "" */
export function visualTitle(input: string): string {
  try {
    const v = JSON.parse(input) as { title?: unknown };
    return typeof v.title === "string" ? v.title.slice(0, 120) : "";
  } catch {
    return "";
  }
}

/** the frame's address: the app's own scheme (Windows serves custom schemes
 *  as http://<scheme>.localhost) */
export function visualUrl(session: string, id: string, light: boolean, windows = onWindows(), version?: number): string {
  const base = windows ? "http://rvvisual.localhost" : "rvvisual://localhost";
  const v = version ? `&v=${Math.floor(version)}` : "";
  return `${base}/${encodeURIComponent(session)}/${encodeURIComponent(id)}?theme=${light ? "light" : "dark"}${v}`;
}

/** the part of `frame` inside `view` (both CSS px, as getBoundingClientRect
 *  gives them) in logical px for the webview's picture; null when none
 *  of it shows */
export function snapshotRect(
  frame: { left: number; top: number; right: number; bottom: number },
  view: { left: number; top: number; right: number; bottom: number },
  zoom: number,
): { x: number; y: number; width: number; height: number } | null {
  const x0 = Math.max(frame.left, view.left);
  const y0 = Math.max(frame.top, view.top);
  const x1 = Math.min(frame.right, view.right);
  const y1 = Math.min(frame.bottom, view.bottom);
  if (x1 - x0 < 1 || y1 - y0 < 1 || !(zoom > 0)) return null;
  return { x: x0 * zoom, y: y0 * zoom, width: (x1 - x0) * zoom, height: (y1 - y0) * zoom };
}

/** `visual-updated` (update_visual): a new version of a visual; with
 *  data only, its new `data` to post into the frame instead of reloading */
export interface VisualUpdate {
  session: string;
  id: string;
  version: number;
  dataOnly: boolean;
  data?: unknown;
}

/** the version arrows and the frame after an update. `shown` null = the
 *  newest; `frame` = what the frame loaded (null = the newest's address).
 *  Data only, while the frame shows the version before it, the data goes into
 *  the frame (no reload: sliders and scroll stay); else the frame loads the
 *  newest. */
export function afterUpdate(
  s: { versions: number; shown: number | null },
  u: { version: number; dataOnly: boolean },
): { versions: number; shown: null; reload: boolean; push: boolean } {
  const showing = s.shown ?? s.versions;
  const push = u.dataOnly && showing === u.version - 1;
  return { versions: Math.max(s.versions, u.version), shown: null, reload: !push, push };
}

/** the app's tokens a visual's --rv-* variables take */
export const THEME_MAP: Record<string, string> = {
  "--rv-fg": "--foreground",
  "--rv-muted": "--muted-foreground",
  "--rv-border": "--border",
  "--rv-card": "--card",
  "--rv-bg": "--background",
  "--rv-accent": "--ring",
  "--rv-ok": "--ok",
  "--rv-warn": "--warn",
  "--rv-bad": "--destructive",
  "--rv-font": "--font-sans",
  "--rv-mono": "--font-mono",
};

/** the theme as the frame wants it: dark or not, and the app's exact colours */
export function themeVars(doc: Document = document): { dark: boolean; vars: Record<string, string>; lang: string; reducedMotion: boolean } {
  const cs = getComputedStyle(doc.documentElement);
  const vars: Record<string, string> = {};
  for (const [to, from] of Object.entries(THEME_MAP)) {
    const v = cs.getPropertyValue(from).trim();
    if (v) vars[to] = v;
  }
  // the UI language (App keeps <html lang> on it): numbers and dates in a
  // visual follow it (rv.fmt)
  const lang = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(doc.documentElement.lang) ? doc.documentElement.lang : "en";
  // the person asked for less motion (the OS setting): the kit stops animations
  const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  return { dark: doc.documentElement.classList.contains("dark"), vars, lang, reducedMotion };
}

/** what the frame may tell the chat (anything else is ignored) */
export type VisualMessage =
  | { type: "size"; h: number }
  | { type: "error"; msg: string }
  | { type: "link"; href: string }
  | { type: "send"; text: string }
  | { type: "state"; json: string }
  | { type: "ready" }
  /** the page as drawn, for a copy outside the app (BOOT's `still`) */
  | { type: "still"; html: string };

/** the most a still copy may hold (visuals.rs STILL_MAX) */
export const STILL_MAX = 16_000_000;

export function readVisualMessage(data: unknown): VisualMessage | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.rv !== 1) return null;
  if (d.type === "size" && typeof d.h === "number" && Number.isFinite(d.h)) return { type: "size", h: Math.max(0, Math.min(d.h, 20_000)) };
  if (d.type === "error" && typeof d.msg === "string") return { type: "error", msg: d.msg.slice(0, 400) };
  if (d.type === "link" && typeof d.href === "string" && /^https?:\/\//i.test(d.href)) return { type: "link", href: d.href };
  if (d.type === "send" && typeof d.text === "string") return { type: "send", text: d.text.slice(0, 2000) };
  // rv.state.set: JSON the backend keeps, 16 KB at most
  if (d.type === "state" && typeof d.json === "string" && d.json.length <= 16_384) return { type: "state", json: d.json };
  if (d.type === "ready") return { type: "ready" };
  if (d.type === "still" && typeof d.html === "string" && d.html.length <= STILL_MAX) return { type: "still", html: d.html };
  return null;
}

/** may a visual's `link` message open the browser pane by itself? The
 *  frame's own script can post one too, so only right after the person's own
 *  click in that frame: the frame holds focus in a focused window, the page
 *  has a user activation (where the browser says), and that click hasn't
 *  opened a link yet. Anything else asks first (a toast with Open). */
export function linkOpensDirectly(s: { frameFocused: boolean; windowFocused: boolean; activation: boolean | null; used: boolean }): boolean {
  return s.frameFocused && s.windowFocused && s.activation !== false && !s.used;
}

/** the host a link names, for the question, else null */
export function linkHost(href: string): string | null {
  try {
    const u = new URL(href);
    return /^https?:$/.test(u.protocol) && u.host ? u.host : null;
  } catch {
    return null;
  }
}

/** the person asked to SEE something (a chart, a diagram, something to play
 *  with), in English or Turkish: a reply with only text then offers "Show as a
 *  visual" in the open */
export function asksForVisual(text: string): boolean {
  const s = text.toLocaleLowerCase("tr");
  return /\b(chart|graph|plot|diagram|visuali[sz]|visual\b|interactive|slider|dashboard|timeline|infographic)|grafi[kğ]|diyagram|görsel|etkileşimli|kaydırıcı|çizelge/.test(s);
}

/** The draft line that asks the agent to fix a visual's error: its
 *  name and the error as the page reported it (one line, visible characters,
 *  400 at most). Only ever put in the message box: nothing is sent. */
export function visualFixText(
  title: string,
  id: string,
  error: string,
  t: (k: "visual.fixAsk", v?: Record<string, string | number>) => string
): string {
  const err = stripInvisible(error).replace(/\s+/g, " ").trim().slice(0, 400);
  return t("visual.fixAsk", { title: title.slice(0, 120), id, error: err });
}

/** Why this computer's web view gets no visual (`visual_info`'s `refused`,
 *  no_webrtc.rs `Refused`): a WebView2 before Connection Allowlists, one
 *  whose version couldn't be read, or a Mac that didn't take the settings. */
export type VisualRefusal = { kind: "webview2Old"; version: string; min: number } | { kind: "webview2Unknown"; min: number } | { kind: "engine" };

/** Microsoft's page for the WebView2 runtime (the card's "Get WebView2") */
export const WEBVIEW2_URL = "https://developer.microsoft.com/microsoft-edge/webview2/";

/** `visual_info`'s `refused`, checked: anything else is no refusal */
export function readRefusal(v: unknown): VisualRefusal | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const min = typeof r.min === "number" && Number.isFinite(r.min) ? Math.floor(r.min) : 0;
  if (r.kind === "webview2Old" && typeof r.version === "string" && min > 0) return { kind: "webview2Old", version: stripInvisible(r.version).slice(0, 40), min };
  if (r.kind === "webview2Unknown" && min > 0) return { kind: "webview2Unknown", min };
  if (r.kind === "engine") return { kind: "engine" };
  return null;
}

/** What the card says in the visual's place, in the person's language. */
export function refusalText(
  r: VisualRefusal,
  t: (k: "visual.refused.webview2Old" | "visual.refused.webview2Unknown" | "visual.refused.engine", v?: Record<string, string | number>) => string
): string {
  if (r.kind === "webview2Old") return t("visual.refused.webview2Old", { min: r.min, version: r.version });
  if (r.kind === "webview2Unknown") return t("visual.refused.webview2Unknown", { min: r.min });
  return t("visual.refused.engine");
}
