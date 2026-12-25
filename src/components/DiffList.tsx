import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Code2, Columns2, FileMinus, FilePlus, FileText, MessageSquareText, Rows2, ScanSearch } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { ICON_BTN, ICON_BTN_SM } from "@/lib/chrome";
import { fileAtTop, guessHeight, hasLines, LARGE_DIFF, stepFile } from "@/lib/all-diffs";
import { parseDiff } from "@/lib/diff";
import { diffHash, markSeen, useSeen } from "@/lib/diff-seen";
import { worstSeverity } from "@/lib/diff-review";
import { useReview } from "@/lib/review";
import { Checkbox } from "@/components/ui/checkbox";
import { DiffView, setDiffMode, useDiffMode } from "./ChatExtras";
import { SeverityChip } from "./DiffReview";

// Files' diffs under each other, each a card that folds: "All diffs"
// (AllDiffs.tsx) and a pull request's changes (PrInboxView.tsx). A file ticked
// "Seen" folds and stays ticked until its change moves on (lib/diff-seen.ts).
// The list keeps the current file where it is while the ones around it are
// read, drawn or folded; its owner moves it from file to file (`step`).

/** room above a file the page went to */
const GAP = 8;

/** A file of the list; who lists them knows more about each. */
export interface DiffFile {
  /** what ticks, folds and jumps know it by */
  id: string;
  path: string;
  /** git's letter: A, M, D, R, U (a conflict)… */
  status: string;
  added: number;
  removed: number;
  /** the path it had before (a rename) */
  was?: string;
  /** one of the session's extra folders */
  folder?: string | null;
  /** where it is, to open it in the editor */
  abs?: string | null;
  /** what a review comment calls it when `path` alone is ambiguous */
  reviewPath?: string;
}

/** A file's diff as it was read; no `text` = the read failed. */
export type Read = { text: string | null; hash: string | null; lines: boolean };
export type Texts = ReadonlyMap<string, Read>;
export const NO_TEXTS: Texts = new Map();

export const readOf = (id: string, text: string | null, stamp?: string, cut?: boolean): Read =>
  text === null ? { text, hash: null, lines: false } : { text, hash: diffHash(id, text, stamp, cut), lines: hasLines(parseDiff(text)) };

const isSeen = (id: string, texts: Texts, seen: ReadonlySet<string>) => {
  const h = texts.get(id)?.hash;
  return !!h && seen.has(h);
};
/** How many of the files are ticked "Seen". */
export const seenCount = (files: readonly DiffFile[], texts: Texts, seen: ReadonlySet<string>): number => files.filter((f) => isSeen(f.id, texts, seen)).length;

export interface DiffListHandle {
  /** J (+1) or K (−1): one file on */
  step: (by: 1 | -1) => void;
  /** puts a file at the top, open even when it is ticked "Seen" */
  show: (id: string) => void;
  /** the keyboard scrolls the list, unless something in it has it */
  focus: () => void;
}

/** The list's own buttons: a file back, a file on, side by side. */
export function DiffTools({ disabled, onStep }: { disabled: boolean; onStep: (by: 1 | -1) => void }) {
  const t = useT();
  const split = useDiffMode() === "split";
  const label = t(split ? "ws.diff.unified" : "ws.diff.split");
  return (
    <>
      <button type="button" className={ICON_BTN} disabled={disabled} aria-label={t("diffs.prev")} title={t("diffs.prev")} onClick={() => onStep(-1)}>
        <ChevronUp />
      </button>
      <button type="button" className={ICON_BTN} disabled={disabled} aria-label={t("diffs.next")} title={t("diffs.next")} onClick={() => onStep(1)}>
        <ChevronDown />
      </button>
      <button type="button" className={ICON_BTN} aria-label={label} title={label} onClick={() => setDiffMode(split ? "unified" : "split")}>
        {split ? <Rows2 /> : <Columns2 />}
      </button>
    </>
  );
}

