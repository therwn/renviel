// Dots on a 2D canvas drawn by their fill: all the dots that share a colour and
// an alpha go into one path and one fill, instead of a path and a fill each.
// The canvas's cost is the items it records and rasterises, not the
// arithmetic. Used by the moving dot pictures that stay on the 2D canvas
// (DotHills, the launch install's field); the window's background has its own
// WebGL path (lib/dot-gl.ts).
//
// The alpha is kept in the canvas's own 8-bit steps (`alphaStep`). The dots of
// one batch must not overlap: one path fills their union once, where separate
// fills would lay one over the other.
//
// The same dot doesn't get the same ink alone and in a big path (2026-12-09,
// WKWebView, measured against the disc's area): a big path ~0.99; a small one
// (a dot alone, or a few close together) 0.90 under ~7 px across, 0.98 under
// ~15 px; a lone full turn with no move before it is drawn as an ellipse,
// 1.01–1.12 (more the smaller it is). So the dots' alpha is scaled by how
// their old lone fill inked against a big path (`loneInk`): a batched frame
// has the ink of the dot-by-dot one (the hills and the launch field within
// 1 %). An alpha with only a few dots close together still makes a small path
// and comes out up to ~10 % fainter; making every path as big as the canvas
// (`span`) evens that out but costs a full-canvas rasterisation per fill
// (the launch field, all of it batched, went from 23 % to 28 % of a core with
// it), so only the measurement uses it.

const TAU = Math.PI * 2;

/** an alpha (clamped to 0..1) in the canvas's 8-bit steps, 0..255 */
export function alphaStep(a: number): number {
  return Math.round(Math.min(1, Math.max(0, a)) * 255);
}

/** A sub-path with no area from corner to corner of the `w`×`h` canvas: it
 *  fills nothing, but it makes the path as big as the canvas. */
function span(g: CanvasRenderingContext2D, w: number, h: number) {
  g.moveTo(0, 0);
  g.lineTo(w, h);
  g.closePath();
}

/** the ink of `n` dots of radius `r` px on `g` (cleared first), filled each on
 *  its own as `arc(x, y, r, 0, turn)` or batched: the sum of their pixels'
 *  alpha, in pixels */
function discInk(g: CanvasRenderingContext2D, r: number, turn: number, cell: number, n: number, alone: boolean): number {
  const { width: w, height: h } = g.canvas;
  g.clearRect(0, 0, w, h);
  g.fillStyle = "#fff";
  g.globalAlpha = 1;
  if (!alone) g.beginPath();
  for (let i = 0; i < n; i++) {
    // a different place in the pixel for each dot
    const x = cell * i + cell / 2 + ((i * 0.37) % 1);
    const y = cell / 2 + ((i * 0.61) % 1);
    if (alone) {
      g.beginPath();
      g.arc(x, y, r, 0, turn);
      g.fill();
    } else {
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, TAU);
    }
  }
  if (!alone) {
    span(g, w, h);
    g.fill();
  }
  const d = g.getImageData(0, 0, w, h).data;
  let s = 0;
  for (let i = 3; i < d.length; i += 4) s += d[i];
  return s / 255;
}

const PROBE_PX = 128;
const lone = new Map<number, number>();
let probe: CanvasRenderingContext2D | null | undefined;

/** How much ink a dot of radius `r` (bitmap px) got when it was filled on its
 *  own as `beginPath(); arc(x, y, r, 0, turn); fill()`, against the same dot
 *  in a batch: the batched dots' alpha is scaled by it. Measured once per
 *  quarter pixel of radius and kind of turn, on a canvas of its own. 1 where it
 *  can't be measured (no canvas). */
export function loneInk(r: number, turn: number): number {
  const q = Math.max(1, Math.round(r * 4));
  const full = turn >= TAU;
  const key = full ? -q : q;
  let k = lone.get(key);
  if (k !== undefined) return k;
  k = 1;
  if (probe === undefined) {
    try {
      probe = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    } catch {
      probe = null;
    }
  }
  if (probe) {
    const rr = q / 4;
    const cell = Math.ceil(rr * 2) + 4;
    const n = 8;
    // as big as a small picture, so the batched path is a big one
    probe.canvas.width = Math.max(PROBE_PX, cell * n);
    probe.canvas.height = PROBE_PX;
    const alone = discInk(probe, rr, full ? TAU : turn, cell, n, true);
    const one = discInk(probe, rr, TAU, cell, n, false);
    if (alone > 0 && one > 0) k = Math.min(1.5, Math.max(0.5, alone / one));
  }
  lone.set(key, k);
  return k;
}

/** Dots gathered for one frame, each with a key (0 ≤ key < `keys`) that
 *  stands for its fill, then drawn key by key, lowest first. The arrays are
 *  kept from frame to frame, so a frame allocates nothing once they have
 *  grown to the picture's size. */
export class DotBatch {
  /** dots gathered since `clear` */
  n = 0;
  private x: Float64Array;
  private y: Float64Array;
  private r: Float64Array;
  private k: Uint32Array;
  private order: Uint32Array;
  /** where each key's dots start in `order`; [keys] = n */
  private start: Uint32Array;
  private next: Uint32Array;

  constructor(
    readonly keys: number,
    cap = 1024,
  ) {
    this.x = new Float64Array(cap);
    this.y = new Float64Array(cap);
    this.r = new Float64Array(cap);
    this.k = new Uint32Array(cap);
    this.order = new Uint32Array(cap);
    this.start = new Uint32Array(keys + 1);
    this.next = new Uint32Array(keys);
  }

  clear(): void {
    this.n = 0;
  }

  add(x: number, y: number, r: number, key: number): void {
    if (this.n === this.x.length) this.grow();
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.r[i] = r;
    this.k[i] = key;
  }

  private grow(): void {
    const cap = Math.max(64, this.x.length * 2);
    const x = new Float64Array(cap);
    const y = new Float64Array(cap);
    const r = new Float64Array(cap);
    const k = new Uint32Array(cap);
    x.set(this.x);
    y.set(this.y);
    r.set(this.r);
    k.set(this.k);
    this.x = x;
    this.y = y;
    this.r = r;
    this.k = k;
    this.order = new Uint32Array(cap);
  }

  /** Draws the dots gathered: for each key that has any, `fill(key)` sets the
   *  canvas's fill (its colour, its alpha), then one path of all of them is
   *  filled. Returns how many fills it took. */
  draw(g: CanvasRenderingContext2D, fill: (key: number) => void): number {
    const { n, keys, x, y, r, k, order, start, next } = this;
    if (!n) return 0;
    // the dots in key order (a counting sort: two passes, no allocation)
    start.fill(0);
    for (let i = 0; i < n; i++) start[k[i] + 1]++;
    for (let q = 0; q < keys; q++) {
      start[q + 1] += start[q];
      next[q] = start[q];
    }
    for (let i = 0; i < n; i++) order[next[k[i]]++] = i;
    let fills = 0;
    for (let q = 0; q < keys; q++) {
      const a = start[q];
      const b = start[q + 1];
      if (a === b) continue;
      fill(q);
      g.beginPath();
      for (let j = a; j < b; j++) {
        const i = order[j];
        // a sub-path per dot: without the move the arc joins the last one
        g.moveTo(x[i] + r[i], y[i]);
        g.arc(x[i], y[i], r[i], 0, TAU);
      }
      g.fill();
      fills++;
    }
    return fills;
  }
}
