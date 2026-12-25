// Mermaid draws in a hidden frame of its own, never in the app's document.
// Checked 2026-12-02 in Chromium and WKWebView: with every mermaid-safe.ts
// setting in place, drawing a `.mmd` in the app's document still fetched
// remote URLs before anything was sanitized — a flowchart image shape
// (`A@{ img: … }`, a `new Image()`), an `<img>` beside `$$…$$` in a sequence
// message (KaTeX measuring), a participant's `properties` icon (an SVG
// `<image>`), an architecture service's icon text. In the frame, Mermaid's
// `document` and `Image` are the frame's, and the frame's CSP (MERMAID_FRAME_CSP)
// loads no picture, font or style but its own: what the drawing asks for is
// refused, whatever feature asks. The drawn SVG comes back as text and is
// cleaned by the app (cleanMermaidSvg) before it is shown.
import entryUrl from "virtual:mermaid-entry-url";
import { MERMAID_FRAME_CSP, mermaidConfig } from "./mermaid-safe";

type MermaidApi = {
  initialize(config: unknown): void;
  render(id: string, text: string): Promise<{ svg: string }>;
};
type FrameWindow = Window & { rvMermaid?: MermaidApi; JSON: JSON };

let frame: Promise<FrameWindow> | null = null;

/** The frame: no `src`, so it keeps the empty `about:blank` document it
 *  starts with (a `srcdoc` would navigate to `about:srcdoc`, which the
 *  navigation guard cancels for frames on macOS: nav_guard.rs). That document
 *  shares the app's CSP; the frame's own goes in first, then Mermaid
 *  (lib/mermaid-entry.ts) as a module script. */
function drawingFrame(): Promise<FrameWindow> {
  frame ??= new Promise<FrameWindow>((resolve, reject) => {
    const f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    // laid out (Mermaid measures its text) but never seen or reached
    f.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0;visibility:hidden;pointer-events:none";
    document.body.append(f);
    const fail = () => {
      f.remove();
      reject(new Error("Mermaid did not load"));
    };
    const win = f.contentWindow as FrameWindow | null;
    const doc = f.contentDocument;
    if (!win || !doc) return fail();
    const head = doc.head ?? doc.documentElement.appendChild(doc.createElement("head"));
    const csp = doc.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    csp.content = MERMAID_FRAME_CSP;
    head.append(csp);
    const script = doc.createElement("script");
    script.type = "module";
    script.src = new URL(entryUrl, location.href).href;
    script.onload = () => (win.rvMermaid ? resolve(win) : fail());
    script.onerror = fail;
    head.append(script);
  });
  // a frame that failed is made again on the next drawing
  frame.catch(() => {
    frame = null;
  });
  return frame;
}

let queue: Promise<unknown> = Promise.resolve();
let seq = 0;

/** The SVG text Mermaid draws for `text`, drawn in the frame. One drawing at
 *  a time: `initialize` is global to Mermaid. */
export function drawMermaid(text: string, dark: boolean): Promise<string> {
  const run = queue.then(async () => {
    const win = await drawingFrame();
    // the settings as the frame's own objects (Mermaid merges them)
    win.rvMermaid!.initialize(win.JSON.parse(JSON.stringify(mermaidConfig(dark))));
    const { svg } = await win.rvMermaid!.render(`rv-mermaid-${++seq}`, text);
    return String(svg);
  });
  queue = run.catch(() => {});
  return run;
}
