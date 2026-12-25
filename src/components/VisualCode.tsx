// A visual's code as the agent wrote it, to read and copy: the right side's
// Code panel, or under the visual where there are no panels (lib/visual-code.ts).
// It is only ever text here (textContent, then highlight.js over it); what runs
// is the card's sandboxed frame.
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, Copy, PictureInPicture2 } from "lucide-react";
import { useT } from "../i18n";
import { ICON_BTN } from "@/lib/chrome";
import { toastError } from "@/lib/error-text";
import { highlightIn } from "@/lib/highlight";
import { cn } from "@/lib/utils";
import { codeKind, type VisualCodeRef } from "@/lib/visual-code";
import type { VisualUpdate } from "@/lib/visuals";
import { PanelHead, PanelHeadContext } from "./PanelHead";

type Loaded = { title: string; code: string };

/** the visual's code, read again when the agent updates it; null = not here yet */
function useVisualCode({ session, id, version }: VisualCodeRef): { got: Loaded | null; missing: boolean } {
  const [got, setGot] = useState<Loaded | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () =>
      void invoke<Loaded>("visual_code", { sessionId: session, id, version: version ?? null }).then(
        (v) => {
          if (!live) return;
          setGot(v);
          setMissing(false);
        },
        () => live && setMissing(true)
      );
    load();
    const un = listen<VisualUpdate>("visual-updated", (e) => {
      if (e.payload.session === session && e.payload.id === id) load();
    });
    return () => {
      live = false;
      void un.then((f) => f());
    };
  }, [session, id, version]);
  return { got, missing };
}

function CopyButton({ code }: { code: string | null }) {
  const t = useT();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  const label = t(done ? "chat.copied" : "visual.copyCode");
  return (
    <button
      type="button"
      className={cn(ICON_BTN, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40")}
      disabled={!code}
      title={label}
      aria-label={label}
      onClick={() => code && void navigator.clipboard.writeText(code).then(() => setDone(true), (e) => toastError(e))}
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
    </button>
  );
}

/** the code itself, wrapped: agents write long lines and a panel is narrow */
function CodeText({ code, label }: { code: string; label: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const pre = ref.current;
    if (!pre) return;
    // made by hand: highlight.js rewrites its children, which React must not own
    const el = document.createElement("code");
    el.className = "language-xml";
    el.textContent = code;
    pre.replaceChildren(el);
    void highlightIn(pre.parentElement!);
  }, [code]);
  return (
    <div className="hl-view">
      <pre ref={ref} aria-label={label} className="select-text whitespace-pre-wrap [overflow-wrap:anywhere] px-3 py-2.5 font-mono text-label leading-relaxed" />
    </div>
  );
}

function Body({ got, missing }: { got: Loaded | null; missing: boolean }) {
  const t = useT();
  if (missing) return <p className="px-3 py-2.5 text-body text-muted-foreground">{t("visual.codeMissing")}</p>;
  return got ? <CodeText code={got.code} label={t("visual.code")} /> : null;
}

/** the right side's panel */
export function VisualCodePanel({ visual }: { visual: VisualCodeRef }) {
  const t = useT();
  const { got, missing } = useVisualCode(visual);
  const { popOut } = useContext(PanelHeadContext);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [visual.session, visual.id, visual.version]);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-visual-code={visual.id}>
      <PanelHead
        lead={
          // (a press on it is a press on the header, which moves the window)
          <span className="pointer-events-none flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate text-label font-medium">{got?.title || t("visual.untitled")}</span>
            {got && <span className="shrink-0 text-caption text-muted-foreground">{codeKind(got.code)}</span>}
          </span>
        }
        tools={
          <>
            <CopyButton code={got?.code ?? null} />
            {popOut && (
              <button type="button" className={ICON_BTN} title={t("ws.dock.popOut")} aria-label={t("ws.dock.popOut")} onClick={popOut}>
                <PictureInPicture2 aria-hidden />
              </button>
            )}
          </>
        }
      />
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto">
        <Body got={got} missing={missing} />
      </div>
    </div>
  );
}

/** under the visual, in the card */
export function VisualCodeInline({ visual }: { visual: VisualCodeRef }) {
  const { got, missing } = useVisualCode(visual);
  return (
    <div className="relative border-t border-border" data-visual-code={visual.id}>
      <div className="absolute right-2 top-1.5 z-10 rounded-md bg-card">
        <CopyButton code={got?.code ?? null} />
      </div>
      <div className="max-h-96 overflow-y-auto pr-8">
        <Body got={got} missing={missing} />
      </div>
    </div>
  );
}
