// The bounding box of an SVG path's geometry, what CSS calls its fill-box
// (stroke left out). The faces (AgentAvatar.tsx) move as HTML layers sized to
// their shape's fill-box, so that a transform's origin and its percentages
// land where they did when the motion was on the SVG groups. Curves and arcs
// are sampled finely: the box is within a thousandth of a unit of the exact one.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const STEPS = 96;

/** the points of the arc from (x0, y0) to (x, y), SVG's endpoint form
 *  (SVG 1.1, F.6.5 and F.6.6) */
function arcPoints(x0: number, y0: number, rx: number, ry: number, rot: number, large: boolean, sweep: boolean, x: number, y: number, out: number[]) {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry || (x0 === x && y0 === y)) {
    out.push(x, y);
    return;
  }
  const phi = (rot * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x0 - x) / 2;
  const dy = (y0 - y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = (co * rx * y1) / ry;
  const cy1 = (-co * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (x0 + x) / 2;
  const cy = sin * cx1 + cos * cy1 + (y0 + y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  for (let k = 1; k <= STEPS; k++) {
    const t = t1 + (dt * k) / STEPS;
    const [ex, ey] = [rx * Math.cos(t), ry * Math.sin(t)];
    out.push(cos * ex - sin * ey + cx, sin * ex + cos * ey + cy);
  }
}

/** The fill-box of path data `d`: M L H V C S Q T A Z, absolute and relative. */
export function pathBox(d: string): Box {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const pts: number[] = [];
  let i = 0;
  let cmd = "";
  let [x, y, sx, sy] = [0, 0, 0, 0];
  // the last control point, for S and T
  let [qx, qy, cx2, cy2] = [0, 0, 0, 0];
  let prev = "";
  const num = () => Number(tokens[i++]);
  const curve = (p: number[][]) => {
    for (let k = 1; k <= STEPS; k++) {
      const t = k / STEPS;
      const n = p.length - 1;
      // de Casteljau, fine for 3 or 4 points
      let q = p.map((v) => [...v]);
      for (let r = 0; r < n; r++) q = q.slice(1).map((v, j) => [q[j][0] + (v[0] - q[j][0]) * t, q[j][1] + (v[1] - q[j][1]) * t]);
      pts.push(q[0][0], q[0][1]);
    }
  };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const [ox, oy] = rel ? [x, y] : [0, 0];
    switch (cmd.toUpperCase()) {
      case "M":
        x = ox + num();
        y = oy + num();
        [sx, sy] = [x, y];
        pts.push(x, y);
        // further pairs after a move are lines
        cmd = rel ? "l" : "L";
        break;
      case "L":
        x = ox + num();
        y = oy + num();
        pts.push(x, y);
        break;
      case "H":
        x = (rel ? x : 0) + num();
        pts.push(x, y);
        break;
      case "V":
        y = (rel ? y : 0) + num();
        pts.push(x, y);
        break;
      case "C": {
        const p1 = [ox + num(), oy + num()];
        const p2 = [ox + num(), oy + num()];
        const p3 = [ox + num(), oy + num()];
        curve([[x, y], p1, p2, p3]);
        [cx2, cy2] = p2;
        [x, y] = p3;
        break;
      }
      case "S": {
        const p1 = /[CS]/i.test(prev) ? [2 * x - cx2, 2 * y - cy2] : [x, y];
        const p2 = [ox + num(), oy + num()];
        const p3 = [ox + num(), oy + num()];
        curve([[x, y], p1, p2, p3]);
        [cx2, cy2] = p2;
        [x, y] = p3;
        break;
      }
      case "Q": {
        const p1 = [ox + num(), oy + num()];
        const p2 = [ox + num(), oy + num()];
        curve([[x, y], p1, p2]);
        [qx, qy] = p1;
        [x, y] = p2;
        break;
      }
      case "T": {
        const p1 = /[QT]/i.test(prev) ? [2 * x - qx, 2 * y - qy] : [x, y];
        const p2 = [ox + num(), oy + num()];
        curve([[x, y], p1, p2]);
        [qx, qy] = p1;
        [x, y] = p2;
        break;
      }
      case "A": {
        const [rx, ry, rot, large, sweep] = [num(), num(), num(), num(), num()];
        const [ex, ey] = [ox + num(), oy + num()];
        arcPoints(x, y, rx, ry, rot, !!large, !!sweep, ex, ey, pts);
        [x, y] = [ex, ey];
        break;
      }
      case "Z":
        [x, y] = [sx, sy];
        break;
      default:
        // not path data: stop rather than loop
        i = tokens.length;
    }
    prev = cmd;
  }
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < pts.length; k += 2) {
    x0 = Math.min(x0, pts[k]);
    x1 = Math.max(x1, pts[k]);
    y0 = Math.min(y0, pts[k + 1]);
    y1 = Math.max(y1, pts[k + 1]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** the smallest box around both */
export const unionBox = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
