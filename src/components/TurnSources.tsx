import { memo, useId, useMemo, useState } from "react";
import { BookOpenText, ExternalLink } from "lucide-react";
import type { ChatMsg } from "../api";
import { useT } from "../i18n";
import { sourceHost, turnSources } from "@/lib/sources";
import { Chevron, Disclosure } from "./AgentCard";

/** a site's mark without fetching anything: the first letter of its name,
 *  monochrome in the text colour */
function SiteMark({ url, className = "" }: { url: string; className?: string }) {
  const host = sourceHost(url).replace(/^www\./, "");
  return (
    <span
      className={`grid size-5 shrink-0 place-items-center rounded-full border border-border bg-background text-caption font-semibold uppercase text-muted-foreground ${className}`}
      aria-hidden
    >
      {host.charAt(0) || "·"}
    </span>
  );
}

/** The pages the turn's answer rests on, under it: one line that says how
 *  many (closed until the person opens it), and the list behind it — a
 *  numbered row per page with its title and host. A click opens the page
 *  like a link in the answer: in the in-app browser, ⌘/Ctrl-click outside.
 *  No favicons: fetching one would tell each site that this app looked
 *  at it. */
export const TurnSources = memo(function TurnSources({
  msgs,
  idx,
  onOpen,
  onOpenOutside,
}: {
  msgs: ChatMsg[];
  idx: number;
  onOpen: (url: string) => void;
  onOpenOutside: (url: string) => void;
}) {
  const t = useT();
  const sources = useMemo(() => turnSources(msgs, idx), [msgs, idx]);
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!sources.length) return null;
  return (
    <div className="ml-10 w-full max-w-[min(92%,34rem)] self-start">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={t("chat.sources.aria", { n: sources.length })}
        onClick={() => setOpen((o) => !o)}
        className="-ml-1.5 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-label text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <BookOpenText className="size-4 shrink-0" aria-hidden />
        <span className="font-medium">{t("chat.sources.title")}</span>
        {/* the sites, a few marks deep */}
        <span className="flex items-center" aria-hidden>
          {sources.slice(0, 4).map((s, i) => (
            <SiteMark key={s.url} url={s.url} className={i > 0 ? "-ml-1.5" : ""} />
          ))}
        </span>
        <span className="rounded-full bg-secondary px-1.5 py-px text-caption tabular-nums leading-4">{sources.length}</span>
        <Chevron open={open} className="size-3.5" />
      </button>
      <Disclosure open={open} id={listId}>
        <ul className="mt-1 flex flex-col items-start gap-0.5">
          {sources.map((s, i) => (
            <li key={s.url} className="flex max-w-full min-w-0">
              <a
                href={s.url}
                title={s.title ? `${s.title}\n${s.url}` : s.url}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.metaKey || e.ctrlKey) onOpenOutside(s.url);
                  else onOpen(s.url);
                }}
                className="group flex min-w-0 max-w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-body transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-secondary text-caption tabular-nums text-muted-foreground">
                  {i + 1}
                </span>
                <SiteMark url={s.url} />
                <span className="min-w-0 truncate">
                  <span className="font-medium">{s.title || sourceHost(s.url)}</span>
                  {s.title && <span className="ml-2 text-label text-muted-foreground">{sourceHost(s.url)}</span>}
                </span>
                <ExternalLink
                  className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                  aria-hidden
                />
              </a>
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
});
