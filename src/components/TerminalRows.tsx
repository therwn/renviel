// The chats started in the terminal, under a project the person put in the
// session list (lib/projects.ts). They are listed, not copied: a click brings
// one in as a session (App openTerminalChat) and it goes on where it was.
import { useState, type ReactNode } from "react";
import { Loader2, SquareTerminal } from "lucide-react";
import type { TerminalSession } from "../api";
import { currentLang, useT } from "../i18n";
import { providerName } from "../providers";
import { terminalRows } from "@/lib/projects";
import { shortAgo } from "@/lib/session-row";

export function TerminalRows({
  chats,
  now,
  open,
  fold,
  accountOf,
  onOpen,
}: {
  /** newest first */
  chats: readonly TerminalSession[];
  now: number;
  /** the line that holds the older ones is open */
  open: boolean;
  /** draws that line */
  fold: (label: string) => ReactNode;
  /** the account one goes on with; `own` = of the chat's own provider, whose
   *  CLI has the conversation (another one gets a note of it) */
  accountOf: (chat: TerminalSession) => { name: string; own: boolean } | null;
  /** brings one in and shows it */
  onOpen: (chat: TerminalSession) => Promise<unknown>;
}) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const { shown, more } = terminalRows(chats, now);
  const row = (c: TerminalSession) => {
    const key = `${c.provider}:${c.id}`;
    const goes = accountOf(c);
    const ago = shortAgo(c.updated_at * 1000, now, currentLang());
    return (
      <div key={key} className="mx-2">
        <button
          type="button"
          data-terminal-chat={key}
          aria-busy={busy === key || undefined}
          aria-label={t("sidebar.term.row", { title: c.title, provider: providerName(c.provider), ago })}
          title={t(goes ? (goes.own ? "sidebar.term.tip" : "sidebar.term.tipNote") : "sidebar.term.tipNone", { title: c.title, provider: providerName(c.provider), account: goes?.name ?? "" })}
          onClick={async () => {
            // one at a time: a second press would bring the chat in twice
            if (busy) return;
            setBusy(key);
            try {
              await onOpen(c);
            } finally {
              setBusy(null);
            }
          }}
          className="grid min-h-[30px] w-full min-w-0 grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-[9px] rounded-md px-2 py-[5px] text-left text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {busy === key ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <SquareTerminal className="size-3.5" aria-hidden />}
          <span className="min-w-0 truncate text-body">{c.title}</span>
          <span className="text-caption tabular-nums">{ago}</span>
        </button>
      </div>
    );
  };
  return (
    <>
      {shown.map(row)}
      {more.length > 0 && fold(open ? t("sidebar.term.fewer") : t("sidebar.term.more", { n: more.length }))}
      {open && more.map(row)}
    </>
  );
}
