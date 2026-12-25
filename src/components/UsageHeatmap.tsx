import { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../api";
import type { I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { Attribute, dayStart, fmtTok } from "@/lib/usage-stats";
import { dailyActivity, DayActivity, heatmapWeeks, levelOf, levelThresholds, streaks } from "@/lib/usage-heatmap";

// Settings → Usage: one square a day for the last 12 months, a calendar
// heatmap, always for every provider (the page's provider filter
// narrows the provider cards only). Hovering a square names the day in the
// line under the grid (no floating tooltip: 371 squares, a 550px page).

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;
export type HeatMetric = "msgs" | "tokens" | "cost";

const WEEKS = 53;
/** how strongly each level wears the tint (level 0 is the empty square) */
const SHADE = [0, 28, 48, 72, 100];

export function UsageHeatmap({
  sessions,
  attribute,
  now,
  locale,
  metric,
  money,
  T,
}: {
  sessions: Session[];
  attribute: Attribute;
  now: number;
  locale: string;
  metric: HeatMetric;
  money: (usd: number) => string;
  T: Tr;
}) {
  // Turkish weeks start on Monday, English (US) ones on Sunday
  const weekStart: 0 | 1 = locale.startsWith("tr") ? 1 : 0;
  const weeks = useMemo(() => heatmapWeeks(now, WEEKS, weekStart), [now, weekStart]);
  const first = weeks[0][0]!;
  // every provider: the page's provider filter narrows the provider cards only
  const days = useMemo(() => dailyActivity(sessions, first, attribute), [sessions, first, attribute]);
  const valueOf = (d: DayActivity | undefined) => (!d ? 0 : metric === "msgs" ? d.msgs : metric === "tokens" ? d.tokens : d.cost);
  const thresholds = useMemo(
    () => levelThresholds([...days.values()].map(valueOf)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [days, metric]
  );
  const active = useMemo(() => new Set([...days.keys()]), [days]);
  const { current, longest } = useMemo(() => streaks(active, now), [active, now]);
  const [hover, setHover] = useState<number | null>(null);

  // a narrow page scrolls the grid sideways: start at today, not a year ago
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, []);

  // a month's name above the first column that starts in it (none in the
  // first column when the next month follows within three: they'd overlap)
  const months = useMemo(() => {
    const out: { col: number; label: string }[] = [];
    let prev = -1;
    weeks.forEach((w, col) => {
      const m = new Date(w[0]!).getMonth();
      if (m !== prev) out.push({ col, label: new Date(w[0]!).toLocaleDateString(locale, { month: "short" }) });
      prev = m;
    });
    if (out.length > 1 && out[1].col - out[0].col < 3) out.shift();
    return out;
  }, [weeks, locale]);
  // Mon / Wed / Fri down the side
  const rowLabels = useMemo(
    () =>
      Array.from({ length: 7 }, (_, r) => {
        const day = weeks[1][r]!;
        const wd = new Date(day).getDay();
        return wd === 1 || wd === 3 || wd === 5 ? new Date(day).toLocaleDateString(locale, { weekday: "short" }) : "";
      }),
    [weeks, locale]
  );

  const shade = (level: number) =>
    level === 0 ? undefined : `color-mix(in oklab, var(--ring) ${SHADE[level]}%, transparent)`;
  const plural = (n: number, one: I18nKey, many: I18nKey) => T(n === 1 ? one : many, { n });

  const summary = [
    T("settings.usage.activeDaysYear", { n: active.size }),
    T("settings.usage.streakLongest", { n: longest }),
    T("settings.usage.streakCurrent", { n: current }),
  ];
  const dayLine = (day: number) => {
    const d = days.get(day);
    const date = new Date(day).toLocaleDateString(locale, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
    if (!d) return `${date} · ${T("settings.usage.dayNone")}`;
    return [
      date,
      plural(d.msgs, "settings.count.msgOne", "settings.count.msgMany"),
      T("settings.usage.tokensOf", { n: fmtTok(d.tokens) }),
      ...(d.cost > 0 ? [`≈ ${money(d.cost)}`] : []),
      plural(d.sessions, "settings.count.sessionOne", "settings.count.sessionMany"),
    ].join(" · ");
  };

  const cols = { gridTemplateColumns: `repeat(${WEEKS}, minmax(0, 1fr))` };
  return (
    <div className="rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
      <div ref={scroller} className="overflow-x-auto pb-1">
        <div className="flex min-w-[420px] gap-1.5">
          <div className="grid shrink-0 grid-rows-[auto_repeat(7,minmax(0,1fr))] gap-[3px] text-caption leading-none text-muted-foreground">
            <span className="h-3" />
            {rowLabels.map((l, r) => (
              <span key={r} className="flex items-center">
                {l}
              </span>
            ))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative mb-[3px] h-3 text-caption leading-none text-muted-foreground">
              {months.map((m) => (
                <span key={m.col} className="absolute top-0 whitespace-nowrap" style={{ left: `${(m.col / WEEKS) * 100}%` }}>
                  {m.label}
                </span>
              ))}
            </div>
            <div
              role="img"
              aria-label={T("settings.usage.heatmapAria", { summary: summary.join(", ") })}
              className="grid grid-flow-col grid-rows-7 gap-[3px]"
              style={cols}
              onMouseLeave={() => setHover(null)}
            >
              {weeks.flatMap((w, c) =>
                w.map((day, r) =>
                  day == null ? (
                    <span key={`${c}-${r}`} aria-hidden />
                  ) : (
                    <span
                      key={day}
                      aria-hidden
                      onMouseEnter={() => setHover(day)}
                      className={cn(
                        "aspect-square rounded-[2px] bg-foreground/[0.07] transition-shadow",
                        hover === day && "ring-1 ring-foreground/60",
                        day === dayStart(now) && hover !== day && "ring-1 ring-foreground/25"
                      )}
                      style={{ background: shade(levelOf(valueOf(days.get(day)), thresholds)) }}
                    />
                  )
                )
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-caption text-muted-foreground">
        <span className="min-w-0 truncate tabular-nums" aria-live="polite">
          {hover != null ? (
            <span className="text-foreground">{dayLine(hover)}</span>
          ) : (
            summary.join(" · ")
          )}
        </span>
        <span className="inline-flex shrink-0 items-center gap-[3px] text-caption" aria-hidden>
          <span className="mr-1">{T("settings.usage.less")}</span>
          {SHADE.map((_, l) => (
            <span key={l} className="size-2.5 rounded-[2px] bg-foreground/[0.07]" style={{ background: shade(l) }} />
          ))}
          <span className="ml-1">{T("settings.usage.more")}</span>
        </span>
      </div>
    </div>
  );
}
