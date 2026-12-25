// The daily brief's React side (lib/brief.ts builds it): what App already
// holds — the sessions and their attention, the scheduled runs, the accounts'
// usage snapshots — plus the pull requests the app last read (lib/pr-seen.ts,
// lib/pr-watch.ts). It reads nothing new and sends nothing. A minute tick
// keeps the usage lines honest (a reset passes with no event).
//
// `useBriefNotice`: the one OS notification when the person comes back
// (Settings → Notifications, off by default): the window was hidden or left
// for two hours or more (time in a session window doesn't count), or it is
// the first launch of a new day.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Attention } from "@/lib/attention";
import {
  awayStep,
  buildBrief,
  loadAway,
  loadSeen,
  hasNew,
  noticeOn,
  onBrief,
  saveAway,
  type AwayEvent,
  type BriefInputs,
  type BriefItem,
} from "@/lib/brief";
import { briefPrs, briefReviews, loadPrSeen, onPrSeen, watchedChecks } from "@/lib/pr-seen";
import { onWatchChange } from "@/lib/pr-watch";
import { clock } from "@/lib/automation-clock";
import { isFront, watchFront } from "@/lib/window-front";

export interface Brief {
  items: BriefItem[];
  /** something in it the person hasn't said "Got it" to */
  fresh: boolean;
}

export function useBrief(p: {
  sessions: BriefInputs["sessions"];
  attention: ReadonlyMap<string, Attention>;
  runSessions: ReadonlySet<string>;
  runs: BriefInputs["runs"];
  profiles: BriefInputs["profiles"];
}): Brief {
  // the pull requests last read, the seen keys and the minute: each change redraws
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const offs = [onPrSeen(bump), onWatchChange(bump), onBrief(bump)];
    const id = window.setInterval(bump, 60_000);
    return () => {
      for (const off of offs) off();
      window.clearInterval(id);
    };
  }, []);
  const items = useMemo(() => {
    const now = clock.now();
    const seen = loadPrSeen();
    return buildBrief({
      sessions: p.sessions,
      attention: p.attention,
      runSessions: p.runSessions,
      runs: p.runs,
      prs: briefPrs(seen, watchedChecks(), now),
      reviews: briefReviews(seen, now),
      profiles: p.profiles,
      now,
    });
    // tick: the stores outside React and the clock
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.sessions, p.attention, p.runSessions, p.runs, p.profiles, tick]);
  // `tick` also covers "Got it" (onBrief)
  const fresh = useMemo(() => hasNew(items, loadSeen()), [items, tick]);
  return { items, fresh };
}

/** One notification with the brief's counts when the person comes back, if
 *  they turned it on. `ready`: the lists have loaded (a launch waits for them).
 *  `send` shows it whether or not the window is in front (the person asked).
 *  `inApp`: another Renviel window (a session window) is in front; time there
 *  is not time away (`awayStep`). The main window's front is lib/window-front.ts's,
 *  so the in-app browser's webview or a visual's iframe taking the focus is
 *  not a leaving either. */
export function useBriefNotice(items: readonly BriefItem[], ready: boolean, send: (items: readonly BriefItem[]) => void, inApp: () => Promise<boolean>) {
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const sendRef = useRef(send);
  sendRef.current = send;
  const inAppRef = useRef(inApp);
  inAppRef.current = inApp;
  useEffect(() => {
    if (!ready) return;
    const step = (ev: AwayEvent) => {
      const { next, say } = awayStep(loadAway(), ev, Date.now());
      saveAway(next);
      if (say && noticeOn() && itemsRef.current.length) sendRef.current(itemsRef.current);
    };
    let launched = false;
    let wasFront = isFront();
    // behind: is the person in one of the app's other windows? Asked just
    // after leaving and every minute while behind, only with the notice on.
    const look = () => {
      if (!launched || isFront() || !noticeOn()) return;
      inAppRef.current().then(
        (y) => {
          if (y && !isFront()) step({ kind: "inApp" });
        },
        () => {}
      );
    };
    // the launch: the attention map and the runs settle a moment after the lists
    const launch = window.setTimeout(() => {
      launched = true;
      wasFront = isFront();
      step({ kind: "launch", front: wasFront });
      look();
    }, 4000);
    let soon = 0;
    const stopFront = watchFront(() => {
      if (!launched) return;
      const f = isFront();
      if (f === wasFront) return;
      wasFront = f;
      if (f) return step({ kind: "back" });
      step({ kind: "leave" });
      // the other window takes the focus a moment after this one lost it
      window.clearTimeout(soon);
      soon = window.setTimeout(look, 300);
    });
    const hide = () => {
      if (!launched || !wasFront) return;
      wasFront = false;
      step({ kind: "leave" });
    };
    window.addEventListener("pagehide", hide);
    const every = window.setInterval(look, 60_000);
    return () => {
      window.clearTimeout(launch);
      window.clearTimeout(soon);
      window.clearInterval(every);
      stopFront();
      window.removeEventListener("pagehide", hide);
    };
  }, [ready]);
}
