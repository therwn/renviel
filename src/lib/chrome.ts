// Window chrome metrics shared by every bar, so rows that sit side by side
// line up and their icons match (DOM-free, unit-tested).
//
// Top bar = the row along the window's top edge: TopBar (chat / editor /
// MCP directory headers), the sidebar header under App's FloatingChrome, a
// dock slot that reaches the top, the full-screen browser's toolbar. It is
// `--topbar-h` tall, centred on the traffic lights.
// Panel header = a 32px row inside a panel (a dock slot below the top, a
// floating panel's title bar, the explorer header).

/** Icon-only button in the top bar and toolbars: 28px target, 16px icon. */
export const ICON_BTN =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4";

/** Icon-only button in a panel header: 24px target, 14px icon. */
/** A count on a sidebar row (Scheduled tasks, a folded folder): one
 *  neutral look in every palette (owner, 2026-10-26: the orange, blue and red
 *  counts read as a different colour per feature). What it counts is in the
 *  row's tooltip and label. */
export const NAV_COUNT =
  "min-w-4 shrink-0 rounded-full bg-foreground/10 px-1.5 text-center text-caption font-semibold leading-4 tabular-nums text-foreground";

export const ICON_BTN_SM =
  "flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5";

/** Without overlay lights (Windows' native title bar): 45px, so a 28px
 *  button sits 8px down — whole px at 100% / 125% / 150% scaling (44 put
 *  it on a half px, blurry at 100%). */
export const TOPBAR_PLAIN = 45;

/**
 * The top bar's height for the traffic lights' centre `cy` (CSS px). A top
 * row's height includes its 1px bottom border, so its items centre at
 * (h - 1) / 2 — h = 2·cy + 1 puts them on the lights' centre line (macOS 26
 * puts it at 23.5px with the tauri.conf inset → 48). Whole px (no blurry
 * border); clamped so an odd frame (full screen) can't collapse or balloon
 * the bar.
 */
export function topbarHeight(cy: number): number {
  if (!Number.isFinite(cy) || cy <= 0) return TOPBAR_PLAIN;
  return Math.min(56, Math.max(40, Math.round(cy * 2 + 1)));
}

/** A small control takes clicks over at least 24×24 (WCAG 2.5.8) without
 *  looking any bigger: an empty ::after, 24px square,
 *  centred on it. Mind the neighbours: two such controls closer than 24px
 *  apart overlap. */
export const HIT_24 = "relative after:absolute after:left-1/2 after:top-1/2 after:size-6 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']";

/** A refresh that visibly happens: the icon spins at least this long, even
 *  when the listing comes back at once. */
export const MIN_SPIN_MS = 600;

/** A card's own top row (the session list's header, a session's bar, a side
 *  panel's tabs): the cards sit under the window's
 *  strip, so these rows line up with each other, not with the lights. */
export const CARD_BAR_H = 44;
