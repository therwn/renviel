// Claude Code's `/usage` answer drawn as meters (owner, 2026-10-27: it came as
// a paragraph): one bar per limit window with how much is used and when it
// resets, then the recent periods. The CLI's own words stay (the window names,
// the reset times); the rest of its text follows, smaller.
import { Gauge } from "lucide-react";
import { useT } from "@/i18n";
import { usageTone, type UsageReply } from "@/lib/claude-usage";
import { cn } from "@/lib/utils";

export function UsageMeters({ usage }: { usage: UsageReply }) {
  const t = useT();
  return (
    <div className="space-y-3">
      {usage.lead && <p className="text-body leading-relaxed">{usage.lead}</p>}
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-body font-medium">
          <Gauge className="size-3.5 text-muted-foreground" aria-hidden />
          {t("chat.usageReply.title")}
        </div>
        <ul className="space-y-3.5 px-4 py-3.5">
          {usage.windows.map((w) => {
            const tone = usageTone(w.used);
            return (
              <li key={w.name}>
                <div className="flex items-baseline gap-2 text-body">
                  <span lang="en" className="min-w-0 flex-1 truncate">
                    {w.name}
                  </span>
                  <span className={cn("shrink-0 tabular-nums font-medium", tone === "warn" && "text-warn", tone === "full" && "text-destructive")}>
                    {t("chat.usageReply.used", { n: Math.round(w.used) })}
                  </span>
                </div>
                <div
                  className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary"
                  role="meter"
                  aria-label={w.name}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(w.used)}
                >
                  <div
                    className={cn("h-full rounded-full", tone === "ok" ? "bg-foreground/70" : tone === "warn" ? "bg-warn" : "bg-destructive")}
                    style={{ width: `${Math.max(w.used > 0 ? 2 : 0, w.used)}%` }}
                  />
                </div>
                {w.resets && (
                  <div lang="en" className="mt-1 text-caption text-muted-foreground">
                    {t("chat.usageReply.resets", { when: w.resets })}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {usage.periods.length > 0 && (
          <div className="grid gap-1 border-t border-border px-4 py-2.5 text-label text-muted-foreground">
            {usage.periods.map((p) => (
              <div key={p} lang="en" className="tabular-nums">
                {p}
              </div>
            ))}
          </div>
        )}
      </div>
      {usage.rest && <p className="text-label leading-relaxed text-muted-foreground">{usage.rest}</p>}
    </div>
  );
}
