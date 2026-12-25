// The person's own avatar at the bottom of the rail (lib/my-avatar.ts says how
// it works): the same kind of face as the suggestion agents, its motion the
// state of every session, a list of what each one is doing on hover, a click
// to the loudest one, and a nudge when a wait runs past five minutes.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import type { Attention } from "@/lib/attention";
import {
  ACK_MS,
  acknowledges,
  faceOf,
  loadLook,
  nameOf,
  NUDGE_MS,
  dropOldMemory,
  onMyAvatar,
  loadFace,
  publishFace,
  summarize,
  track,
  type FaceState,
  type MyLook,
  type Summary,
} from "@/lib/my-avatar";
import { AgentAvatar } from "./AgentAvatar";
import { attentionLabel } from "./AttentionBadge";
import { RailCount, RailFlyout, FlyoutHead, FlyoutRow } from "./RailFlyout";
import { briefBeside, todayItems, type BriefItem, type BriefTarget } from "@/lib/brief";
import type { LioNotices } from "../hooks/useLioNotice";
import { BRIEF_ICON, useBriefLine } from "./brief-ui";
import { LioBalloon } from "./LioBalloon";

/** the sessions the flyout's list draws, at most */
export const FLYOUT_ROWS = 8;

/** the look, kept current with the settings page and the other windows */
export function useMyLook(): MyLook {
  const [look, setLook] = useState(loadLook);
  useEffect(() => onMyAvatar(() => setLook(loadLook())), []);
  return look;
}

/** One sentence for what the sessions are doing, the loudest first */
export function summaryLine(s: Summary, t: (k: I18nKey, v?: Record<string, string | number>) => string): string {
  const c = s.counts;
  if (c["needs-you"]) return t("myav.line.wait", { n: c["needs-you"] });
  if (c.error) return t("myav.line.error", { n: c.error });
  if (c.running) return t("myav.line.running", { n: c.running });
  if (c["done-unread"]) return t("myav.line.done", { n: c["done-unread"] });
  return t("myav.line.idle");
}

/** The face's state with the acknowledgement in front of a turn that starts
 *  from rest: a short "think" and a hop, then the state itself. */
function useAcknowledged(target: FaceState): { state: FaceState; ack: boolean } {
  const [shown, setShown] = useState(target);
  const [ack, setAck] = useState(false);
  const last = useRef(target);
  useEffect(() => {
    const from = last.current;
    last.current = target;
    if (!acknowledges(from, target)) {
      setAck(false);
      setShown(target);
      return;
    }
    setAck(true);
    setShown("think");
    const id = window.setTimeout(() => {
      setAck(false);
      setShown(last.current);
    }, ACK_MS);
    return () => window.clearTimeout(id);
  }, [target]);
  return { state: ack ? "think" : shown, ack };
}

/** Learns from the attention map's changes, and says since when the loudest
 *  wait has waited. Runs in the main window only (the rail is there). */
function useLearning(byId: ReadonlyMap<string, Attention> | undefined) {
  const prev = useRef<ReadonlyMap<string, Attention> | null>(null);
  const since = useRef(new Map<string, number>());
  useEffect(() => {
    if (!byId) return;
    const before = prev.current;
    prev.current = byId;
    // the first map is how things are, not what changed
    if (!before) {
      const now = Date.now();
      for (const [id, a] of byId) if (a.state === "needs-you") since.current.set(id, now);
      return;
    }
    track(before, byId, since.current, Date.now());
  }, [byId]);
  return since;
}

