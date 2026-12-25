// What's new's pictures, one per topic Renviel's releases are about
// (2026-12-07: the top of the modal shows a moving picture of what the point
// is about). Each is a small mockup in Renviel's look —
// monochrome, hairlines, dots in the text colour — that builds up over one
// part (5.2 s, `.tour-lib` in styles.css), holds, and clears to loop. Its
// resting style is the finished picture, so with reduced motion (every
// animation off) it is still the whole scene. Which scene a point of the
// notes gets: lib/whats-new-tour.ts `scenesFor`; 0.0.38's own four stay in
// WhatsNewTour.tsx `Scene`.
import type { CSSProperties, ReactNode } from "react";
import { Bell, Check, GitPullRequest, Lock, RotateCcw, Search } from "lucide-react";
import { IS_MAC } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { TourScene } from "@/lib/whats-new-tour";
import { RenvielMark } from "./RenvielMark";

/** the scenes drawn here (WhatsNewTour draws "card", "launch", "progress", "tour") */
export type LibraryScene = Exclude<TourScene, "card" | "launch" | "progress" | "tour">;

/** appears in turn: k = 0…5 (styles.css `tl-in-k`) */
const tin = (k: number) => `tl-in tl-${k}`;
/** grows from its left edge in turn: k = 0…5 */
const tgrow = (k: number) => `tl-grow tl-${k}`;

/** a bar standing for a line of text */
function Line({ w, strong, k, grow, className }: { w: string; strong?: boolean; k?: number; grow?: boolean; className?: string }) {
  return (
    <i
      className={cn("block h-1.5 shrink-0 rounded-full", strong ? "bg-foreground/50" : "bg-foreground/15", k !== undefined && (grow ? tgrow(k) : tin(k)), className)}
      style={{ width: w }}
    />
  );
}

/** a small window: a title strip with three dots (or what `bar` puts there), then its body */
function Win({ className, children, bar, style }: { className?: string; children: ReactNode; bar?: ReactNode; style?: CSSProperties }) {
  return (
    <div className={cn("relative overflow-hidden rounded-md border border-border bg-card shadow-sm", className)} style={style}>
      <div className="flex h-5 items-center gap-1 border-b border-border px-2">
        <i className="size-1.5 rounded-full bg-foreground/20" />
        <i className="size-1.5 rounded-full bg-foreground/20" />
        <i className="size-1.5 rounded-full bg-foreground/20" />
        {bar}
      </div>
      {children}
    </div>
  );
}

/** a line number in a gutter, as a dot */
function Gutter() {
  return (
    <span className="flex w-4 shrink-0 justify-end">
      <i className="block size-1 rounded-full bg-foreground/25" />
    </span>
  );
}

/** a check in a filled circle */
function Tick({ className }: { className?: string }) {
  return (
    <span className={cn("grid size-3.5 place-items-center rounded-full bg-foreground text-background", className)}>
      <Check className="size-2.5" strokeWidth={3} aria-hidden />
    </span>
  );
}

function Browser() {
  return (
    <Win
      className="w-[228px]"
      bar={
        <span className="ml-2 flex h-3 flex-1 items-center rounded-full border border-border px-1.5">
          <i className={cn("block h-1 w-3/5 rounded-full bg-foreground/40", tgrow(0))} />
        </span>
      }
    >
      {/* the page loading */}
      <span className="tl-load absolute inset-x-0 top-5 h-px origin-left bg-foreground" />
      <div className="relative space-y-1.5 p-2.5">
        <div className={cn("tour-dots h-11 rounded-sm", tin(1))} />
        <Line w="68%" strong k={2} />
        <Line w="92%" k={3} />
        <Line w="54%" k={3} />
        {/* the agent's screenshot: the corners close in, a flash */}
        <span className="tl-snap absolute inset-1">
          <i className="absolute left-0 top-0 size-2.5 rounded-tl-sm border-l-[1.5px] border-t-[1.5px] border-foreground" />
          <i className="absolute right-0 top-0 size-2.5 rounded-tr-sm border-r-[1.5px] border-t-[1.5px] border-foreground" />
          <i className="absolute bottom-0 left-0 size-2.5 rounded-bl-sm border-b-[1.5px] border-l-[1.5px] border-foreground" />
          <i className="absolute bottom-0 right-0 size-2.5 rounded-br-sm border-b-[1.5px] border-r-[1.5px] border-foreground" />
        </span>
        <span className="tl-flash absolute inset-0 bg-foreground/10" />
      </div>
    </Win>
  );
}

