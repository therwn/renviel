// A waiting update, at the bottom of the session list (owner, 2026-12-01):
// a picture — dotted hills drifting under the new version number,
// whose changed digits turn over from the old one — then a title and a line
// about the update, then Update and, unless the release is required, Remind
// me later. The app's edge light runs round it as it arrives.
//
// Installing happens in the card: the button fills from the left, its words
// turning over under the fill, the percent rolling at the right; a tick when
// it is full, then the window starts again (RelaunchCover). Turns that run
// are asked about first, in the title and the line (Update anyway / Install
// when they finish); a failed install says so and the button tries again.
// Remind me later lets the card sink and fade first (`upd-leave`), then
// hides it. The state lives in lib/update.ts; Settings → About shows the same
// card.
import { percent } from "@/lib/locale-number";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useT, type I18nKey } from "@/i18n";
import {
  installAfterTurns,
  pressUpdate,
  remindLater,
  updateAnyway,
  updateBlocked,
  UPDATE_NEEDS_MOVE,
  UPDATE_NEEDS_OWNER,
  updateProgress,
  useEasedFill,
  useUpdate,
  wakeSnooze,
  type UpdateState,
} from "@/lib/update";
import { reducedMotion } from "@/lib/appearance";
import { cn } from "@/lib/utils";
import { EdgeLight } from "./EdgeLight";
import { DotHills } from "./DotHills";

/** The version's head that stays, and the tail that turns over from the old
 *  version's (`0.0.3` + `7`→`8`). The same version (a newer build) turns
 *  nothing. */
export function versionRoll(from: string, to: string): { head: string; from: string; to: string } {
  if (from === to) return { head: to, from: "", to: "" };
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  // turn whole numbers, not half of one (0.0.9 → 0.0.10 turns "9" → "10")
  while (i > 0 && /\d/.test(to[i - 1])) i--;
  return { head: to.slice(0, i), from: from.slice(i), to: to.slice(i) };
}

/** what the card says, by phase */
export function cardWords(u: Pick<UpdateState, "phase" | "running" | "info"> & { error?: string | null }): {
  title: I18nKey;
  line: I18nKey;
  vars?: Record<string, string | number>;
} {
  const info = u.info;
  const same = !!info && info.version === info.current_version;
  switch (u.phase) {
    case "ask":
      return { title: u.running === 1 ? "update.card.askOne" : "update.card.askMany", line: "update.card.askLead", vars: { n: u.running } };
    case "waiting":
      return { title: "update.card.waiting", line: "update.card.waitingLead" };
    case "failed":
      return {
        title: "update.card.failed",
        line: u.error === UPDATE_NEEDS_MOVE ? "update.card.needsMove" : u.error === UPDATE_NEEDS_OWNER ? "update.card.needsOwner" : "update.card.failedLead",
      };
    case "installed":
      return { title: "update.card.installed", line: "update.card.installedLead", vars: { version: info?.version ?? "" } };
    default:
      return {
        title: same ? "update.card.build" : "update.card.title",
        line: info?.needs_move ? "update.card.needsMove" : info?.needs_owner ? "update.card.needsOwner" : info?.required ? "update.card.requiredLead" : "update.card.lead",
      };
  }
}

// ---------------------------------------------------------------- the picture


// ---------------------------------------------------------------- the percent

/** Digits that roll to their value, at most every 140 ms (fast downloads
 *  would only blur). */
export function RollingNumber({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, 140 - (performance.now() - last.current));
    const id = setTimeout(() => {
      last.current = performance.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(id);
  }, [value]);
  return (
    <span className="inline-flex tabular-nums" aria-hidden>
      {String(shown)
        .split("")
        .map((d, i, all) => (
          <span key={all.length - i} className="upd-digit">
            <span style={{ transform: `translateY(${-Number(d)}em)` }}>
              {Array.from({ length: 10 }, (_, k) => (
                <span key={k}>{k}</span>
              ))}
            </span>
          </span>
        ))}
    </span>
  );
}

// ---------------------------------------------------------------- the card

/** how long the card may take to leave after Remind me later, if its
 *  animationend never comes (a hidden window runs no animations) */
export const LEAVE_FALLBACK_MS = 300;

/** the picture's ground, and the clearing behind the number in the same tone */
const PIC = {
  "--upd-pic": "color-mix(in srgb, var(--foreground) 5%, var(--card))",
  background: "var(--upd-pic)",
} as CSSProperties;

