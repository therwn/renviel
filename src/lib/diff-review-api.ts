import { createContext, useContext } from "react";
import type { Profile, Provider, Session } from "../api";

// What the diff review's UI (the Changes panel's Review button and findings,
// the second-opinion card's "Show in Changes") reads from App: one context,
// built by `useDiffReview` (lib/use-diff-review.ts), like the verification
// gate's (lib/verify-api.ts). A session window has no provider: there the
// card only says what the review found.

export interface DiffReviewApi {
  /** the accounts that can review this session's changes, the preferred first */
  candidates: (session: Session) => Profile[];
  /** the review this window runs for the session: who reviews (null = none) */
  running: (sid: string) => { provider: Provider; reviewer: string } | null;
  /** another second opinion runs for the session (one at a time) */
  secondBusy: (sid: string) => boolean;
  /** `minor`: Claude's own reviewer also tells small remarks and older problems */
  start: (session: Session, profileId: string, minor?: boolean) => void;
  stop: (sid: string) => void;
  /** the Changes panel, on that session */
  show: (sid: string) => void;
}

export const DiffReviewContext = createContext<DiffReviewApi | null>(null);

/** null outside App (a session window, a test) */
export const useDiffReviewApi = () => useContext(DiffReviewContext);