/** a prompt's mark, drawn (the mini terminal carries no text) */
function Prompt() {
  return (
    <svg viewBox="0 0 8 8" className="mr-1.5 size-2 shrink-0 text-muted-foreground" aria-hidden>
      <path d="M2 1.5 L5.5 4 L2 6.5" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** `mini`: drawn at half size inside Topics, so the command and the count are
 *  bars instead of text (nothing under the type scale's 11px floor) */
function Terminal({ mini }: { mini?: boolean }) {
  return (
    <Win className="w-[236px]">
      <div className="space-y-[3px] px-2.5 py-2 font-mono text-caption leading-[14px] text-foreground/85">
        {mini ? (
          <div className="flex h-[14px] items-center">
            <Prompt />
            <Line w="34%" strong k={0} grow />
          </div>
        ) : (
          <div className="flex">
            <span className="text-muted-foreground">❯&nbsp;</span>
            <span className="tl-type overflow-hidden whitespace-nowrap" style={{ "--n": 8 } as CSSProperties}>
              npm test
            </span>
          </div>
        )}
        {[70, 52, 84].map((w, k) => (
          <div key={k} className={cn("flex h-[14px] items-center gap-1.5", tin(k + 2))}>
            <i className="size-1 rounded-full bg-foreground/40" />
            <Line w={`${w}%`} />
          </div>
        ))}
        {mini ? (
          <div className={cn("flex h-[14px] items-center gap-1.5", tin(5))}>
            <Tick />
            <Line w="22%" strong />
          </div>
        ) : (
          <div className={cn("flex items-center gap-1.5", tin(5))}>
            <span>✓</span>
            <span className="tabular-nums">128/128</span>
          </div>
        )}
        <div className="flex h-[14px] items-center">
          {mini ? <Prompt /> : <span className="text-muted-foreground">❯&nbsp;</span>}
          <span className="tl-caret h-3 w-1.5 bg-foreground/70" />
        </div>
      </div>
    </Win>
  );
}

function Git() {
  return (
    <div className="flex flex-col items-center gap-3">
      <svg viewBox="0 0 220 84" className="w-[240px] overflow-visible text-foreground" aria-hidden>
        <path d="M6 62 H214" stroke="currentColor" strokeOpacity={0.3} strokeWidth={2} fill="none" />
        <path className="tl-draw" pathLength={1} d="M58 62 C 78 62, 78 26, 98 26 H 142 C 162 26, 162 62, 182 62" stroke="currentColor" strokeWidth={2} fill="none" />
        {[22, 58].map((x) => (
          <circle key={x} cx={x} cy={62} r={4.5} className="fill-card" stroke="currentColor" strokeOpacity={0.5} strokeWidth={2} />
        ))}
        {[100, 121, 142].map((x, k) => (
          <circle key={x} cx={x} cy={26} r={4.5} className={cn("fill-card", tin(k + 1))} stroke="currentColor" strokeWidth={2} />
        ))}
        <circle cx={182} cy={62} r={6} className={cn("fill-current", tin(5))} />
      </svg>
      <div className="flex h-6 items-center gap-1.5 rounded-full border border-border bg-card pl-2 pr-1 shadow-sm">
        <GitPullRequest className="size-3 text-muted-foreground" aria-hidden />
        <Line w="56px" strong />
        <Line w="28px" />
        <Tick className={tin(5)} />
      </div>
    </div>
  );
}

function Review() {
  // a diff's marks are drawn, like the lines: a dash taken out, a cross added
  const rows: { m?: "del" | "add"; w: number }[] = [{ w: 62 }, { m: "del", w: 48 }, { m: "add", w: 74 }, { m: "add", w: 56 }, { w: 40 }, { w: 66 }];
  return (
    <div className="relative">
      <div className="w-[236px] overflow-hidden rounded-md border border-border bg-card py-1 shadow-sm">
        {rows.map((r, k) => (
          <div key={k} className={cn("flex h-[15px] items-center gap-2 px-2", r.m === "add" && "bg-foreground/[0.07]")}>
            <span className="relative grid size-2 shrink-0 place-items-center">
              {r.m && <i className="block h-px w-1.5 bg-muted-foreground" />}
              {r.m === "add" && <i className="absolute block h-1.5 w-px bg-muted-foreground" />}
            </span>
            <Line w={`${r.w}%`} strong={r.m === "add"} />
          </div>
        ))}
      </div>
      {/* a thread on the added line: a comment, a reply, resolved */}
      <div className={cn("absolute left-10 top-[58px] w-[178px] space-y-1.5 rounded-md border border-border bg-card p-2 shadow-md", tin(1))}>
        <div className="flex items-center gap-1.5">
          <i className="size-3 shrink-0 rounded-full bg-foreground/30" />
          <Line w="70%" strong />
          <Tick className={cn("ml-auto", tin(5))} />
        </div>
        <Line w="88%" className="ml-[18px]" />
        <div className={cn("flex items-center gap-1.5 border-t border-border pt-1.5", tin(3))}>
          <i className="size-3 shrink-0 rounded-full border border-foreground/40" />
          <Line w="60%" />
        </div>
      </div>
    </div>
  );
}

function Chat() {
  return (
    <div className="flex w-[240px] flex-col gap-2">
      <div className={cn("ml-auto w-[58%] space-y-1 rounded-lg rounded-br-sm bg-foreground/10 p-2", tin(0))}>
        <Line w="100%" className="bg-foreground/30" />
        <Line w="60%" className="bg-foreground/30" />
      </div>
      <div className="relative h-5">
        {/* thinking, then a tool call that finishes */}
        <span className="tl-think absolute left-1 top-1/2 flex -translate-y-1/2 gap-1">
          <i className="size-1.5 rounded-full bg-foreground/50" />
          <i className="size-1.5 rounded-full bg-foreground/50" />
          <i className="size-1.5 rounded-full bg-foreground/50" />
        </span>
        <div className={cn("absolute left-0 top-0 flex h-5 items-center gap-1.5 rounded-md border border-border bg-card px-1.5", tin(2))}>
          <span className="relative grid size-3 place-items-center">
            <i className="tl-spin tl-spin-done absolute inset-0 rounded-full border-[1.5px] border-foreground/60 border-t-transparent" />
            <Check className={cn("size-3", tin(3))} strokeWidth={3} aria-hidden />
          </span>
          <Line w="54px" strong />
          <Line w="30px" />
        </div>
      </div>
      <div className="space-y-1.5 pl-0.5">
        <Line w="86%" strong k={3} grow />
        <Line w="94%" k={4} grow />
        <Line w="62%" k={5} grow />
      </div>
    </div>
  );
}

function Hub() {
  const at = [0, 60, 120, 180, 240, 300].map((a) => ({ x: 120 + 92 * Math.cos((a * Math.PI) / 180), y: 74 + 52 * Math.sin((a * Math.PI) / 180) }));
  return (
    <div className="relative h-[150px] w-[240px]">
      <svg viewBox="0 0 240 150" className="absolute inset-0 size-full text-foreground" aria-hidden>
        {at.map((p, k) => (
          <line key={k} x1={120} y1={74} x2={p.x} y2={p.y} className="tl-march" stroke="currentColor" strokeOpacity={0.45} strokeWidth={2} strokeLinecap="round" strokeDasharray="0 6" />
        ))}
        {at.map((p, k) => (
          // a session on another CLI: a small window with a prompt in it
          <g key={k} className={tin(k)}>
            <rect x={p.x - 9} y={p.y - 9} width={18} height={18} rx={4} className="fill-card" stroke="currentColor" strokeOpacity={0.55} strokeWidth={1.5} />
            <path d={`M${p.x - 4} ${p.y - 3} l3 3 l-3 3 M${p.x + 0.5} ${p.y + 3.5} h4`} fill="none" stroke="currentColor" strokeOpacity={0.7} strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ))}
      </svg>
      <span className="tl-ping absolute left-1/2 top-[74px] size-10 -translate-x-1/2 -translate-y-1/2 rounded-full border border-foreground/40" />
      <span className="absolute left-1/2 top-[74px] grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border bg-card text-foreground shadow-sm">
        <RenvielMark size={18} />
      </span>
    </div>
  );
}

function Split() {
  const pane = (ws: number[]) => (
    <div className="w-full min-w-[76px] space-y-1.5 p-2">
      {ws.map((w, k) => (
        <Line key={k} w={`${w}%`} strong={k === 0} />
      ))}
    </div>
  );
  return (
    <div className="flex h-[118px] w-[252px] rounded-md border border-border bg-card shadow-sm">
      <div className="min-w-0 flex-[1_1_0]">{pane([60, 90, 70, 80, 50])}</div>
      <div className="tl-pane tl-pane-1 min-w-0 flex-[1_1_0] overflow-hidden border-l border-border">{pane([50, 80, 90, 60])}</div>
      {/* the third pane, then off to a window of its own */}
      <div className="tl-pane tl-pane-2 tour-dots relative min-w-0 flex-[1_1_0] border-l border-border">
        <div className="tl-lift absolute inset-0 overflow-hidden rounded-sm bg-card">{pane([70, 60, 85])}</div>
      </div>
    </div>
  );
}

function Tabs() {
  const tab = (k: number, running = false) => (
    <div key={k} className="relative z-[1] flex h-6 w-[66px] shrink-0 items-center gap-1.5 px-2">
      {running && <i className="tl-spin size-2 shrink-0 rounded-full border-[1.5px] border-foreground/70 border-t-transparent" />}
      <Line w={running ? "60%" : "78%"} strong={k === 0} />
    </div>
  );
  return (
    <div className="w-[284px] overflow-hidden rounded-md border border-border bg-card shadow-sm">
      <div className="relative flex h-7 items-end gap-0.5 border-b border-border bg-foreground/[0.08] px-1">
        {/* the chosen tab */}
        <span className="tl-tabsel absolute bottom-[-1px] left-1 h-6 w-[66px] rounded-t-md border border-b-0 border-border bg-card" />
        {tab(0)}
        {tab(1, true)}
        {tab(2)}
        <div className="tl-tabnew w-[66px] shrink-0 overflow-hidden">{tab(3)}</div>
      </div>
      <div className="space-y-1.5 p-2.5">
        <Line w="44%" strong k={0} />
        <Line w="90%" k={1} />
        <Line w="72%" k={2} />
      </div>
    </div>
  );
}

function Files() {
  const tree = [
    { d: 0, dir: true, w: 70 },
    { d: 1, w: 60 },
    { d: 1, w: 80 },
    { d: 1, w: 50 },
    { d: 0, dir: true, w: 64 },
    { d: 1, w: 72 },
  ];
  const code = [56, 78, 40, 88, 64];
  return (
    <div className="flex h-[118px] w-[272px] overflow-hidden rounded-md border border-border bg-card shadow-sm">
      <div className="relative w-[86px] shrink-0 border-r border-border py-1.5">
        <span className="tl-filesel absolute inset-x-1 top-1.5 h-[15px] rounded-sm bg-foreground/10" />
        {tree.map((r, k) => (
          <div key={k} className="relative flex h-[15px] items-center gap-1 px-1.5" style={{ paddingLeft: 6 + r.d * 9 }}>
            <i className={cn("size-2 shrink-0 rounded-[2px] border border-foreground/50", r.dir && "bg-foreground/30")} />
            <Line w={`${r.w}%`} />
          </div>
        ))}
      </div>
      {/* the gutter's line numbers drawn as dots, like the lines as bars */}
      <div className="flex-1 py-1.5">
        {code.map((w, k) => (
          <div key={k} className={cn("flex h-[15px] items-center gap-2 pr-2", k === 2 && "bg-foreground/[0.06]")}>
            <Gutter />
            <Line w={`${w}%`} strong={k === 0} />
          </div>
        ))}
        <div className="flex h-[15px] items-center gap-2 pr-2">
          <Gutter />
          <Line w="58%" k={3} grow className="bg-foreground/40" />
          <i className="tl-caret -ml-1.5 h-2.5 w-px bg-foreground" />
        </div>
      </div>
    </div>
  );
}

function Notify() {
  return (
    <div className="relative h-[132px] w-[272px]">
      <Win className="absolute bottom-0 left-0 h-[112px] w-[232px]">
        <div className="space-y-2 p-2">
          {[64, 80, 52].map((w, k) => (
            <div key={k} className="flex items-center gap-1.5">
              {/* a session asking for you */}
              <i className={cn("size-1.5 shrink-0 rounded-full", k === 1 ? "tl-blink bg-foreground" : "bg-foreground/25")} />
              <Line w={`${w}%`} strong={k === 1} />
            </div>
          ))}
        </div>
      </Win>
      <div className="tl-toast absolute right-0 top-0 flex w-[156px] items-center gap-2 rounded-lg border border-border bg-card p-2 shadow-md">
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-foreground/10">
          <Bell className="tl-ring size-3.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <Line w="80%" strong />
          <Line w="96%" />
        </div>
      </div>
    </div>
  );
}

function Security() {
  return (
    <div className="flex items-center gap-6">
      <svg viewBox="0 0 48 56" className="h-[72px] w-[62px] text-foreground" aria-hidden>
        <path d="M24 4 L42 11 V27 C42 39 34 47 24 52 C14 47 6 39 6 27 V11 Z" fill="currentColor" fillOpacity={0.06} stroke="currentColor" strokeOpacity={0.25} strokeWidth={2} strokeLinejoin="round" />
        <path className="tl-draw" pathLength={1} d="M24 4 L42 11 V27 C42 39 34 47 24 52 C14 47 6 39 6 27 V11 Z" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
        <path className="tl-draw-2" pathLength={1} d="M16 28 l6 6 l11 -12" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="w-[140px] space-y-1.5 rounded-md border border-border bg-card p-2.5 shadow-sm">
        <Line w="46%" strong />
        <div className="flex h-6 items-center gap-1 rounded-sm border border-border px-1.5">
          {[0, 1, 2, 3, 4, 5].map((k) => (
            <i key={k} className={cn("size-1.5 rounded-full bg-foreground/70", tin(k))} />
          ))}
          <Lock className={cn("ml-auto size-3 text-muted-foreground", tin(5))} aria-hidden />
        </div>
        <Line w="70%" />
      </div>
    </div>
  );
}

function Speed() {
  const arc = "M24 92 A 68 68 0 0 1 160 92";
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 184 104" className="w-[200px] overflow-visible text-foreground" aria-hidden>
        {/* the dial in dots, the reading drawn over it */}
        <path d={arc} fill="none" stroke="currentColor" strokeOpacity={0.3} strokeWidth={4} strokeLinecap="round" strokeDasharray="0 9" />
        <path className="tl-gauge" pathLength={1} d={arc} fill="none" stroke="currentColor" strokeWidth={4} strokeLinecap="round" />
        <g className="tl-needle">
          <line x1={92} y1={92} x2={92} y2={38} stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" />
        </g>
        <circle cx={92} cy={92} r={6} className="fill-card" stroke="currentColor" strokeWidth={2.5} />
      </svg>
      <div className="mt-2 flex w-[180px] items-center gap-1.5">
        <span className="h-1 flex-1 rounded-full" style={{ background: "radial-gradient(circle, color-mix(in srgb, var(--foreground) 35%, transparent) 1px, transparent 1.4px) 0 50% / 5px 4px" }} />
        <span className="relative h-1 w-10 overflow-hidden rounded-full bg-foreground/15">
          <i className={cn("absolute inset-0 origin-left bg-foreground", tgrow(1))} />
        </span>
      </div>
    </div>
  );
}

function Keys() {
  const cap = (label: string, cls: string) => (
    <span className={cn("grid h-8 min-w-8 place-items-center rounded-md border border-b-[3px] border-border bg-card px-2 font-mono text-label text-foreground shadow-sm", cls)}>{label}</span>
  );
  return (
    <div className="flex flex-col items-center gap-2.5">
      <div className="flex gap-1.5">
        {cap(IS_MAC ? "⌘" : "Ctrl", "tl-press tl-press-0")}
        {cap("K", "tl-press tl-press-1")}
      </div>
      {/* the command palette, its choice moving down */}
      <div className={cn("relative w-[210px] overflow-hidden rounded-md border border-border bg-card shadow-md", tin(2))}>
        <div className="flex h-6 items-center gap-1.5 border-b border-border px-2">
          <Search className="size-3 text-muted-foreground" aria-hidden />
          <Line w="40%" k={3} grow className="bg-foreground/40" />
        </div>
        <div className="relative p-1">
          <span className="tl-pick absolute inset-x-1 top-1 h-4 rounded-sm bg-foreground/10" />
          {[62, 78, 50].map((w, k) => (
            <div key={k} className="relative flex h-4 items-center gap-1.5 px-1.5">
              <i className="size-2 rounded-[2px] border border-foreground/40" />
              <Line w={`${w}%`} strong={k === 0} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Settings() {
  return (
    <div className="flex h-[116px] w-[264px] overflow-hidden rounded-md border border-border bg-card shadow-sm">
      <div className="w-[70px] shrink-0 space-y-1 border-r border-border p-1.5">
        {[70, 56, 80, 60].map((w, k) => (
          <div key={k} className={cn("flex h-4 items-center gap-1 rounded-sm px-1", k === 1 && "bg-foreground/10")}>
            <i className="size-1.5 shrink-0 rounded-[2px] bg-foreground/40" />
            <Line w={`${w}%`} strong={k === 1} />
          </div>
        ))}
      </div>
      <div className="flex-1 divide-y divide-border px-2.5 py-1">
        {[0, 1, 2].map((k) => (
          <div key={k} className="flex h-[34px] items-center justify-between gap-2">
            <div className="flex-1 space-y-1">
              <Line w={`${[62, 48, 70][k]}%`} strong />
              <Line w={`${[84, 70, 56][k]}%`} />
            </div>
            <span className={cn("tl-switch relative h-3.5 w-6 shrink-0 rounded-full", `tl-sw-${k}`)}>
              <i className="absolute left-0.5 top-0.5 size-2.5 rounded-full bg-background shadow-sm" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Backgrounds() {
  return (
    <Win className="w-[260px]">
      <div className="relative h-[108px]">
        {/* a gradient, lines, a grid, grain, a picture, all in dots: one after another */}
        <span className="tl-bg tl-bg-0 bgx-dotfade absolute inset-0" />
        <span className="tl-bg tl-bg-1 bgx-lines absolute inset-0" />
        <span className="tl-bg tl-bg-2 bgx-grid absolute inset-0" />
        <span className="tl-bg tl-bg-3 bgx-grain absolute inset-0" />
        <span className="tl-bg tl-bg-4 bgx-halftone absolute inset-0" />
        {/* and how much of it, tuned */}
        <div className="absolute bottom-2 right-2 flex h-6 w-[104px] items-center gap-2 rounded-md border border-border bg-card px-2 shadow-sm">
          <span className="relative h-1 flex-1 rounded-full bg-foreground/15">
            <i className="tl-knob absolute -top-1 left-0 size-3 rounded-full border border-border bg-card shadow-sm" />
          </span>
        </div>
      </div>
    </Win>
  );
}

function Account() {
  return (
    <div className="relative">
      {/* another of your accounts, behind */}
      <div className="absolute -right-3 -top-3 h-full w-full rounded-lg border border-border bg-card/70" />
      <div className="relative w-[196px] space-y-2 rounded-lg border border-border bg-card p-3 shadow-sm">
        <div className="flex items-center gap-2">
          <span className="relative grid size-8 shrink-0 place-items-center rounded-full bg-foreground/10">
            <i className="tl-orbit absolute -inset-1 rounded-full border-[1.5px] border-dotted border-foreground/45" />
            <i className="size-3 rounded-full bg-foreground/35" />
            <Tick className={cn("absolute -bottom-1 -right-1 ring-2 ring-card", tin(5))} />
          </span>
          <div className="flex-1 space-y-1">
            <Line w="70%" strong />
            <Line w="88%" />
          </div>
        </div>
        <div className="flex h-5 items-center rounded-sm border border-border px-1.5">
          <Line w="62%" k={1} grow className="bg-foreground/40" />
        </div>
        <div className="flex h-5 items-center gap-1 rounded-sm border border-border px-1.5">
          {[0, 1, 2, 3, 4].map((k) => (
            <i key={k} className={cn("size-1 rounded-full bg-foreground/60", tin(Math.min(5, 2 + (k >> 1))))} />
          ))}
        </div>
        <div className="relative h-5 overflow-hidden rounded-sm bg-foreground/15">
          <i className={cn("absolute inset-0 origin-left bg-foreground", tgrow(4))} />
        </div>
      </div>
    </div>
  );
}

function Schedule() {
  // the cells a task runs in, in turn
  const runs = new Map([
    [1, 0],
    [9, 1],
    [11, 2],
    [17, 3],
    [19, 4],
  ]);
  return (
    <div className="w-[236px] rounded-md border border-border bg-card p-2.5 shadow-sm">
      <div className="mb-2 flex items-center gap-2">
        <svg viewBox="0 0 20 20" className="size-5 text-foreground" aria-hidden>
          <circle cx={10} cy={10} r={8.5} fill="none" stroke="currentColor" strokeWidth={1.5} />
          <line x1={10} y1={10} x2={10} y2={5.5} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
          <line className="tl-hand" x1={10} y1={10} x2={14} y2={10} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
        </svg>
        <Line w="38%" strong />
        <Line w="22%" className="ml-auto" />
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: 21 }, (_, i) => (
          <span key={i} className="relative grid aspect-square place-items-center rounded-sm border border-border">
            {runs.has(i) && <i className={cn("absolute inset-[3px] rounded-[2px] bg-foreground", tin(runs.get(i)!))} />}
          </span>
        ))}
      </div>
    </div>
  );
}

function Rewind() {
  const xs = [0, 1, 2, 3, 4, 5];
  return (
    <div className="relative h-[112px] w-[266px]">
      {/* the turns, each a point on the line */}
      {xs.map((k) => (
        <div key={k} className="absolute top-2" style={{ left: k * 46 }}>
          <div className={cn("w-[36px]", k > 2 && "tl-after")}>
            <div className={cn("space-y-1 rounded-sm border border-border bg-card p-1", tin(k))}>
              <Line w="90%" strong={k % 2 === 0} />
              <Line w="60%" />
            </div>
          </div>
        </div>
      ))}
      <span className="absolute inset-x-0 top-[66px] h-px bg-foreground/25" />
      {xs.map((k) => (
        <span key={k} className="absolute top-[62px]" style={{ left: k * 46 + 14 }}>
          <span className={cn("block", k > 2 && "tl-after")}>
            <i className={cn("block size-2 rounded-full bg-foreground", tin(k))} />
          </span>
        </span>
      ))}
      {/* the playhead goes along, then back to the third turn */}
      <span className="tl-head absolute left-[17px] top-[54px] h-6 w-0.5 rounded-full bg-foreground" />
      <span className="tl-back absolute left-[98px] top-[84px] grid size-6 place-items-center rounded-full border border-border bg-card text-foreground shadow-sm">
        <RotateCcw className="size-3.5" aria-hidden />
      </span>
    </div>
  );
}

/** the pictures "topics" goes through, one a quarter of the part */
const TOPIC_TURNS: LibraryScene[] = ["browser", "terminal", "git", "settings"];
/** how Topics draws them at half size: text-free (the terminal's command and
 *  count as bars) */
const MINI: Partial<Record<LibraryScene, () => ReactNode>> = { terminal: () => <Terminal mini /> };

/** What's new's own card with the topics' pictures in its picture slot, one
 *  after another, each building up in its quarter (0.0.46, "A picture for
 *  every change") */
function Topics() {
  return (
    <div className="w-[236px] overflow-hidden rounded-md border border-border bg-card shadow-sm">
      <div className="relative h-[100px] overflow-hidden border-b border-border bg-foreground/[0.04]">
        {TOPIC_TURNS.map((s, k) => {
          const Draw = MINI[s] ?? DRAW[s];
          return (
            <div key={s} className={cn("tl-topic absolute inset-0", `tl-topic-${k}`)} data-topic={s}>
              <div className="tl-mini">
                <Draw />
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex gap-1 px-2 pt-2">
        {TOPIC_TURNS.map((s, k) => (
          <span key={s} className="relative h-[3px] flex-1 overflow-hidden rounded-full bg-foreground/15">
            <span className={cn("tour-seg absolute inset-0 origin-left rounded-full bg-foreground", `tour-seg-${k}`)} />
          </span>
        ))}
      </div>
      <div className="space-y-1 p-2">
        <Line w="50%" strong />
        <Line w="100%" />
      </div>
    </div>
  );
}

const DRAW: Record<LibraryScene, () => ReactNode> = {
  browser: Browser,
  terminal: () => <Terminal />,
  git: Git,
  review: Review,
  chat: Chat,
  hub: Hub,
  split: Split,
  tabs: Tabs,
  files: Files,
  notify: Notify,
  security: Security,
  speed: Speed,
  keys: Keys,
  settings: Settings,
  backgrounds: Backgrounds,
  account: Account,
  schedule: Schedule,
  rewind: Rewind,
  topics: Topics,
};

/** the scenes this file draws (tests) */
export const LIBRARY_SCENES = Object.keys(DRAW) as LibraryScene[];

/** one topic's picture, filling What's new's picture area */
export function LibraryScenePicture({ scene }: { scene: LibraryScene }) {
  const Draw = DRAW[scene];
  return (
    <div className="tour-scn tour-lib absolute inset-0 grid place-items-center" data-scene={scene} aria-hidden>
      <Draw />
    </div>
  );
}