export function UpdateCard({ className }: { className?: string }) {
  const t = useT();
  const u = useUpdate();
  // "Remind me later" runs out while Renviel stays open
  useEffect(() => {
    if (!u.snoozed) return;
    const id = window.setInterval(wakeSnooze, 10 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [u.snoozed]);
  // Remind me later: the card sinks and fades (upd-leave), THEN it is snoozed
  // (it used to go in one frame). Back to shown at once after, so the same
  // card isn't still invisible when the day is up.
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    remindLater();
    setLeaving(false);
  };
  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(leave, LEAVE_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);
  // a newer version is a new card
  const version = u.info?.version;
  useEffect(() => setLeaving(false), [version]);
  if (!u.info) return null;
  // the launch install runs over the whole window (LaunchUpdate)
  if (u.auto && u.phase !== "idle" && u.phase !== "installed") return null;
  if (u.snoozed && u.phase === "idle") return null;
  const info = u.info;
  const words = cardWords(u);
  const roll = versionRoll(info.current_version, info.version);
  const second = u.phase === "ask" ? t("update.card.afterTurns") : !info.required ? t("update.card.later") : null;
  const folded = !second || !(u.phase === "idle" || u.phase === "failed" || u.phase === "ask");

  return (
    <div
      data-update-card
      role="group"
      aria-label={t("update.card.aria", { version: info.version })}
      className={cn("upd-rise relative overflow-hidden rounded-lg border border-border bg-card", leaving && "upd-leave", className)}
      // its own animation only (the edge light and the digits end too)
      onAnimationEnd={(e) => leaving && e.target === e.currentTarget && e.animationName === "upd-leave" && leave()}
    >
      <EdgeLight />
      {/* 1. the picture, edge to edge, the version in the middle */}
      <div className="relative h-[132px] overflow-hidden" style={PIC}>
        <DotHills />
        <div className="upd-clear absolute left-1/2 top-1/2 h-16 w-48 -translate-x-1/2 -translate-y-1/2" aria-hidden />
        <div
          className="upd-ver upd-num absolute inset-0 flex items-center justify-center pt-1 font-semibold tabular-nums"
          aria-label={info.version}
        >
          <span aria-hidden className="inline-flex">
            {roll.head}
            {roll.to && (
              <span className="upd-roll">
                <span>
                  <span>{roll.from}</span>
                  <span>{roll.to}</span>
                </span>
              </span>
            )}
          </span>
        </div>
      </div>
      {/* 2. the title and its line; the states take their place */}
      <div className="px-3 pt-3" aria-live="polite">
        <p className="truncate text-body font-semibold leading-[18px]">{t(words.title, words.vars)}</p>
        <p className="mt-0.5 line-clamp-2 h-8 text-label leading-4 text-muted-foreground" title={u.phase === "failed" ? (u.error ?? undefined) : undefined}>
          {t(words.line, words.vars)}
        </p>
      </div>
      {/* 3. the buttons */}
      <div className="p-3">
        <UpdateButton className="h-[30px] w-full" />
        <div className="upd-fold" data-folded={folded} aria-hidden={folded}>
          <div>
            <button
              type="button"
              tabIndex={folded ? -1 : 0}
              onClick={() => (u.phase === "ask" ? installAfterTurns() : setLeaving(true))}
              className="mt-1.5 block h-7 w-full rounded-[2px] border border-border text-label font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {second}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The update's one button, wherever it shows (the card, Settings → About):
 *  Update / Update anyway / Try again / Restart now; while it installs it
 *  fills from the left, its words turning over under the fill, the percent
 *  rolling; a tick when it is full. Size it with `className`. */
export function UpdateButton({ className }: { className?: string }) {
  const t = useT();
  const u = useUpdate();
  // eased: a fast download climbs instead of jumping (lib/update.ts)
  const p = useEasedFill(updateProgress(u.phase, u.got, u.total), reducedMotion());
  if (!u.info) return null;
  const running = u.phase === "downloading" || u.phase === "installing" || u.phase === "restarting";
  const full = u.phase === "installing" || u.phase === "restarting";
  // another account's app, or a copy on a read-only volume: nothing to install (the line says what to do)
  const blocked = updateBlocked(u.info) && (u.phase === "idle" || u.phase === "failed");
  const label =
    u.phase === "ask"
      ? t("update.card.anyway")
      : u.phase === "waiting"
        ? t("update.card.waitingButton")
        : u.phase === "failed"
          ? t("update.card.retry")
          : u.phase === "installed"
            ? t("update.card.restart")
            : t("update.card.install");
  const busyWords = t("update.card.updating");
  return (
    <button
      type="button"
      data-update-button
      disabled={running || u.phase === "waiting" || blocked}
      onClick={() => (u.phase === "ask" ? updateAnyway() : void pressUpdate())}
      className={cn(
        "relative block overflow-hidden rounded-[2px] text-label font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        running
          ? "cursor-default bg-[color-mix(in_srgb,var(--foreground)_12%,var(--card))] text-foreground"
          : u.phase === "waiting" || blocked
            ? "cursor-default border border-border bg-secondary text-foreground"
            : "bg-foreground text-background active:scale-[0.99]",
        className
      )}
      style={{ "--p": p } as CSSProperties}
      aria-label={running ? `${busyWords} ${percent(Math.round(p * 100))}` : label}
    >
      {!running && <span className={cn("px-3", u.phase === "waiting" && "upd-dots")}>{label}</span>}
      {running && (
        <>
          <span className="upd-fill absolute inset-0 bg-foreground" aria-hidden />
          {!full && (
            <>
              <BusyRow words={busyWords} pct={Math.round(p * 100)} className="text-foreground" />
              <BusyRow words={busyWords} pct={Math.round(p * 100)} className="upd-fill text-background" />
            </>
          )}
          {full && (
            <svg viewBox="0 0 14 14" className="upd-ok absolute left-1/2 top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 text-background" aria-hidden>
              <path d="M3 7.4l2.8 2.8L11 4.6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </>
      )}
    </button>
  );
}

function BusyRow({ words, pct, className }: { words: string; pct: number; className?: string }) {
  return (
    <span className={cn("absolute inset-0 flex items-center justify-between px-3", className)} aria-hidden>
      <span>{words}</span>
      <span className="inline-flex items-baseline">
        <RollingNumber value={pct} />%
      </span>
    </span>
  );
}
