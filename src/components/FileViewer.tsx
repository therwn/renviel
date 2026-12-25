// Viewers for files the code editor doesn't show (EditorView): PDF (the
// engine's own viewer in a frame), pictures, audio, video, CSV / TSV tables,
// Mermaid diagrams and Jupyter notebooks. The bytes come from
// `read_file_bytes` (≤ 64 MB) and are shown through a blob: URL; nothing the
// file holds runs: a notebook's HTML / JS outputs are left out, a Mermaid
// diagram renders in strict mode, in a frame of its own, and its SVG is
// sanitised.
import { cleanMermaidSvg } from "@/lib/mermaid-safe";
import { drawMermaid } from "@/lib/mermaid-frame";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Loader2 } from "lucide-react";
import { useT } from "../i18n";
import { renderMarkdown } from "@/lib/markdown";
import { highlightIn } from "@/lib/highlight";
import { mimeOf, notebookCells, parseDelimited, type ViewerKind } from "@/lib/file-viewers";

async function readBytes(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("read_file_bytes", { path });
}

function useBytes(path: string) {
  const [state, setState] = useState<{ bytes: ArrayBuffer | null; err: string | null }>({ bytes: null, err: null });
  useEffect(() => {
    let dead = false;
    setState({ bytes: null, err: null });
    readBytes(path).then(
      (b) => !dead && setState({ bytes: b, err: null }),
      (e) => !dead && setState({ bytes: null, err: String(e) })
    );
    return () => {
      dead = true;
    };
  }, [path]);
  return state;
}

