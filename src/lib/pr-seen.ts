// What the app last read about pull requests, kept for the daily brief
// (lib/brief.ts) so it never reads anything itself: the pull-request panel's
// last read per session (failing checks), the pull-request inbox's last
// "review" list, and a watched pull request's last read (lib/pr-watch.ts,
// which keeps its own). Nothing here calls git or gh.
import type { PrInboxRow, PrPanelData } from "../api";
import { watchSnap, watchedIds } from "./pr-watch";
import type { BriefPr, BriefReviews } from "./brief";

const KEY = "renviel-pr-seen";
const EVENT = "renviel-pr-seen";
/** a read older than this is not news any more */
export const PR_SEEN_FRESH_MS = 24 * 3600e3;
/** review rows kept */
const MAX_ROWS = 50;

interface Checks {
  pr: number;
  failing: number;
  at: number;
  /** the pull request's link: two sessions on one branch hold the same one */
  url?: string;
}
export interface PrSeen {
  /** session id → its pull request's checks, as the panel last read them */
  checks: Record<string, Checks>;
  reviews: (BriefReviews & { at: number }) | null;
}

const empty = (): PrSeen => ({ checks: {}, reviews: null });

export function loadPrSeen(): PrSeen {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!v || typeof v !== "object") return empty();
    const checks: Record<string, Checks> = {};
    for (const [sid, c] of Object.entries((v.checks ?? {}) as Record<string, Partial<Checks>>)) {
      if (c && typeof c.pr === "number" && typeof c.failing === "number" && typeof c.at === "number")
        checks[sid] = { pr: c.pr, failing: c.failing, at: c.at, ...(typeof c.url === "string" && c.url ? { url: c.url } : {}) };
    }
    const r = v.reviews;
    const reviews =
      r && typeof r.sessionId === "string" && typeof r.at === "number" && Array.isArray(r.rows)
        ? {
            sessionId: r.sessionId,
            at: r.at,
            rows: (r.rows as unknown[])
              .filter((x): x is { repo: string; number: number; title: string } => !!x && typeof (x as { number?: unknown }).number === "number" && typeof (x as { repo?: unknown }).repo === "string")
              .map((x) => ({ repo: x.repo, number: x.number, title: String(x.title ?? "") }))
              .slice(0, MAX_ROWS),
          }
        : null;
    return { checks, reviews };
  } catch {
    return empty();
  }
}

function save(s: PrSeen) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* this run only */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** the pull-request panel read a session's pull request (SourceControl.tsx):
 *  an open one keeps its failing checks; none, or a merged / closed one, drops
 *  what was kept */
export function notePanel(sid: string, panel: PrPanelData | null, now = Date.now()): void {
  if (!panel || panel.status === "error") return;
  const cur = loadPrSeen();
  const pr = panel.pr;
  const had = cur.checks[sid];
  if (!pr || pr.state !== "OPEN") {
    if (!had) return;
    const checks = { ...cur.checks };
    delete checks[sid];
    return save({ ...cur, checks });
  }
  const failing = panel.checks.filter((c) => c.bucket === "fail").length;
  if (had && had.pr === pr.number && had.failing === failing && now - had.at < 60_000) return;
  // reads too old to be news go with this save (sessions deleted since, branches left)
  const checks: Record<string, Checks> = {};
  for (const [k, c] of Object.entries(cur.checks)) if (now - c.at <= PR_SEEN_FRESH_MS) checks[k] = c;
  checks[sid] = { pr: pr.number, failing, at: now, ...(pr.url ? { url: pr.url } : {}) };
  save({ ...cur, checks });
}

/** the pull-request inbox listed the pull requests waiting for the person's
 *  review (PrInbox.tsx, its "review" tab) */
export function noteReviews(sid: string, rows: readonly PrInboxRow[], now = Date.now()): void {
  const cur = loadPrSeen();
  save({
    ...cur,
    reviews: { sessionId: sid, at: now, rows: rows.filter((r) => !r.draft).slice(0, MAX_ROWS).map((r) => ({ repo: r.repo, number: r.number, title: r.title })) },
  });
}

/** the pull request a review was sent to from the inbox (PrInbox.tsx: an
 *  approval or a request for changes) leaves the brief's review list; local
 *  only, nothing is read */
export function noteReviewed(repo: string, number: number): void {
  const cur = loadPrSeen();
  if (!cur.reviews) return;
  const rows = cur.reviews.rows.filter((r) => !(r.repo === repo && r.number === number));
  if (rows.length === cur.reviews.rows.length) return;
  save({ ...cur, reviews: { ...cur.reviews, rows } });
}

/** The pull requests with failing checks the app last read: a watched one's
 *  latest read (read every few minutes), else the panel's, if it is fresh.
 *  Each carries its link when the panel read it (`id`), so the brief counts a
 *  pull request once however many sessions read it. */
export function briefPrs(seen: PrSeen, watched: readonly { sid: string; pr: number; failing: number }[], now: number): BriefPr[] {
  const out = new Map<string, BriefPr>();
  const idOf = (sid: string, pr: number) => {
    const c = seen.checks[sid];
    return c?.url && c.pr === pr ? { id: c.url } : {};
  };
  for (const [sid, c] of Object.entries(seen.checks)) if (now - c.at <= PR_SEEN_FRESH_MS) out.set(sid, { sessionId: sid, number: c.pr, failing: c.failing, ...idOf(sid, c.pr) });
  for (const w of watched) out.set(w.sid, { sessionId: w.sid, number: w.pr, failing: w.failing, ...idOf(w.sid, w.pr) });
  return [...out.values()];
}

/** the inbox's last review list, if it is fresh */
export const briefReviews = (seen: PrSeen, now: number): BriefReviews | null =>
  seen.reviews && now - seen.reviews.at <= PR_SEEN_FRESH_MS ? { sessionId: seen.reviews.sessionId, rows: seen.reviews.rows } : null;

/** the watched pull requests' latest reads (lib/pr-watch.ts) */
export function watchedChecks(): { sid: string; pr: number; failing: number }[] {
  return watchedIds().flatMap((sid) => {
    const s = watchSnap(sid);
    return s ? [{ sid, pr: s.pr, failing: s.failing.length }] : [];
  });
}

export function onPrSeen(fn: () => void): () => void {
  const st = (e: StorageEvent) => (e.key === KEY || e.key === "renviel-pr-watch") && fn();
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", st);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", st);
  };
}
