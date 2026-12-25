// The notch island (macOS and Windows) — rendered instead of <App/> in the "island" window
// (main.rs → island.rs). A black pill over the MacBook notch (or a small one
// under the menu bar on a screen without one) with a dot per state: the
// sidebar's own attention marks (AttentionBadge's `AttentionGlyph`: grey =
// running, orange = waiting for the person, red = failed). Pointing at it expands it into a panel listing those
// sessions; a row opens its session in the main window.
//
// With nothing to follow the island is the notch itself (black, no wings, no
// shadow: invisible), and pointing at the notch opens a panel that depends on
// where the person is (lib/island.ts `islandIdle`): a first launch with no
// account signed in, accounts but no session yet, or in use with nothing
// running (each account's tightest limit, the last sessions, "New session").
// A screen without a notch has no idle island (island.rs hides it). The first
// launch is the exception: a black notch draws nobody's eye, so then the app's
// own edge light (EdgeLight, the Welcome card's) runs round the notch — on
// its left, lower and right edge, the island a hairline larger than the notch
// so the light shows (no wings, it takes no room from the menu bar) — and a
// small welcome pill shows on a screen without a notch.
//
// The window is transparent and click-through while collapsed; island.rs
// watches the cursor and says when it is expanded (`island-expanded`), so
// hovering works while Renviel isn't the active app. The main window sends
// the list (`island-feed`); the turns' steps and times come from
// `running_turns`, read here while the panel is open.
import { stepLabel } from "@/lib/tool-label";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ChartPie, ChevronRight, Layers, Plus } from "lucide-react";
import { api, type RunningTurn } from "../api";
import { LangContext, resolveLang, useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import {
  fmtElapsed,
  islandCounts,
  islandStates,
  type IslandFeed,
  type IslandGeometry,
  type IslandIdle,
  type IslandItem,
  type IslandState,
} from "../lib/island";
import { shortAgo } from "../lib/session-row";
import { reducedMotion } from "../lib/appearance";
import appIcon from "../assets/app-icon.png";
import { MyAvatarMark } from "./MyAvatar";
import { AttentionGlyph, attentionLabel } from "./AttentionBadge";
import { ProviderLogo } from "./ProviderLogo";
import { EdgeLight } from "./EdgeLight";

/** the expanded panel's width (island.rs WIN_W leaves room around it) */
const PANEL_W = 360;
/** rows shown before "N more in Renviel" */
const MAX_ROWS = 6;
/** a stand-in until island.rs sends the real geometry: a 14" MacBook Pro's notch,
 *  on Windows the plain pill (island.rs PLAIN_PILL_*) */
const FALLBACK: IslandGeometry = /Win/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "")
  ? { pill_w: 168, pill_h: 26, notch_w: 0, setup_pill_w: 168, win_w: 400, win_h: 420 }
  : { pill_w: 277, pill_h: 32, notch_w: 185, setup_pill_w: 191, win_w: 400, win_h: 420 };

const COUNT_KEY: Record<IslandState, I18nKey> = {
  "needs-you": "island.count.needs",
  error: "island.count.error",
  running: "island.count.running",
};

/** a state's dot: the sidebar's mark, nothing of its own */
function Dot({ state }: { state: IslandState }) {
  return (
    <span className="flex shrink-0">
      <AttentionGlyph state={state} />
    </span>
  );
}

/** the panel is open: only then does cut-off text move */
const Open = createContext(false);

/** fade at each edge of a moving text, and the room the text keeps for it */
const FADE = 6;

/** Text that doesn't fit its box: while the panel is open it slides to its end and
 *  back inside its own box (a pause at each end, ~30 px/s), its edges fading; it
 *  stays cut off when it fits, while the panel is closed and under reduced motion.
 *  `className` sizes the box (it must be able to shrink: `min-w-0` / a width). */
