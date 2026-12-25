import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Files } from "lucide-react";
import type { Session } from "../api";
import { useT } from "../i18n";
import { nextRead, READ_AT_ONCE, sameFiles, stepKey, takesKeys } from "@/lib/all-diffs";
import { useSeen } from "@/lib/diff-seen";
import { folderLabels } from "@/lib/folders";
import { useReview } from "@/lib/review";
import { setScopeChoice, useScopeChoice } from "@/lib/review-scope";
import { sessionFiles } from "@/lib/session-history";
import { sessionTitle } from "@/lib/session-title";
import { StripSlots } from "@/lib/strip-slots";
import { ReviewBar } from "./ChatExtras";
import { DiffList, DiffTools, NO_TEXTS, readOf, seenCount, type DiffListHandle, type Texts } from "./DiffList";
import { FindingsAway } from "./DiffReview";
import { CommitPicker, ScopeBar, ScopeNote, useScopeView, type ScopeFile } from "./ReviewScope";
import { TopBar } from "./TopBar";
import { DockToggles, ViewSwitch, type MainView } from "./ViewSwitch";

// "All diffs" (owner, 2026-12-22): every changed file's diff under each other
// on one page in place of the chat, for the changes the panel's scope switch
// names. A file ticked "Seen" folds and stays ticked until its change moves on
// (lib/diff-seen.ts); J and K go from file to file; the unchanged stretches
// are folded lines that open on a click. Comments and a reviewer's findings
// work as in the panel. The page only reads.

/** Every file's diff, a few read at a time, the current file (`here`) and its
 *  neighbours first. Only what isn't read as it is now is read: a file whose
 *  change moved on keeps its old diff on screen until the new one is in.
 *  `shown` = the scope and commit; `list` = the list as it came, a failed read
 *  is tried again with the next one. */
function useDiffTexts(shown: string, files: readonly ScopeFile[], list: readonly ScopeFile[], here: React.RefObject<string | null>): Texts {
  const [texts, setTexts] = useState<{ of: string; map: Texts }>({ of: shown, map: NO_TEXTS });
  const job = useRef({ of: shown, files, have: new Map<string, string>(), failed: new Set<string>(), running: 0, live: true });
  const pump = useCallback(() => {
    const j = job.current;
    while (j.live && j.running < READ_AT_ONCE) {
      const f = nextRead(j.files, j.have, here.current);
      if (!f) return;
      const of = j.of;
      j.have.set(f.id, f.key);
      j.running++;
      void f
        .load(true)
        .catch(() => null)
        .then((text) => {
          j.running--;
          // (another scope, or a newer read of the file, answers by itself)
          if (j.live && j.of === of && j.have.get(f.id) === f.key) {
            if (text === null) j.failed.add(f.id);
            setTexts((cur) => {
              const map = cur.of === of ? cur.map : NO_TEXTS;
              const was = map.get(f.id);
              const read = readOf(f.id, text, f.stamp);
              // the same diff again: nothing to draw
              if (was && was.hash === read.hash && was.text === text) return cur;
              return { of, map: new Map(map).set(f.id, read) };
            });
          }
          pump();
        });
    }
  }, [here]);
  useEffect(() => {
    const j = job.current;
    if (j.of !== shown) {
      j.of = shown;
      j.have = new Map();
      j.failed.clear();
    }
    j.files = files;
    const listed = new Set(files.map((f) => f.id));
    for (const id of [...j.have.keys()]) if (!listed.has(id) || j.failed.has(id)) j.have.delete(id);
    j.failed.clear();
    pump();
  }, [shown, files, list, pump]);
  useEffect(() => {
    const j = job.current;
    j.live = true;
    return () => {
      j.live = false;
    };
  }, []);
  return texts.of === shown ? texts.map : NO_TEXTS;
}

/** The list's files, the unchanged ones as the same objects over renders. */
function useSameFiles(list: readonly ScopeFile[]): readonly ScopeFile[] {
  const last = useRef<readonly ScopeFile[]>(list);
  return useMemo(() => (last.current = sameFiles(last.current, list)), [list]);
}