function useBlobUrl(bytes: ArrayBuffer | null, mime: string): string | null {
  const url = useMemo(() => (bytes ? URL.createObjectURL(new Blob([bytes], { type: mime })) : null), [bytes, mime]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return url;
}

const ROW_H = 26;

function Table({ text, sep }: { text: string; sep: string }) {
  const t = useT();
  const { rows, more } = useMemo(() => parseDelimited(text, sep), [text, sep]);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [head, ...body] = rows;
  const first = Math.max(0, Math.floor(top / ROW_H) - 10);
  const last = Math.min(body.length, Math.ceil((top + height) / ROW_H) + 10);
  const cols = Math.max(0, ...rows.slice(0, 200).map((r) => r.length));
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="table-viewer">
      <div ref={ref} className="min-h-0 flex-1 overflow-auto font-mono text-label" onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        <table className="border-separate border-spacing-0">
          <thead className="sticky top-0 z-10 bg-panel">
            <tr>
              <th className="border-b border-r border-border px-2 text-right text-muted-foreground">#</th>
              {Array.from({ length: cols }, (_, i) => (
                <th key={i} className="max-w-72 truncate border-b border-r border-border px-2 py-1 text-left font-semibold">
                  {head?.[i] ?? ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr style={{ height: first * ROW_H }} />
            {body.slice(first, last).map((r, i) => (
              <tr key={first + i} style={{ height: ROW_H }}>
                <td className="border-b border-r border-border px-2 text-right text-muted-foreground tabular-nums">{first + i + 1}</td>
                {Array.from({ length: cols }, (_, c) => (
                  <td key={c} className="max-w-72 truncate border-b border-r border-border px-2" title={r[c]}>
                    {r[c] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
            <tr style={{ height: (body.length - last) * ROW_H }} />
          </tbody>
        </table>
      </div>
      <div className="shrink-0 border-t border-border px-3 py-1 text-caption text-muted-foreground">
        {t("view.rows", { n: body.length })}
        {more > 0 && ` · ${t("view.rowsMore", { n: more })}`}
      </div>
    </div>
  );
}

/** the `.dark` class on <html>, followed */
function useDarkTheme(): boolean {
  const read = () => document.documentElement.classList.contains("dark");
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(read()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

function Mermaid({ text }: { text: string }) {
  const t = useT();
  const [svg, setSvg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const dark = useDarkTheme();
  useEffect(() => {
    let dead = false;
    setSvg(null);
    setErr(null);
    // drawn in a frame that loads nothing remote, with settings a directive
    // can't change (lib/mermaid-frame.ts, lib/mermaid-safe.ts)
    void drawMermaid(text, dark)
      .then((svg) => {
        // no link, image or remote url() survives in what is shown
        const clean = cleanMermaidSvg(svg);
        if (!dead) setSvg(clean);
      })
      .catch((e) => !dead && setErr(String(e?.message ?? e)));
    return () => {
      dead = true;
    };
  }, [text, dark]);
  if (err) return <p className="p-4 text-label text-destructive">{t("view.mermaidError", { error: err.slice(0, 300) })}</p>;
  if (!svg) return <Loader2 className="m-4 size-4 animate-spin text-muted-foreground" />;
  return <div className="h-full overflow-auto p-4 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full" data-testid="mermaid-viewer" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function Notebook({ text }: { text: string }) {
  const t = useT();
  const nb = useMemo(() => notebookCells(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) void highlightIn(ref.current);
  }, [nb]);
  if (!nb) return <p className="p-4 text-label text-destructive">{t("view.notebookBad")}</p>;
  return (
    <div ref={ref} className="h-full space-y-3 overflow-auto p-4" data-testid="notebook-viewer">
      {nb.cells.map((c, i) => (
        <div key={i} className="space-y-1.5">
          {c.kind === "markdown" ? (
            <div className="msg-body text-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(c.source) }} />
          ) : (
            <pre className="overflow-x-auto rounded-md border border-border bg-panel p-2.5 font-mono text-label">
              <code className={c.kind === "code" ? `language-${nb.language}` : undefined}>{c.source}</code>
            </pre>
          )}
          {c.outputs.map((o, j) =>
            o.kind === "image" ? (
              <img key={j} src={`data:${o.mime};base64,${o.data}`} alt="" className="max-w-full rounded-md bg-white" />
            ) : (
              <pre key={j} className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-label text-muted-foreground">
                {o.text}
              </pre>
            )
          )}
        </div>
      ))}
    </div>
  );
}

export function FileViewer({ path, kind }: { path: string; kind: ViewerKind }) {
  const t = useT();
  const { bytes, err } = useBytes(path);
  const mime = mimeOf(path);
  const url = useBlobUrl(kind === "pdf" || kind === "image" || kind === "audio" || kind === "video" ? bytes : null, mime);
  const text = useMemo(() => (bytes && (kind === "table" || kind === "mermaid" || kind === "notebook") ? new TextDecoder().decode(bytes) : null), [bytes, kind]);
  if (err)
    return (
      <p className="p-4 text-label text-destructive">
        {err.includes("view:too-large")
          ? t("view.tooLarge")
          : err.includes("file:dot-dot")
            ? t("panel.editor.err.dotDot")
            : err.includes("file:remote")
              ? t("panel.editor.err.remote")
              : err}
      </p>
    );
  if (!bytes) return <Loader2 className="m-4 size-4 animate-spin text-muted-foreground" />;
  switch (kind) {
    case "pdf":
      return url ? <iframe src={url} title={path} className="size-full border-0 bg-white" data-testid="pdf-viewer" /> : null;
    case "image":
      return url ? (
        <div className="flex size-full items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-4">
          <img src={url} alt={path} className="max-h-full max-w-full object-contain" data-testid="image-viewer" />
        </div>
      ) : null;
    case "audio":
      return url ? (
        <div className="flex size-full items-center justify-center p-6">
          <audio src={url} controls className="w-full max-w-lg" data-testid="audio-viewer" />
        </div>
      ) : null;
    case "video":
      return url ? (
        <div className="flex size-full items-center justify-center bg-black">
          <video src={url} controls className="max-h-full max-w-full" data-testid="video-viewer" />
        </div>
      ) : null;
    case "table":
      return <Table text={text ?? ""} sep={/\.tsv$/i.test(path) ? "\t" : ","} />;
    case "mermaid":
      return <Mermaid text={text ?? ""} />;
    case "notebook":
      return <Notebook text={text ?? ""} />;
  }
}