function Marquee({ text, className }: { text: string; className?: string }) {
  const open = useContext(Open);
  const box = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(0);
  useLayoutEffect(() => {
    const b = box.current;
    const i = inner.current;
    if (!b || !i) return;
    // the box's own overflow: the text is an inline run while it rests (so it can
    // end in "…"), and an inline-block only while it moves
    const measure = () => setOver(Math.max(0, b.scrollWidth - b.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(b);
    ro.observe(i);
    return () => ro.disconnect();
  }, [text]);
  const moving = open && over > 1 && !reducedMotion();
  useEffect(() => {
    const i = inner.current;
    if (!moving || !i?.animate) return;
    const hold = 1400;
    const travel = Math.max(900, (over / 30) * 1000);
    const total = 2 * hold + 2 * travel;
    const at = (x: number, offset: number) => ({ transform: `translateX(${x}px)`, offset, easing: "ease-in-out" });
    const anim = i.animate(
      [at(0, 0), at(0, hold / total), at(-over, (hold + travel) / total), at(-over, (2 * hold + travel) / total), at(0, 1)],
      { duration: total, iterations: Infinity }
    );
    return () => anim.cancel();
  }, [moving, over, text]);
  const fade = `linear-gradient(to right, transparent, black ${FADE}px, black calc(100% - ${FADE}px), transparent)`;
  return (
    <span
      ref={box}
      className={cn("block overflow-hidden whitespace-nowrap", !moving && "text-ellipsis", className)}
      // the box starts FADE px early, so the left fade never eats the first letter
      // at rest; its right edge stays where the layout put it
      style={{ marginLeft: -FADE, paddingLeft: moving ? 0 : FADE, ...(moving ? { maskImage: fade, WebkitMaskImage: fade } : {}) }}
      title={text}
    >
      <span ref={inner} className={moving ? "inline-block" : undefined} style={moving ? { paddingInline: FADE } : undefined}>
        {text}
      </span>
    </span>
  );
}

/** A button's action on the primary button's press, not on `click`: right after
 *  Renviel stops being the active app, WebKit delivers the first press on this
 *  (never key, never activating) window as a mousedown but makes no click of it
 *  (seen on macOS 26.6: every other row click was lost). The window can't take
 *  the keyboard, so there is no keyboard path to keep. */
const press = (act: () => void) => ({
  onPointerDown: (e: React.PointerEvent) => {
    if (e.button === 0) act();
  },
});

function Row({ item, turn, now }: { item: IslandItem; turn: RunningTurn | undefined; now: number }) {
  const t = useT();
  const detail =
    item.state === "running" ? (turn?.step ? stepLabel(turn.step, t) : t("tray.thinking")) : attentionLabel(t, { state: item.state, reason: item.reason });
  return (
    <button
      type="button"
      {...press(() => void api.showMainWindow(item.session_id))}
      aria-label={t("island.open", { title: item.title })}
      className="group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40"
    >
      <span className="flex size-3 shrink-0 items-center justify-center">
        <Dot state={item.state} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <Marquee text={item.title} className="min-w-0 flex-1 text-label font-medium text-white" />
          {turn && (
            <span className="ml-auto shrink-0 font-mono text-caption tabular-nums text-neutral-400">
              {fmtElapsed(now - turn.started)}
            </span>
          )}
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-caption text-neutral-400">
          <ProviderLogo provider={item.provider} className="size-3 shrink-0" />
          <Marquee text={item.label} className="max-w-[40%] shrink-0" />
          <span className="shrink-0">·</span>
          <Marquee text={detail} className={cn("min-w-0 flex-1", item.state === "running" && "font-mono")} />
        </span>
      </span>
      <ChevronRight className="size-3.5 shrink-0 text-white opacity-30 group-hover:opacity-70" aria-hidden />
    </button>
  );
}


/** EdgeLight's spin (styles.css `.edge-light-spin`): its length and the delay it starts after */
const HOLO_SPIN_MS = 4000;
const HOLO_DELAY_MS = 350;
/** Where in a spin the light passes the bottom centre: the conic gradient starts
 *  at the spin's angle (0° = up, clockwise) and its brightest colours sit ~65°
 *  further on, so they point straight down (180°) at an angle of ~115°, i.e. 32%
 *  into the spin. On the wide, flat island the light moves slowest there. */
const BOTTOM_PASS = 0.32;

/** A soft glow under the island's bottom centre that swells as the edge light
 *  passes there — where it slows — and fades as it moves on; in step with
 *  EdgeLight's spin (same length, same start delay). Nothing under reduced
 *  motion. */
function PassGlow({ top }: { top: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el?.animate || reducedMotion()) return;
    const at = (offset: number, opacity: number, scale: number) => ({
      offset,
      opacity,
      transform: `translateX(-50%) scaleX(${scale})`,
      easing: "ease-in-out",
    });
    const glow = el.animate(
      [
        at(0, 0, 0.6),
        at(BOTTOM_PASS - 0.1, 0, 0.6),
        at(BOTTOM_PASS, 1, 1),
        at(BOTTOM_PASS + 0.12, 0, 0.6),
        at(1, 0, 0.6),
      ],
      { duration: HOLO_SPIN_MS, delay: HOLO_DELAY_MS, iterations: Infinity }
    );
    return () => glow.cancel();
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute left-1/2 opacity-0"
      style={{
        top: top - 4,
        width: 72,
        height: 8,
        borderRadius: 9999,
        background: "radial-gradient(closest-side, rgb(240 171 252 / 0.95), rgb(196 181 253 / 0.6) 45%, transparent)",
        filter: "blur(3px)",
        transform: "translateX(-50%) scaleX(0.6)",
      }}
    />
  );
}

/** the white call-to-action of the idle panels */
function Cta({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <button
      type="button"
      {...press(onPress)}
      className="mt-3 inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-white px-4 text-label font-semibold text-black hover:bg-white/90"
    >
      {label}
    </button>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="px-2.5 pb-1 pt-2 text-caption font-medium text-neutral-400">{children}</div>;
}

/** What the panel offers while nothing runs, by scenario. */
function IdlePanel({ idle, nowMs }: { idle: IslandIdle; nowMs: number }) {
  const t = useT();
  const lang = resolveLang(useContext(LangContext));
  const open = (id?: string) => void api.showMainWindow(id);
  if (idle.kind === "setup") {
    return (
      <div className="flex flex-col items-center px-4 pb-1 pt-2 text-center">
        <img src={appIcon} alt="" className="size-9 rounded-[22%]" />
        <div className="mt-2 text-body font-semibold text-white">{t("island.idle.setup.title")}</div>
        <div className="mt-1 text-label leading-snug text-neutral-400">{t("island.idle.setup.body")}</div>
        <Cta label={t("island.idle.setup.cta")} onPress={() => open()} />
      </div>
    );
  }
  if (idle.kind === "start") {
    return (
      <div className="flex flex-col items-center px-4 pb-1 pt-2 text-center">
        <div className="text-body font-semibold text-white">{t("island.idle.start.title")}</div>
        <div className="mt-1 text-label leading-snug text-neutral-400">{t("island.idle.start.body")}</div>
        <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
          {idle.accounts.map((a, i) => (
            <span key={i} className="inline-flex h-6 items-center gap-1.5 rounded-full bg-white/[0.08] px-2.5 text-caption text-neutral-200">
              <ProviderLogo provider={a.provider} className="size-3 shrink-0" />
              <Marquee text={a.label} className="max-w-[110px] min-w-0" />
            </span>
          ))}
        </div>
        <Cta label={t("island.idle.start.cta")} onPress={() => open()} />
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <div className="px-2.5 pb-0.5 text-caption font-medium text-neutral-400">{t("island.idle.title")}</div>
      {/* no limits or accounts here (owner, 2026-11-27): Usage opens them in the app */}
      {idle.recent.length > 0 && (
        <>
          <SectionTitle>{t("island.idle.recent")}</SectionTitle>
          {idle.recent.map((r) => (
            <button
              key={r.session_id}
              type="button"
              {...press(() => open(r.session_id))}
              aria-label={t("island.open", { title: r.title })}
              className="group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-white/[0.08]"
            >
              <ProviderLogo provider={r.provider} className="size-3.5 shrink-0" />
              <Marquee text={r.title} className="min-w-0 flex-1 text-label text-white" />
              <span className="shrink-0 text-caption tabular-nums text-neutral-500">{shortAgo(r.at, nowMs, lang)}</span>
              <ChevronRight className="size-3.5 shrink-0 text-white opacity-30 group-hover:opacity-70" aria-hidden />
            </button>
          ))}
        </>
      )}
      <button
        type="button"
        {...press(() => open())}
        className="mt-1 flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-label text-neutral-300 hover:bg-white/[0.08] hover:text-white"
      >
        <Plus className="size-3.5 shrink-0" aria-hidden />
        {t("island.idle.new")}
      </button>
      <button
        type="button"
        {...press(() => void api.showMainWindow(undefined, "usage"))}
        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-label text-neutral-300 hover:bg-white/[0.08] hover:text-white"
      >
        <ChartPie className="size-3.5 shrink-0" aria-hidden />
        {t("island.idle.usage")}
      </button>
    </div>
  );
}

export function Island({
  feed,
  geometry,
  expanded,
  onHover,
  onPanelSize,
}: {
  feed: IslandFeed;
  geometry: IslandGeometry;
  expanded: boolean;
  /** the browser preview expands on its own pointer; the real window gets it from island.rs */
  onHover?: (over: boolean) => void;
  onPanelSize?: (width: number, height: number) => void;
}) {
  const t = useT();
  const counts = useMemo(() => islandCounts(feed.items), [feed]);
  const states = islandStates(counts);
  const notch = geometry.notch_w > 0;
  const g = geometry;
  // nothing to follow: the island is the notch itself (or nothing, island.rs
  // hides it on a screen without one) until it is pointed at — except on a first
  // launch, which announces itself (island.rs `PillMode::Setup`)
  const idle = feed.items.length === 0;
  // an update shows nothing here (owner, 2026-12-08): the card and the
  // window's cover say it, the notch stays as it was
  const setup = idle && feed.idle?.kind === "setup";
  const quiet = idle && !setup;
  // quiet or a first launch, over a notch: the notch and a hairline round it,
  // where an edge light runs (quiet: a dim one, only marking where the island is)
  const pillW = setup || (quiet && notch) ? g.setup_pill_w : quiet ? g.notch_w : g.pill_w;
  // never narrower open than closed
  const panelW = Math.max(PANEL_W, pillW);
  // closed, the island is never taller than the notch (owner, 2026-10-27: the
  // 3 pt it reached below for its edge light touched a full-screen app's top);
  // the light shows on its sides, which stand 3 pt out beside the notch
  const closedH = g.pill_h;

  // the steps and times of the turns in flight, while the panel is open
  const [turns, setTurns] = useState<Map<string, RunningTurn>>(new Map());
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!expanded) return;
    const read = () =>
      api
        .runningTurns()
        .then((list) => setTurns(new Map(list.map((r) => [r.session_id, r]))))
        .catch(() => {});
    read();
    setNow(Date.now() / 1000);
    const h = setInterval(() => {
      setNow(Date.now() / 1000);
      read();
    }, 1000);
    return () => clearInterval(h);
  }, [expanded, feed]);

  // the panel's height, measured on the laid-out (but hidden) content so it is
  // known before the panel opens
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodyH, setBodyH] = useState(0);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setBodyH(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const panelH = Math.min(g.win_h, g.pill_h + bodyH);
  useEffect(() => {
    onPanelSize?.(panelW, panelH);
  }, [onPanelSize, panelW, panelH]);

  const shown = feed.items.slice(0, MAX_ROWS);
  const more = feed.items.length - shown.length;
  const radius = expanded ? 22 : notch ? 12 : g.pill_h / 2;
  const top = counts.top;
  const summary = top ? t(COUNT_KEY[top], { n: counts[top] }) : "";

  return (
    <Open.Provider value={expanded}>
      <div
        role="region"
        aria-label={t("island.label")}
        onMouseEnter={onHover ? () => onHover(true) : undefined}
        onMouseLeave={onHover ? () => onHover(false) : undefined}
        className={cn(
          "absolute left-1/2 top-0 -translate-x-1/2 overflow-hidden bg-black text-white transition-[width,height,border-radius] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
          // a shadow under an idle, closed island would draw the notch's outline
          (!quiet || expanded) && "shadow-[0_8px_30px_rgb(0_0_0/0.35)]"
        )}
        style={{
          width: expanded ? panelW : pillW,
          height: expanded ? panelH : closedH,
          borderRadius: notch ? `0 0 ${radius}px ${radius}px` : radius,
        }}
      >
        {/* a first launch: the app's edge light running round the island, closed
            and open — one element across both, so the spin goes on instead of
            starting over (its top edge sits in the notch, out of sight); reduced
            motion hides EdgeLight, so a still hairline stands in */}
        {setup && (
          <span
            aria-hidden
            data-holo
            className="pointer-events-none absolute inset-0 motion-reduce:border motion-reduce:border-violet-300/50"
            // only the left, lower and right edges: the top one would peek out
            // beside the notch at the screen's very top
            style={{ borderRadius: "inherit", clipPath: "inset(2px 0 0 0)" }}
          >
            <EdgeLight />
          </span>
        )}
        {/* nothing to follow: a dim edge light round the notch, near black, only
            saying where the island is (owner, 2026-10-21: noticed, never loud);
            under reduced motion nothing, the notch alone */}
        {quiet && notch && (
          <EdgeLight tone="notch" style={{ clipPath: "inset(2px 0 0 0)" }} />
        )}
        {/* the pill's row: dots on the left, the count on the right, the notch in between */}
        <div className="relative flex items-center" style={{ height: g.pill_h }}>
          {quiet || (setup && notch) ? null : setup ? (
            <div className="flex w-full items-center justify-center gap-1.5 px-3">
              <img src={appIcon} alt="" className="size-[14px] rounded-[4px]" />
              <span className="truncate text-label font-medium text-neutral-200">{t("island.idle.setup.title")}</span>
            </div>
          ) : notch ? (
            <>
              <div className="flex flex-1 items-center gap-1 pl-3" title={summary}>
                {/* the person's avatar (lib/my-avatar.ts), then the states' dots */}
                <MyAvatarMark size={18} className="mr-1" />
                {states.map((s) => (
                  <Dot key={s} state={s} />
                ))}
              </div>
              <div className="shrink-0" style={{ width: g.notch_w }} />
              {/* how many sessions it follows: grey, the dots on the left carry the states */}
              <div className="flex flex-1 items-center justify-end gap-1 pr-3.5 text-muted-foreground">
                <Layers className="size-3 shrink-0" aria-hidden />
                <span className="text-label font-semibold tabular-nums">{feed.items.length || ""}</span>
              </div>
            </>
          ) : (
            <div className="flex w-full items-center justify-center gap-1.5 px-3">
              <MyAvatarMark size={18} className="mr-0.5" />
              {states.map((s) => (
                <Dot key={s} state={s} />
              ))}
              <span className="ml-1 truncate text-label font-medium text-neutral-200">{summary}</span>
            </div>
          )}
        </div>
        {/* the panel: laid out at its full width all the time (measured), shown when expanded */}
        <div
          ref={bodyRef}
          aria-hidden={!expanded}
          className={cn(
            "absolute left-0 px-2 pb-2.5 pt-1 transition-opacity duration-150 motion-reduce:transition-none",
            expanded ? "opacity-100 delay-75" : "pointer-events-none invisible opacity-0"
          )}
          style={{ top: g.pill_h, width: panelW }}
        >
          {idle ? (
            feed.idle && <IdlePanel idle={feed.idle} nowMs={now * 1000} />
          ) : (
            <>
              {notch && summary && <div className="px-2.5 pb-1 text-caption font-medium text-neutral-400">{summary}</div>}
              <div className="flex flex-col">
                {shown.map((item) => (
                  <Row key={item.session_id} item={item} turn={turns.get(item.session_id)} now={now} />
                ))}
              </div>
              {more > 0 && (
                <button
                  type="button"
                  {...press(() => void api.showMainWindow())}
                  className="mt-0.5 w-full rounded-xl px-2.5 py-1.5 text-left text-caption text-neutral-400 hover:bg-white/[0.08] hover:text-neutral-200"
                >
                  {t("island.more", { n: more })}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {/* the glow sits outside the island's shape (which clips): under its bottom
          centre, closed or open (the pass is at the same point of the spin) */}
      {setup && notch && <PassGlow top={expanded ? panelH : closedH} />}
    </Open.Provider>
  );
}

/** The island window's root: its data from island.rs, its language from Settings. */
export default function NotchIsland() {
  const [lang, setLang] = useState("system");
  const [feed, setFeed] = useState<IslandFeed>({ items: [], idle: null });
  const [geometry, setGeometry] = useState<IslandGeometry | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    // the window is transparent around the island's shape; dark tokens for the logos
    document.documentElement.classList.add("tray-window", "dark");
    const syncLang = () =>
      api
        .getSettings()
        .then((s) => setLang(s.language ?? "system"))
        .catch(() => {});
    syncLang();
    api
      .islandView()
      .then((v) => {
        setFeed(v.feed);
        setGeometry(v.geometry);
        setExpanded(v.expanded);
      })
      .catch(() => {});
    const uns = [
      listen<IslandFeed>("island-feed", (e) => setFeed(e.payload)),
      listen<boolean>("island-expanded", (e) => setExpanded(e.payload)),
      listen<IslandGeometry>("island-geometry", (e) => setGeometry(e.payload)),
      listen("settings-changed", syncLang),
    ];
    return () => uns.forEach((u) => void u.then((f) => f()));
  }, []);

  const report = useCallback((w: number, h: number) => {
    api.islandPanel(w, h).catch(() => {});
  }, []);

  return (
    <LangContext.Provider value={lang}>
      <Island feed={feed} geometry={geometry ?? FALLBACK} expanded={expanded} onPanelSize={report} />
    </LangContext.Provider>
  );
}
