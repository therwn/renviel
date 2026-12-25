// Five-field cron for scheduled tasks (lib/automations.ts): minute, hour,
// day of month, month, day of week, in the person's local time. Each field is
// `*`, a number, a range `a-b`, a list `a,b`, or a step `*/n` / `a-b/n`; the
// day of week runs 0–6 from Sunday (7 is Sunday too). As in cron, when both
// day fields are restricted a day matches either. The twin in Rust
// (src-tauri/src/cron.rs) checks a saved expression the same way.

export interface Cron {
  minutes: number[];
  hours: number[];
  dom: Set<number>;
  months: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

function field(text: string, lo: number, hi: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    let [a, b] = [lo, hi];
    if (m[1] !== "*") {
      const [x, y] = m[1].split("-").map(Number);
      [a, b] = [x, y ?? x];
      if (m[2] && y == null) b = hi; // `5/15` = from 5, every 15
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (a < lo || b > hi || a > b || step < 1) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}

/** The expression read, or null when it isn't a five-field cron. */
export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const minutes = field(f[0], 0, 59);
  const hours = field(f[1], 0, 23);
  const dom = field(f[2], 1, 31);
  const months = field(f[3], 1, 12);
  const dow = field(f[4], 0, 7);
  if (!minutes || !hours || !dom || !months || !dow) return null;
  return {
    minutes,
    hours,
    dom: new Set(dom),
    months: new Set(months),
    dow: new Set(dow.map((d) => d % 7)),
    domAny: f[2] === "*",
    dowAny: f[4] === "*",
  };
}

/** The shortest gap between two runs in minutes (over a day, across
 *  midnight), what the 30-minute floor is checked against. */
export function cronMinGap(c: Cron): number {
  const times = c.hours.flatMap((h) => c.minutes.map((m) => h * 60 + m)).sort((a, b) => a - b);
  if (times.length <= 1) return 24 * 60;
  let gap = times[0] + 24 * 60 - times[times.length - 1];
  for (let i = 1; i < times.length; i++) gap = Math.min(gap, times[i] - times[i - 1]);
  return gap;
}

/** does the calendar day (year, month 1–12, day, weekday 0–6) match */
export function cronDay(c: Cron, mo: number, d: number, wd: number): boolean {
  if (!c.months.has(mo)) return false;
  const dom = c.dom.has(d);
  const dow = c.dow.has(wd);
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return dow;
  if (c.dowAny) return dom;
  return dom || dow;
}