export function MyAvatarRail({
  sessions,
  attention,
  stepOf,
  titleOf,
  markOf,
  onSelect,
  onCustomize,
  brief,
  onBriefOpen,
  lio,
  lioMore,
}: {
  /** newest first */
  sessions: readonly { id: string; archived_at?: number | null }[];
  attention: ReadonlyMap<string, Attention> | undefined;
  /** a running turn's step, worded */
  stepOf: (id: string) => string | null;
  titleOf: (id: string) => string;
  /** a session's state mark (the list's RowState) */
  markOf: (a: Attention) => ReactNode;
  onSelect: (id: string) => void;
  onCustomize: () => void;
  /** the daily brief (lib/brief.ts), shown under "Today" */
  brief?: readonly BriefItem[];
  onBriefOpen?: (target: BriefTarget) => void;
  /** its balloon: a session that isn't on screen asks for something (lib/lio-notice.ts) */
  lio?: LioNotices;
  /** the brief's other lines, listed behind the balloon's "more" */
  lioMore?: readonly BriefItem[];
}) {
  const t = useT();
  const look = useMyLook();
  const faceRef = useRef<HTMLButtonElement>(null);
  const briefLine = useBriefLine();
  const since = useLearning(attention);
  // what it learned before 2026-12-02 goes
  useEffect(() => dropOldMemory(), []);
  const summary = useMemo(() => summarize(sessions, attention ?? new Map(), stepOf), [sessions, attention, stepOf]);
  // the daily brief's lines under "Today": what the list above doesn't show
  const rows = useMemo(() => summary.items.slice(0, FLYOUT_ROWS), [summary]);
  const today = useMemo(() => todayItems(brief ?? [], new Set(rows.map((r) => r.id))), [brief, rows]);
  const { state, ack } = useAcknowledged(summary.state);
  const name = nameOf(look);
  const line = summaryLine(summary, t);
  // the island and the tray show the same face
  useEffect(() => publishFace({ state: summary.state, line }), [summary.state, line]);

  // a nudge once the loudest wait runs past five minutes
  const top = summary.items[0];
  const waitingId = top?.attention.state === "needs-you" ? top.id : null;
  const [nudge, setNudge] = useState(false);
  useEffect(() => {
    setNudge(false);
    if (!waitingId) return;
    const after = NUDGE_MS;
    const at = since.current.get(waitingId) ?? Date.now();
    const id = window.setTimeout(() => setNudge(true), Math.max(0, at + after - Date.now()));
    return () => window.clearTimeout(id);
  }, [waitingId, since]);

  // the balloon: the face hops as it says it, and carries the count once folded
  const notice = lio?.now?.notice ?? null;
  const speaks = !!notice && !lio?.now?.folded;
  const others = useMemo(() => (notice ? briefBeside(lioMore ?? [], notice.sessionId, titleOf) : []), [notice, lioMore, titleOf]);
  // the sessions that wait, as its label and its list say
  const count = notice && !speaks ? Math.max(1, summary.counts["needs-you"]) : 0;
  const [hop, setHop] = useState(false);
  useEffect(() => {
    if (!speaks) return;
    setHop(true);
    const id = window.setTimeout(() => setHop(false), ACK_MS);
    return () => window.clearTimeout(id);
  }, [notice, speaks]);

  if (!look.on) return null;
  return (
    <>
    {speaks && notice && lio && (
      <LioBalloon
        notice={notice}
        title={titleOf(notice.sessionId)}
        face={faceRef}
        more={others}
        onOpen={() => {
          lio.clear(notice.sessionId);
          onSelect(notice.sessionId);
        }}
        onLater={lio.fold}
        onBriefOpen={
          onBriefOpen &&
          ((target) => {
            lio.fold();
            onBriefOpen(target);
          })
        }
      />
    )}
    <RailFlyout
      testId="flyout-my-avatar"
      width={300}
      // the balloon stands where its list would
      disabled={speaks}
      onOpen={() => lio?.clear()}
      trigger={
        <button
          ref={faceRef}
          type="button"
          aria-label={`${name}: ${line}`}
          data-testid="rail-my-avatar"
          data-face={state}
          data-ack={ack || hop || undefined}
          data-nudge={nudge || undefined}
          // what it says first, open or counted, then the loudest
          onClick={() => {
            if (notice) lio?.clear(notice.sessionId);
            const id = notice?.sessionId ?? top?.id;
            if (id) onSelect(id);
            else onCustomize();
          }}
          className="my-av relative grid size-9 shrink-0 place-items-center rounded-lg transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AgentAvatar face={faceOf(look)} size={26} state={state} still={look.still} dot={!count} />
          {count > 0 && <RailCount n={count} face />}
        </button>
      }
    >
      {(close) => (
        <>
          <FlyoutHead
            title={
              <span className="flex min-w-0 items-center gap-2">
                <span>{name}</span>
                <span className="truncate text-label font-normal text-muted-foreground">{line}</span>
              </span>
            }
          />
          <div className="p-1.5" data-testid="my-avatar-items">
            {summary.items.length === 0 && <div className="px-2.5 py-2 text-label text-muted-foreground">{t("myav.quiet")}</div>}
            {rows.map(({ id, attention: a }) => {
              const step = a.state === "running" ? stepOf(id) : null;
              const sub = step || attentionLabel(t, a);
              return (
                <FlyoutRow
                  key={id}
                  testId="my-avatar-item"
                  icon={markOf(a)}
                  title={titleOf(id)}
                  sub={<span className={cn(a.state === "needs-you" && "text-warn", a.state === "error" && "text-destructive")}>{sub}</span>}
                  onClick={() => {
                    close();
                    onSelect(id);
                  }}
                />
              );
            })}
          </div>
          {today.length > 0 && onBriefOpen && (
            <div className="border-t border-border p-1.5" data-testid="my-avatar-today">
              <div className="px-2.5 pb-1 pt-1 text-caption font-medium text-muted-foreground">{t("brief.today")}</div>
              {today.map((it) => {
                const Icon = BRIEF_ICON[it.kind];
                return (
                  <FlyoutRow
                    key={it.kind}
                    testId="my-avatar-brief"
                    icon={<Icon />}
                    title={briefLine(it)}
                    onClick={() => {
                      close();
                      onBriefOpen(it.target);
                    }}
                  />
                );
              })}
            </div>
          )}
          <div className="border-t border-border p-1.5">
            <FlyoutRow
              testId="my-avatar-customize"
              icon={<Sparkles />}
              title={t("myav.customize")}
              onClick={() => {
                close();
                onCustomize();
              }}
            />
          </div>
        </>
      )}
    </RailFlyout>
    </>
  );
}

/** The same face in another window (the notch island, the tray popover): its
 *  state and sentence come from the main window (`publishFace`). Nothing when
 *  the person hid it. `withLine`: its name and the sentence beside it. */
export function MyAvatarMark({ size = 18, withLine = false, className }: { size?: number; withLine?: boolean; className?: string }) {
  const look = useMyLook();
  const [face, setFace] = useState(loadFace);
  useEffect(() => onMyAvatar(() => setFace(loadFace())), []);
  if (!look.on) return null;
  const name = nameOf(look);
  const mark = <AgentAvatar face={faceOf(look)} size={size} state={face.state} still={look.still} watch={false} />;
  if (!withLine)
    return (
      <span className={cn("inline-flex shrink-0", className)} title={face.line ? `${name}: ${face.line}` : name} data-testid="my-avatar-mark" data-face={face.state}>
        {mark}
      </span>
    );
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)} data-testid="my-avatar-mark" data-face={face.state}>
      {mark}
      <span className="min-w-0 truncate text-label">
        <b className="font-semibold">{name}</b>
        {face.line && <span className="text-muted-foreground"> · {face.line}</span>}
      </span>
    </span>
  );
}