export function DiffList({
  ref,
  of,
  files,
  texts,
  seenKey,
  sessionId,
  findings = false,
  labels,
  here: hereRef,
  onOpenFile,
  children,
}: {
  ref?: React.Ref<DiffListHandle>;
  /** what is listed: another value starts from the top, nothing folded by hand */
  of: string;
  files: readonly DiffFile[];
  texts: Texts;
  /** whose "Seen" ticks these are (lib/diff-seen.ts) */
  seenKey: string;
  /** the session its line comments go to; null = no comments here */
  sessionId: string | null;
  /** a reviewer's findings show on the lines */
  findings?: boolean;
  /** extra folders by their short names */
  labels?: ReadonlyMap<string, string>;
  /** kept at the current file (what is read first) */
  here?: React.RefObject<string | null>;
  onOpenFile?: (path: string) => void;
  /** after the files */
  children?: React.ReactNode;
}) {
  const seen = useSeen(seenKey);
  // a file folded or opened by hand; ticking "Seen" forgets it
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [current, setCurrent] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());

  const ids = useMemo(() => files.map((f) => f.id), [files]);
  const here = current !== null && ids.includes(current) ? current : (ids[0] ?? null);
  const live = useRef({ ids, here });
  live.current = { ids, here };
  if (hereRef) hereRef.current = here;

  // The file that stays where it is while the ones above it are read, drawn or
  // folded, and how far from the top; every change of the list's height puts it
  // back (WKWebView keeps no place of its own, so no engine does here).
  const anchor = useRef<{ id: string; off: number } | null>(null);
  /** where the page last put itself: any other place is the person's */
  const placed = useRef(0);
  const settle = useCallback(() => {
    const a = anchor.current;
    const s = scroller.current;
    const c = a && cards.current.get(a.id);
    if (!a || !s || !c) return;
    const off = c.getBoundingClientRect().top - s.getBoundingClientRect().top - a.off;
    if (Math.abs(off) >= 1) s.scrollTop += off;
    placed.current = s.scrollTop;
  }, []);
  useEffect(() => {
    const ro = new ResizeObserver(settle);
    if (list.current) ro.observe(list.current);
    return () => ro.disconnect();
  }, [settle]);

  // from the top, nothing folded by hand
  useLayoutEffect(() => {
    anchor.current = null;
    setFolds(new Map());
    setCurrent(null);
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [of]);

  /** Puts a file at the top and keeps it there. */
  const goTo = useCallback(
    (id: string) => {
      setCurrent(id);
      anchor.current = { id, off: GAP };
      settle();
      cards.current.get(id)?.focus({ preventScroll: true });
    },
    [settle]
  );
  const step = useCallback(
    (by: 1 | -1) => {
      const to = stepFile(live.current.ids, live.current.here, by);
      if (to) goTo(to);
    },
    [goTo]
  );
  // scrolled by hand: the file at the top is the current one, and stays where
  // it is from then on
  const frame = useRef(0);
  const onScroll = () => {
    const s = scroller.current;
    if (!s || frame.current || Math.abs(s.scrollTop - placed.current) < 1) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const top = s.getBoundingClientRect().top;
      const tops = live.current.ids.flatMap((id) => {
        const c = cards.current.get(id);
        return c ? [{ id, top: c.getBoundingClientRect().top - top }] : [];
      });
      const id = fileAtTop(tops);
      if (!id) return;
      anchor.current = { id, off: tops.find((x) => x.id === id)!.top };
      placed.current = s.scrollTop;
      setCurrent(id);
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const setRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) cards.current.set(id, el);
    else cards.current.delete(id);
  }, []);
  /** a file that folds stays where it is; read from the middle, its line comes
   *  back into view */
  const stay = useCallback((id: string) => {
    const c = cards.current.get(id);
    const s = scroller.current;
    setCurrent(id);
    if (!c || !s) return;
    const off = c.getBoundingClientRect().top - s.getBoundingClientRect().top;
    anchor.current = { id, off: off < 0 ? GAP : off };
  }, []);
  const fold = useCallback(
    (id: string, open: boolean) => {
      stay(id);
      setFolds((cur) => new Map(cur).set(id, open));
    },
    [stay]
  );
  const tick = useCallback(
    (id: string, hash: string, on: boolean) => {
      stay(id);
      setFolds((cur) => {
        const next = new Map(cur);
        next.delete(id);
        return next;
      });
      markSeen(seenKey, hash, on);
    },
    [seenKey, stay]
  );

  useImperativeHandle(
    ref,
    () => ({
      step,
      show: (id) => {
        setFolds((cur) => new Map(cur).set(id, true));
        goTo(id);
      },
      focus: () => {
        const s = scroller.current;
        if (s && !s.contains(document.activeElement)) s.focus({ preventScroll: true });
      },
    }),
    [step, goTo]
  );

  return (
    <div ref={scroller} tabIndex={-1} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-4 py-2 outline-none [overflow-anchor:none]" data-diffs-scroll>
      <div ref={list} className="flex flex-col gap-3">
        {files.map((f) => {
          const ticked = isSeen(f.id, texts, seen);
          return (
            <DiffCard
              key={f.id}
              sessionId={sessionId}
              file={f}
              folder={f.folder ? (labels?.get(f.folder) ?? f.folder) : null}
              read={texts.get(f.id)}
              seen={ticked}
              open={folds.get(f.id) ?? !ticked}
              current={f.id === here}
              findings={findings}
              scroller={scroller}
              onRef={setRef}
              onFold={fold}
              onTick={tick}
              onCurrent={setCurrent}
              onOpenFile={onOpenFile}
            />
          );
        })}
      </div>
      {children}
    </div>
  );
}

