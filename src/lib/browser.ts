// Pure helpers for the in-app browser (BrowserView.tsx) — DOM-free so the
// geometry and URL display can be unit-tested.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Settings → Zoom as applied to the app webview (App.tsx `setZoom`). */
export function uiZoom(scale: number | null | undefined): number {
  return Math.min(1.25, Math.max(0.85, scale || 1));
}

export function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/**
 * The native pane's bounds, in logical window px, for its placeholder's CSS
 * rect. The app's zoom is native webview zoom, so one CSS px is `zoom`
 * logical px — unscaled, the pane drifted off its placeholder at any zoom
 * but 100%. `edge` = a fixed handle on the window's right edge (the Beta
 * tab) the pane must leave uncovered: it stops where the handle starts.
 */
export function paneBounds(holder: Box, zoom: number, edge?: Box | null): Box {
  let width = holder.width;
  if (edge && overlaps(holder, edge)) width = Math.max(0, edge.x - holder.x);
  return {
    x: holder.x * zoom,
    y: holder.y * zoom,
    width: width * zoom,
    height: holder.height * zoom,
  };
}

/**
 * The placeholder cut short above the topmost of `below` (toasts) that
 * overlaps it, `gap` px clear of it. The native pane is drawn over all app
 * UI, so a toast under it can't be seen or clicked — hiding the whole page
 * for each toast blanked it (in full screen, where every toast overlaps,
 * for as long as a 30 s toast stayed up); stopping above them keeps both.
 */
export function clearAbove(holder: Box, below: Box[], gap = 8): Box {
  let bottom = holder.y + holder.height;
  for (const b of below) {
    if (overlaps(holder, b)) bottom = Math.min(bottom, b.y - gap);
  }
  // fields read one by one: a DOMRect keeps x / y / width / height as getters
  // on its prototype, so `{ ...rect }` copies none of them (the pane then
  // opened with x = y = NaN, which reached Rust as null and was refused)
  return { x: holder.x, y: holder.y, width: holder.width, height: Math.max(0, bottom - holder.y) };
}

/**
 * What the in-app browser was asked to show. `n` changes on every link
 * click, the same link included — the pane may have navigated away from it,
 * and clicking it again must bring it back.
 */
export interface BrowserTarget {
  url: string;
  n: number;
  /** an agent asked for this page: the one-time token of its request
   *  (agent_browser.rs `claim`), passed with the pane's creation so that
   *  pane, and no other one at the same address, becomes the agent's */
  claim?: string;
}

export function nextTarget(prev: BrowserTarget | null, url: string, claim?: string): BrowserTarget {
  return claim ? { url, n: (prev?.n ?? 0) + 1, claim } : { url, n: (prev?.n ?? 0) + 1 };
}

/**
 * What the toolbar shows for the page's URL: the host (as the URL parser
 * serializes it — punycode stays punycode, so a look-alike domain can't pass
 * for the real one) and the rest muted. https is implied; any other scheme
 * stays visible.
 */
export function displayUrl(raw: string): { host: string; rest: string } {
  try {
    const u = new URL(raw);
    const host = (u.protocol === "https:" ? "" : `${u.protocol}//`) + u.host;
    const rest = (u.pathname === "/" ? "" : u.pathname) + u.search + u.hash;
    return { host, rest };
  } catch {
    return { host: raw, rest: "" };
  }
}

/**
 * Serializes calls to `send`, dropping all but the newest queued value.
 * Tauri runs async commands concurrently, so a drag-resize's burst of
 * placements could land out of order and leave the pane at a stale rect;
 * this keeps one in flight and sends only the latest after it.
 */
export function latestWins<T>(send: (v: T) => Promise<unknown>): (v: T) => void {
  let busy = false;
  let queued: { v: T } | null = null;
  const run = (v: T) => {
    busy = true;
    void send(v)
      .catch(() => {})
      .finally(() => {
        busy = false;
        const next = queued;
        queued = null;
        if (next) run(next.v);
      });
  };
  return (v: T) => {
    if (busy) queued = { v };
    else run(v);
  };
}

let lastSeq = 0;
/**
 * `browser-<n>` labels with an increasing n (time-based, so it keeps rising
 * across a reload of the app page): `browser_open` closes the panes numbered
 * before it — leftovers of StrictMode double mounts or HMR — never a newer
 * one.
 */
export function nextPaneLabel(now = Date.now()): string {
  lastSeq = Math.max(lastSeq + 1, now);
  return `browser-${lastSeq}`;
}
