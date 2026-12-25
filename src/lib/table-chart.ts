// A tool's output that is a table (CSV / TSV, a JSON array of objects, a
// markdown table or aligned columns), read so Renviel can draw it as a chart
// itself, with the visuals' chart helper: no model call, no tokens. Pure.

export type Cell = string | number;
export interface Table {
  columns: string[];
  rows: Record<string, Cell>[];
}

const MAX_ROWS = 500;
const MAX_COLS = 12;

const asCell = (raw: string): Cell => {
  const s = raw.trim();
  // 1,234.5 and 12.5% read as numbers; anything else stays text
  const n = Number(s.replace(/,(?=\d{3}\b)/g, "").replace(/%$/, ""));
  return s !== "" && Number.isFinite(n) && /^[-+]?[\d.,]+%?$/.test(s) ? n : s;
};

const build = (columns: string[], lines: string[][]): Table | null => {
  if (columns.length < 2 || columns.length > MAX_COLS || lines.length < 2) return null;
  if (new Set(columns).size !== columns.length || columns.some((c) => !c)) return null;
  if (lines.some((l) => l.length !== columns.length)) return null;
  const rows = lines.slice(0, MAX_ROWS).map((l) => Object.fromEntries(columns.map((c, i) => [c, asCell(l[i])])));
  // at least one column of numbers, or there is nothing to draw
  const numeric = columns.some((c) => rows.every((r) => typeof r[c] === "number"));
  return numeric ? { columns, rows } : null;
};

function fromJson(text: string): Table | null {
  const t = text.trim();
  if (!t.startsWith("[")) return null;
  try {
    const v: unknown = JSON.parse(t);
    if (!Array.isArray(v) || !v.every((r) => r && typeof r === "object" && !Array.isArray(r))) return null;
    const columns = [...new Set(v.flatMap((r) => Object.keys(r as object)))];
    const lines = (v as Record<string, unknown>[]).map((r) => columns.map((c) => (r[c] == null || typeof r[c] === "object" ? "" : String(r[c]))));
    return build(columns, lines);
  } catch {
    return null;
  }
}

function fromDelimited(lines: string[]): Table | null {
  for (const sep of ["\t", ",", ";"]) {
    if (!lines[0].includes(sep)) continue;
    const split = lines.map((l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
    const t = build(split[0], split.slice(1));
    if (t) return t;
  }
  return null;
}

function fromMarkdown(lines: string[]): Table | null {
  if (!lines.every((l) => l.trim().startsWith("|"))) return null;
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const body = lines.filter((l) => !/^\|?\s*:?-{2,}/.test(l.trim().replace(/^\|/, "").trim()));
  return build(cells(body[0]), body.slice(1).map(cells));
}

function fromAligned(lines: string[]): Table | null {
  // columns two or more spaces apart (ps, docker ps, kubectl get…)
  const split = lines.map((l) => l.trim().split(/\s{2,}/));
  return build(split[0], split.slice(1));
}

/** The table `text` holds, or null when it isn't one with numbers in it. */
export function parseTable(text: string | null | undefined): Table | null {
  if (!text || text.length > 200_000) return null;
  const json = fromJson(text);
  if (json) return json;
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (lines.length < 3) return null;
  return fromMarkdown(lines) ?? fromDelimited(lines) ?? fromAligned(lines);
}

/** A visual's code for `t` with the chart helper (visuals.rs CHART): the
 *  first text column is the x axis (else the first column), every numeric
 *  column a series; a line when there are many rows. The data is JSON with
 *  every `<` escaped, so no cell can end the script. */
export function tableChartCode(t: Table): string {
  const numeric = t.columns.filter((c) => t.rows.every((r) => typeof r[c] === "number"));
  const x = t.columns.find((c) => !numeric.includes(c)) ?? t.columns[0];
  // series on one axis must be of a size: a column 100 times smaller than the
  // biggest would be a flat line at zero, so it is left out
  const peak = (c: string) => Math.max(...t.rows.map((r) => Math.abs(r[c] as number)), 0);
  const cand = numeric.filter((c) => c !== x);
  const top = Math.max(...cand.map(peak), 0);
  const ys = cand.filter((c) => top === 0 || peak(c) * 100 >= top).slice(0, 6);
  const kind = t.rows.length > 24 ? "line" : "bar";
  const data = JSON.stringify(t.rows).replace(/</g, "\\u003c");
  const spec = JSON.stringify({ x, y: ys.length === 1 ? ys[0] : ys }).replace(/</g, "\\u003c");
  return `<div class="rv-card"><div id="c"></div></div><script>rv.${kind}("#c", Object.assign(${spec}, { data: ${data} }));</script>`;
}