export default function AllDiffsPage({
  session,
  jump,
  covered,
  dock,
  onToggleDock,
  onView,
  onOpenFile,
  onAsk,
  onClose,
}: {
  session: Session;
  /** a file to go to (a row of the Changes panel) */
  jump: { id: string; nonce: number } | null;
  /** Settings lies over the page: it stays as it is, out of the keyboard's reach */
  covered: boolean;
  dock: { right: boolean; bottom: boolean };
  onToggleDock: (d: "right" | "bottom") => void;
  onView: (v: MainView) => void;
  onOpenFile: (path: string) => void;
  /** the comments as a request in the message box, then the chat */
  onAsk: (text: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const sid = session.id;
  const strip = useContext(StripSlots);
  const choice = useScopeChoice(sid);
  const view = useScopeView(session, choice);
  const files = useSameFiles(view.files);
  const at = useRef<string | null>(null);
  // another scope or commit is another page
  const shown = `${sid}\0${choice.scope}\0${view.rev ?? ""}`;
  const texts = useDiffTexts(shown, files, view.files, at);
  const seenN = seenCount(files, texts, useSeen(sid));
  // (a list cut at its cap has no sum to show)
  const whole = files.length === view.total;
  const added = files.reduce((a, f) => a + f.added, 0);
  const removed = files.reduce((a, f) => a + f.removed, 0);
  const labels = useMemo(() => folderLabels([session.workdir, ...files.flatMap((f) => (f.folder ? [f.folder] : []))]), [files, session.workdir]);

  const diffs = useRef<DiffListHandle>(null);
  const step = useCallback((by: 1 | -1) => diffs.current?.step(by), []);
  // the keyboard scrolls the page from the start (opened from the palette it
  // stayed on nothing), and again once Settings is gone (which gives a
  // half-typed comment its keyboard back by itself)
  useEffect(() => {
    if (!covered) diffs.current?.focus();
  }, [covered]);
  // a row of the panel asks to see the file: one ticked "Seen" opens too
  useEffect(() => {
    if (jump) diffs.current?.show(jump.id);
  }, [jump]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (covered) return;
      const by = stepKey(e);
      if (by) {
        e.preventDefault();
        step(by);
      } else if (e.key === "Escape" && !e.defaultPrevented && !takesKeys(e.target as Element | null) && !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, onClose, covered]);

  const tools = (
    <div className="flex min-w-0 items-center gap-0.5" data-strip-tools="diffs">
      <ViewSwitch view={null} onChange={onView} iconOnly />
      <DockToggles right={dock.right} bottom={dock.bottom} onToggle={onToggleDock} />
    </div>
  );
  return (
    <div inert={covered} className="@container/diffs flex h-full min-h-0 flex-col bg-background" data-all-diffs={choice.scope}>
      {strip?.tools && createPortal(tools, strip.tools)}
      <TopBar className="flex items-center gap-2 pl-4 pr-3">
        <Files className="size-4 shrink-0 opacity-80" aria-hidden />
        <h1 className="shrink-0 text-body font-semibold">{t("diffs.title")}</h1>
        <span className="min-w-0 truncate text-label text-muted-foreground @max-md/diffs:hidden">{sessionTitle(session.title, t)}</span>
        <span className="flex-1" />
        {files.length > 0 && (
          <span role="status" className="shrink-0 text-label tabular-nums text-muted-foreground" data-diffs-seen={seenN}>
            {t("diffs.seenOf", { n: seenN, all: view.total })}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <DiffTools disabled={!files.length} onStep={step} />
          {!strip?.tools && tools}
        </div>
      </TopBar>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2">
        <ScopeBar choice={choice} onChoice={(c) => setScopeChoice(sid, c)} />
        <CommitPicker choice={choice} view={view} onChoice={(c) => setScopeChoice(sid, c)} className="w-64 min-w-0 max-w-full" />
        {files.length > 0 && (
          <span className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground">
            <span className="shrink-0">{view.total === 1 ? t("ws.changes.summaryOne") : t("ws.changes.summary", { n: view.total })}</span>
            {whole && (
              <>
                <span className="shrink-0 font-mono text-ok">+{added}</span>
                <span className="shrink-0 font-mono text-destructive">−{removed}</span>
              </>
            )}
            {view.base && <span className="min-w-0 truncate font-mono">{t("scope.base", { base: view.base })}</span>}
          </span>
        )}
      </div>
      <DiffList ref={diffs} of={shown} files={files} texts={texts} seenKey={sid} sessionId={sid} findings={choice.scope === "session"} labels={labels} here={at} onOpenFile={onOpenFile}>
        {view.note && <ScopeNote note={view.note} />}
        {view.total > files.length && <p className="px-2 pb-2 pt-5 text-caption text-muted-foreground">{t("scope.more", { n: view.total - files.length })}</p>}
        {choice.scope === "session" && <FindingsAway session={session} files={sessionFiles(session)} />}
      </DiffList>
      <Comments sessionId={sid} onAsk={onAsk} />
    </div>
  );
}

/** The session's comments and picked findings, on their way into a message. */
function Comments({ sessionId, onAsk }: { sessionId: string; onAsk: (text: string) => void }) {
  const any = useReview(sessionId).some((c) => !c.finding || c.finding.selected);
  if (!any) return null;
  return (
    <div className="shrink-0 border-t border-border px-4 pb-1 pt-2">
      <ReviewBar sessionId={sessionId} onAdd={onAsk} />
    </div>
  );
}
