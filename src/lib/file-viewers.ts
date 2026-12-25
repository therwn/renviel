// Which viewer a file opens in (components/FileViewer.tsx), and the pure
// parts of the table and notebook viewers.

export type ViewerKind = "pdf" | "image" | "audio" | "video" | "table" | "mermaid" | "notebook";

const KINDS: Record<string, [ViewerKind, string]> = {
  pdf: ["pdf", "application/pdf"],
  png: ["image", "image/png"],
  jpg: ["image", "image/jpeg"],
  jpeg: ["image", "image/jpeg"],
  gif: ["image", "image/gif"],
  webp: ["image", "image/webp"],
  bmp: ["image", "image/bmp"],
  ico: ["image", "image/x-icon"],
  avif: ["image", "image/avif"],
  // an SVG in an <img> runs no script
  svg: ["image", "image/svg+xml"],
  mp3: ["audio", "audio/mpeg"],
  wav: ["audio", "audio/wav"],
  ogg: ["audio", "audio/ogg"],
  m4a: ["audio", "audio/mp4"],
  flac: ["audio", "audio/flac"],
  mp4: ["video", "video/mp4"],
  m4v: ["video", "video/mp4"],
  webm: ["video", "video/webm"],
  mov: ["video", "video/quicktime"],
  csv: ["table", "text/csv"],
  tsv: ["table", "text/tab-separated-values"],
  mmd: ["mermaid", "text/plain"],
  mermaid: ["mermaid", "text/plain"],
  ipynb: ["notebook", "application/json"],
};

const ext = (path: string) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "").toLowerCase();

export function viewerKind(path: string): ViewerKind | null {
  return KINDS[ext(path)]?.[0] ?? null;
}

export function mimeOf(path: string): string {
  return KINDS[ext(path)]?.[1] ?? "application/octet-stream";
}

/** kinds that are text the code editor can also show ("Source") */
export const textKind = (k: ViewerKind) => k === "table" || k === "mermaid" || k === "notebook";

/** CSV / TSV rows: quoted fields with doubled quotes and line breaks inside,
 *  at most `maxRows` (the rest are counted). */
export function parseDelimited(text: string, sep: string, maxRows = 50_000): { rows: string[][]; more: number } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let more = 0;
  const push = () => {
    row.push(field);
    field = "";
  };
  const end = () => {
    push();
    if (rows.length < maxRows) rows.push(row);
    else more++;
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) push();
    else if (c === "\n") end();
    else if (c === "\r") {
      if (text[i + 1] !== "\n") end();
    } else field += c;
  }
  if (field !== "" || row.length) end();
  return { rows, more };
}

export type NotebookOutput = { kind: "text"; text: string } | { kind: "image"; mime: string; data: string };
export interface NotebookCell {
  kind: "markdown" | "code" | "raw";
  source: string;
  outputs: NotebookOutput[];
}

const joined = (v: unknown): string => (Array.isArray(v) ? v.map(String).join("") : typeof v === "string" ? v : "");

/** A notebook's cells. Outputs keep only text and PNG / JPEG pictures: HTML,
 *  JavaScript and widget outputs are never shown (they would run). */
export function notebookCells(json: string): { cells: NotebookCell[]; language: string } | null {
  let nb: unknown;
  try {
    nb = JSON.parse(json);
  } catch {
    return null;
  }
  if (!nb || typeof nb !== "object" || !Array.isArray((nb as { cells?: unknown }).cells)) return null;
  const n = nb as { cells: unknown[]; metadata?: { language_info?: { name?: unknown }; kernelspec?: { language?: unknown } } };
  // it goes into a className (`language-<name>`): only a plain name, or a
  // file could lay a full-window layer over the app
  const plain = (v: unknown): string | undefined => (typeof v === "string" && /^[\w+#.-]{1,32}$/.test(v) ? v : undefined);
  const language = plain(n.metadata?.language_info?.name) ?? plain(n.metadata?.kernelspec?.language) ?? "python";
  const cells: NotebookCell[] = [];
  for (const c of n.cells.slice(0, 2000)) {
    if (!c || typeof c !== "object") continue;
    const cell = c as { cell_type?: string; source?: unknown; outputs?: unknown[] };
    const kind = cell.cell_type === "markdown" ? "markdown" : cell.cell_type === "code" ? "code" : "raw";
    const outputs: NotebookOutput[] = [];
    for (const o of Array.isArray(cell.outputs) ? cell.outputs : []) {
      if (!o || typeof o !== "object") continue;
      const out = o as { output_type?: string; text?: unknown; data?: Record<string, unknown>; ename?: string; evalue?: string; traceback?: unknown };
      if (out.output_type === "stream") outputs.push({ kind: "text", text: joined(out.text) });
      else if (out.output_type === "error") outputs.push({ kind: "text", text: `${out.ename ?? "Error"}: ${out.evalue ?? ""}` });
      else if (out.data) {
        const png = joined(out.data["image/png"]);
        const jpeg = joined(out.data["image/jpeg"]);
        if (png) outputs.push({ kind: "image", mime: "image/png", data: png.replace(/\s/g, "") });
        else if (jpeg) outputs.push({ kind: "image", mime: "image/jpeg", data: jpeg.replace(/\s/g, "") });
        else if (out.data["text/plain"] != null) outputs.push({ kind: "text", text: joined(out.data["text/plain"]) });
      }
    }
    cells.push({ kind, source: joined(cell.source), outputs });
  }
  return { cells, language };
}
