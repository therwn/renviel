import { useEffect, useRef, useState } from "react";
import { Loader2, MessagesSquare, Square, X } from "lucide-react";
import { useT, type I18nKey } from "../i18n";
import { renderMarkdown } from "@/lib/markdown";
import { codeHandlers } from "@/lib/code-controls";
import { askSide, dropSideQuote, openSide, stopSide, useSideThread, type SideNoteWhy } from "@/lib/side-chat";
import { splitQuotes } from "@/lib/quotes";
import { cn } from "@/lib/utils";
import { QuotedText } from "./Quotes";

/** the line under an answer from the note, by why the note (side_chat.rs `NoteWhy`) */
const NOTE_LINE: Record<SideNoteWhy, I18nKey> = {
  long: "side.fromNoteLong",
  unknown: "side.fromNoteUnknown",
  fork_failed: "side.fromNoteFailed",
  running: "side.fromNoteRunning",
  edited: "side.fromNoteEdited",
};

/** a question typed with quotes in front of it (`/btw` with quotes waiting)
 *  reads like one asked about a part: the quote, then the question */
function asRead(x: { question: string; quote?: string }): { question: string; quote?: string } {
  const { quoted, own } = splitQuotes(x.question);
  return !x.quote && quoted && own ? { question: own, quote: quoted } : x;
}

/** The side questions of one session (lib/side-chat.ts): a card above the
 *  composer while open. Answers stay out of the transcript. */
export function SideChat({ sessionId }: { sessionId: string }) {
  const t = useT();
  const thread = useSideThread(sessionId);
  const [q, setQ] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const busy = thread.items.some((x) => x.answer === null && !x.error);
  useEffect(() => {
    if (thread.open) input.current?.focus();
    // (a part of an answer picked while the panel is open: on to the question)
  }, [thread.open, thread.quote]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [thread.items]);
  if (!thread.open) return null;
  const ask = () => {
    if (!q.trim() || busy) return;
    void askSide(sessionId, q);
    setQ("");
  };
  return (
    <div
      className="mb-2 flex max-h-[45vh] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.06)]"
      data-testid="side-chat"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          openSide(sessionId, false);
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <MessagesSquare className="size-3.5 text-muted-foreground" aria-hidden />
        <span className="text-body font-semibold">{t("side.title")}</span>
        <span className="truncate text-label text-muted-foreground">{t("side.note")}</span>
        <button
          type="button"
          title={t("side.close")}
          aria-label={t("side.close")}
          onClick={() => openSide(sessionId, false)}
          className="ml-auto grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2.5">
        {thread.items.length === 0 && <p className="text-label text-muted-foreground">{t("side.empty")}</p>}
        {thread.items.map((it) => ({ ...it, ...asRead(it) })).map((x) => (
          <div key={x.id} className="space-y-1.5">
            {x.quote && <QuotedText text={x.quote} className="border-l-2 border-muted-foreground/50 pl-2.5 text-label text-muted-foreground" />}
            <p className="text-body font-medium">{x.question}</p>
            {x.error ? (
              <p className="text-label text-warn">{x.error.includes("stopped") ? t("side.stopped") : x.error}</p>
            ) : x.answer === null ? (
              <p className="flex items-center gap-1.5 text-label text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> {t("side.thinking")}
              </p>
            ) : (
              <>
                <div className="msg-body text-body leading-relaxed" {...codeHandlers()} dangerouslySetInnerHTML={{ __html: renderMarkdown(x.answer) }} />
                {/* what the answer knew: the whole conversation (a fork of the
                    CLI's own session, read again in full) or the session's
                    summary note, and why the note when a fork was possible */}
                <p className="text-label text-muted-foreground" data-testid="side-source">
                  {t(x.forked ? "side.forked" : ((x.note && NOTE_LINE[x.note]) ?? "side.fromNote"))}
                </p>
              </>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
      {thread.quote && (
        <div className="flex items-start gap-1 border-t border-border/70 px-3 pt-2 text-label text-muted-foreground" data-testid="side-quote">
          <QuotedText text={thread.quote} className="flex-1 border-l-2 border-muted-foreground/50 pl-2.5" />
          <button
            type="button"
            title={t("quote.remove")}
            aria-label={t("quote.remove")}
            onClick={() => {
              dropSideQuote(sessionId);
              input.current?.focus();
            }}
            className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
      <div className={cn("flex items-end gap-2 px-3 py-2", !thread.quote && "border-t border-border/70")}>
        <textarea
          ref={input}
          rows={1}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              ask();
            }
          }}
          placeholder={t(thread.quote ? "quote.sidePlaceholder" : "side.placeholder")}
          className="max-h-24 min-h-7 flex-1 resize-none bg-transparent py-1 text-body outline-none [field-sizing:content]"
        />
        {busy ? (
          <button
            type="button"
            onClick={() => stopSide(sessionId)}
            className={cn("flex h-7 items-center gap-1 rounded-md border border-border px-2 text-label hover:bg-accent")}
          >
            <Square className="size-3" /> {t("side.stop")}
          </button>
        ) : (
          <button
            type="button"
            disabled={!q.trim()}
            onClick={ask}
            className="h-7 rounded-md bg-foreground px-2.5 text-label font-medium text-background disabled:bg-secondary disabled:text-muted-foreground"
          >
            {t("side.ask")}
          </button>
        )}
      </div>
    </div>
  );
}
