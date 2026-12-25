// A subagent's own transcript in a drawer (backend subagent_thread.rs): what
// it was asked, its replies and the tools it ran, read-only. Opened from the
// live agents card, the sidebar's subagent rows or a finished turn's list
// (lib/subagent-thread.ts); read again every few seconds while it is open, so
// a running subagent's transcript grows.
import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Loader2, RotateCw, Wrench } from "lucide-react";
import { api, type ChatMsg, type SubagentThread as Thread } from "../api";
import { useT, tt } from "../i18n";
import { renderMarkdown } from "@/lib/markdown";
import { codeHandlers } from "@/lib/code-controls";
import { highlightIn } from "@/lib/highlight";
import { stripInvisible } from "@/lib/untrusted";
import { ICON_BTN_SM } from "@/lib/chrome";
import { closeSubagent, readTickets, useOpenSubagent } from "@/lib/subagent-thread";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useLast } from "@/lib/use-last";

const REFRESH_MS = 4000;

function errorText(e: unknown): string {
  const m = /subagent:([a-z-]+)/.exec(String(e));
  const known = ["not-found", "unsupported", "no-account", "no-session", "bad-id"];
  return m && known.includes(m[1]) ? tt(`sub.err.${m[1]}` as "sub.err.not-found") : String(e);
}

function Row({ m }: { m: ChatMsg }) {
  const t = useT();
  const html = useMemo(() => (m.role === "agent" ? renderMarkdown(stripInvisible(m.text)) : ""), [m.role, m.text]);
  if (m.role === "user")
    return (
      <div className="rounded-lg border border-border bg-panel px-3 py-2">
        <div className="mb-1 text-caption font-medium text-muted-foreground">{t("sub.asked")}</div>
        <div className="whitespace-pre-wrap break-words text-body">{stripInvisible(m.text)}</div>
      </div>
    );
  if (m.role === "tool")
    return (
      <div className="flex items-start gap-2 px-1 text-label text-muted-foreground">
        <Wrench className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 break-words">
          <span className="font-medium text-foreground">{m.kind}</span> <span className="text-label">{stripInvisible(m.text)}</span>
        </span>
      </div>
    );
  return <div className="msg-body px-1 text-body" {...codeHandlers()} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The drawer for the session `sessionId` (each chat draws its own). */
export function SubagentThreadDrawer({ sessionId }: { sessionId: string }) {
  const t = useT();
  const open = useOpenSubagent();
  const mine = open?.sessionId === sessionId ? open : null;
  const [thread, setThread] = useState<Thread | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const body = useRef<HTMLDivElement>(null);

  // A read's answer counts only while it is the latest one for the subagent on
  // screen: a slower read of the previous subagent (or a quiet refresh still in
  // flight) is dropped instead of filling this drawer.
  const tickets = useRef(readTickets()).current;
  // The read still waiting for its answer, if any. A quiet refresh never
  // replaces it: a read slower than REFRESH_MS would otherwise be made stale
  // by every tick and nothing would ever land (a spinner forever, a failed
  // first read's error never shown). A manual refresh or another subagent
  // still replaces it.
  const inFlight = useRef<number | null>(null);

  const load = useMemo(
    () => (quiet: boolean) => {
      if (!mine) return;
      if (quiet && inFlight.current !== null) return;
      const ticket = tickets.begin();
      inFlight.current = ticket;
      if (!quiet) setLoading(true);
      api
        .subagentThread(mine.sessionId, mine.id)
        .then(
          (th) => {
            if (!tickets.current(ticket)) return;
            setThread(th);
            setErr(null);
          },
          (e) => {
            if (!tickets.current(ticket)) return;
            if (!quiet) setErr(e);
          }
        )
        .finally(() => {
          if (!tickets.current(ticket)) return;
          inFlight.current = null;
          setLoading(false);
        });
    },
    [mine, tickets]
  );

  useEffect(() => {
    // a closing sheet keeps the transcript it showed while it slides out
    // (cleared when another subagent opens; the cleanup below stops loading)
    if (!mine) return;
    tickets.invalidate();
    inFlight.current = null;
    setThread(null);
    setErr(null);
    setLoading(false);
    load(false);
    const timer = window.setInterval(() => !document.hidden && load(true), REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      tickets.invalidate();
      inFlight.current = null;
    };
  }, [mine, load, tickets]);

  useEffect(() => {
    if (body.current) void highlightIn(body.current);
  }, [thread]);

  // drawn from the last subagent while the sheet slides out (lib/use-last.ts)
  const shownMine = useLast(mine);
  const name = thread?.name || shownMine?.name || t("sub.title");
  const description = thread?.description || shownMine?.description || "";

  return (
    <Sheet open={!!mine} onOpenChange={(o) => !o && closeSubagent()}>
      <SheetContent side="right" className="w-[min(36rem,92vw)] gap-0 p-0 sm:max-w-none" data-testid="subagent-thread">
        <SheetHeader className="gap-1 border-b border-border pr-12">
          <SheetTitle className="flex items-center gap-2 text-body">
            <Bot className="size-4 shrink-0" aria-hidden />
            <span className="truncate">{description || name}</span>
          </SheetTitle>
          <SheetDescription className="text-label">
            {description && name !== description ? `${name} · ` : ""}
            {t("sub.lead")}
          </SheetDescription>
          <div className="flex justify-end">
            <button type="button" className={ICON_BTN_SM} onClick={() => load(false)} aria-label={t("sub.refresh")} title={t("sub.refresh")}>
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCw className="size-3.5" />}
            </button>
          </div>
        </SheetHeader>
        <div ref={body} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-label={name}>
          {err ? (
            <p className="text-label text-warn">{errorText(err)}</p>
          ) : !thread ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : thread.messages.length === 0 ? (
            <p className="text-label text-muted-foreground">{t("sub.empty")}</p>
          ) : (
            <>
              {thread.dropped > 0 && <p className="text-label text-muted-foreground">{t("sub.dropped", { n: thread.dropped })}</p>}
              {thread.messages.map((m, i) => (
                <Row key={i} m={m} />
              ))}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
