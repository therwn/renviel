import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, CircleCheck, CircleSlash, CircleX, Clock, ExternalLink } from "lucide-react";
import { api, type CheckRun } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { checkDuration, fmtCheckDuration, groupChecks, type CheckGroup } from "@/lib/pr";

// A pull request's checks by name, in the Changes panel (PrPanel.tsx) and in
// the inbox (PrInboxView.tsx).

const GROUP_KEY = {
  fail: "ws.pr.group.fail",
  pending: "ws.pr.group.pending",
  pass: "ws.pr.group.pass",
  other: "ws.pr.group.other",
} as const;

function CheckIcon({ bucket }: { bucket: string }) {
  if (bucket === "pass") return <CircleCheck className="size-3.5 shrink-0 text-ok" aria-hidden />;
  if (bucket === "fail") return <CircleX className="size-3.5 shrink-0 text-destructive" aria-hidden />;
  if (bucket === "pending") return <Clock className="size-3.5 shrink-0 text-warn" aria-hidden />;
  return <CircleSlash className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
}

function CheckRow({ c }: { c: CheckRun }) {
  const t = useT();
  const ms = checkDuration(c);
  return (
    <button
      type="button"
      disabled={!c.link}
      onClick={() => void api.openUrl(c.link).catch(() => {})}
      title={`${c.workflow ? `${c.workflow} / ` : ""}${c.name}${c.description ? ` — ${c.description}` : ""}\n${t("ws.pr.check.open")}`}
      className="group flex w-full items-center gap-1.5 rounded px-2 py-[3px] text-left text-label hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
    >
      <CheckIcon bucket={c.bucket} />
      <span className="min-w-0 flex-1 truncate">{c.name}</span>
      {c.workflow && <span className="max-w-[38%] shrink truncate text-caption text-muted-foreground">{c.workflow}</span>}
      {ms != null && <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{fmtCheckDuration(ms)}</span>}
      {c.link && <ExternalLink className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-60" aria-hidden />}
    </button>
  );
}

/** The checks under their group headings: failing and pending open, the rest
 *  one click away. */
export function CheckList({ checks, className = "rounded-md border border-border bg-background/40 py-1" }: { checks: CheckRun[]; className?: string }) {
  const t = useT();
  const g = useMemo(() => groupChecks(checks), [checks]);
  const [open, setOpen] = useState<Record<CheckGroup, boolean>>({ fail: true, pending: true, pass: false, other: false });
  return (
    <div className={cn("mt-1", className)}>
      {(["fail", "pending", "pass", "other"] as const).map((k) =>
        g[k].length === 0 ? null : (
          <div key={k}>
            <button
              type="button"
              aria-expanded={open[k]}
              onClick={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}
              className="flex w-full items-center gap-1 px-2 py-0.5 text-caption font-medium text-muted-foreground hover:text-foreground"
            >
              {open[k] ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              {t(GROUP_KEY[k])} · {g[k].length}
            </button>
            {open[k] && g[k].map((c) => <CheckRow key={`${c.workflow}/${c.name}/${c.link}`} c={c} />)}
          </div>
        )
      )}
    </div>
  );
}