const DiffCard = memo(function DiffCard({
  sessionId,
  file: f,
  folder,
  read,
  seen,
  open,
  current,
  findings,
  scroller,
  onRef,
  onFold,
  onTick,
  onCurrent,
  onOpenFile,
}: {
  sessionId: string | null;
  file: DiffFile;
  /** the extra folder it is in, by its short name */
  folder: string | null;
  read: Read | undefined;
  seen: boolean;
  open: boolean;
  current: boolean;
  findings: boolean;
  scroller: React.RefObject<HTMLDivElement | null>;
  onRef: (id: string, el: HTMLElement | null) => void;
  onFold: (id: string, open: boolean) => void;
  onTick: (id: string, hash: string, on: boolean) => void;
  onCurrent: (id: string) => void;
  onOpenFile?: (path: string) => void;
}) {
  const t = useT();
  const el = useRef<HTMLElement>(null);
  // drawn once it comes near the view, then kept
  const [near, setNear] = useState(false);
  const [large, setLarge] = useState(false);
  const changed = f.added + f.removed;
  const ready = near && read && read.text !== null && read.lines && (changed <= LARGE_DIFF || large);
  // a diff once drawn stays, hidden while its file is folded: what was opened
  // or typed in it isn't lost
  const [drawn, setDrawn] = useState(false);
  if (ready && open && !drawn) setDrawn(true);
  useEffect(() => {
    onRef(f.id, el.current);
    return () => onRef(f.id, null);
  }, [f.id, onRef]);
  useEffect(() => {
    if (near || !el.current) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { root: scroller.current, rootMargin: "1200px 0px" });
    io.observe(el.current);
    return () => io.disconnect();
  }, [near, scroller]);

  const mine = useReview(sessionId ?? "").filter((c) => c.path === (f.reviewPath ?? f.path));
  const notes = mine.filter((c) => !c.finding).length;
  const found = findings ? mine.flatMap((c) => (c.finding ? [c.finding] : [])) : [];
  const worst = worstSeverity(found);
  const Icon = f.status === "A" ? FilePlus : f.status === "D" ? FileMinus : FileText;
  const cut = f.path.lastIndexOf("/") + 1;

  return (
    <article
      ref={el}
      tabIndex={-1}
      aria-label={f.path}
      aria-current={current || undefined}
      data-diff-card={f.path}
      onPointerDown={() => onCurrent(f.id)}
      // (clip, not hidden: the head sticks to the page while a long diff scrolls)
      className={cn("overflow-clip rounded-lg border bg-background outline-none", current ? "border-foreground/45" : "border-border")}
    >
      <header className={cn("sticky top-[-8px] z-10 flex h-9 items-center gap-1.5 bg-panel pl-1 pr-2.5", open && "border-b border-border")}>
        <button
          type="button"
          aria-expanded={open}
          aria-label={t(open ? "diffs.fold" : "diffs.unfold", { file: f.path })}
          title={f.was ? `${f.was} → ${f.path}` : f.path}
          onClick={() => onFold(f.id, !open)}
          className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-label hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {folder && <span className="shrink-0 rounded border border-border px-1 text-caption text-muted-foreground">{folder}</span>}
          <span className="flex min-w-0">
            {cut > 0 && <span className="min-w-0 truncate text-muted-foreground">{f.path.slice(0, cut)}</span>}
            <span className={cn("max-w-full shrink-0 truncate font-medium", seen && "font-normal text-muted-foreground")}>{f.path.slice(cut)}</span>
          </span>
          {f.status === "A" && <span className="shrink-0 text-caption text-ok">{t("chat.turn.added")}</span>}
          {f.status === "D" && <span className="shrink-0 text-caption text-destructive">{t("chat.turn.deleted")}</span>}
          {f.status === "U" && <span className="shrink-0 text-caption text-destructive">{t("diffs.conflict")}</span>}
          {f.was && <span className="shrink-0 text-caption text-muted-foreground">{t("diffs.renamed")}</span>}
        </button>
        {notes > 0 && (
          <span className="flex shrink-0 items-center gap-0.5 text-caption text-muted-foreground" title={t("ws.review.count", { n: notes })}>
            <MessageSquareText className="size-3" aria-hidden />
            {notes}
          </span>
        )}
        {worst && (
          <span title={t("dr.badge", { n: found.length })} className="flex shrink-0">
            <SeverityChip severity={worst} className="tabular-nums">
              <ScanSearch className="size-2.5" aria-hidden />
              {found.length}
            </SeverityChip>
          </span>
        )}
        <span className="shrink-0 text-caption tabular-nums text-ok">+{f.added}</span>
        <span className="shrink-0 text-caption tabular-nums text-destructive">−{f.removed}</span>
        {f.abs && onOpenFile && f.status !== "D" && (
          <button type="button" className={ICON_BTN_SM} aria-label={t("chat.turn.openInEditor")} title={t("chat.turn.openInEditor")} onClick={() => onOpenFile(f.abs!)}>
            <Code2 />
          </button>
        )}
        <label className="flex h-7 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md px-1 text-label text-muted-foreground hover:text-foreground" title={t("diffs.seenTip")}>
          <Checkbox checked={seen} disabled={!read?.hash} onChange={(e) => read?.hash && onTick(f.id, read.hash, e.target.checked)} aria-label={`${t("diffs.seen")}: ${f.path}`} />
          {t("diffs.seen")}
        </label>
      </header>
      {ready && (open || drawn) && (
        <div hidden={!open}>
          <CardDiff text={read.text!} sessionId={sessionId} path={f.reviewPath ?? f.path} findings={findings} />
        </div>
      )}
      {open &&
        !ready &&
        (!near || !read ? (
          <div style={{ height: guessHeight(changed) }} className="px-3 py-2 text-caption text-muted-foreground">
            {near && t("chat.turn.diffLoading")}
          </div>
        ) : read.text === null ? (
          <p className="px-3 py-2 text-caption text-muted-foreground">{t("chat.turn.diffFailed")}</p>
        ) : !read.lines ? (
          <p className="px-3 py-2 text-caption text-muted-foreground">{t(f.status === "U" ? "diffs.conflictEmpty" : "diffs.empty")}</p>
        ) : (
          <p className="flex items-center gap-2 px-3 py-2 text-caption text-muted-foreground">
            {t("diffs.large", { n: changed })}
            <button
              type="button"
              onClick={() => setLarge(true)}
              className="h-6 rounded-md border border-border px-1.5 text-label text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("diffs.largeShow")}
            </button>
          </p>
        ))}
    </article>
  );
});

/** The rows apart from the card's frame: the card draws again when it becomes
 *  the current one, thousands of rows don't. */
const CardDiff = memo(function CardDiff({ text, sessionId, path, findings }: { text: string; sessionId: string | null; path: string; findings: boolean }) {
  return <DiffView page text={text} review={sessionId ? { sessionId, path, findings } : undefined} />;
});
