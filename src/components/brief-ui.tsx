// The daily brief's pieces both of its places draw with (BriefPill.tsx on the
// start view, MyAvatar.tsx's flyout): an icon per kind of line and the line's
// words.
import { useCallback } from "react";
import { CalendarCheck, CalendarX, CircleX, Clock, Coins, Gauge, GitPullRequest, GitPullRequestArrow, Hand, MessageSquareDot, type LucideIcon } from "lucide-react";
import { currentLang, useT } from "../i18n";
import { briefLine, type BriefItem, type BriefKind } from "@/lib/brief";
import { fmtResumeTime } from "@/lib/resume";

export const BRIEF_ICON: Record<BriefKind, LucideIcon> = {
  waiting: Hand,
  failed: CircleX,
  runFailed: CalendarX,
  runBudget: Coins,
  ciFailing: GitPullRequest,
  review: GitPullRequestArrow,
  unread: MessageSquareDot,
  results: CalendarCheck,
  usageReset: Gauge,
  usageSoon: Clock,
};

/** a line's words, with reset times in the app's language */
export function useBriefLine(): (it: BriefItem) => string {
  const t = useT();
  return useCallback((it: BriefItem) => briefLine(it, t, (at) => fmtResumeTime(at, currentLang())), [t]);
}

