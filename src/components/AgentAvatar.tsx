import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SHAPES, faceInk, type Face } from "@/lib/agents";
import { gazeOffset, moodAfter, watchPointer, type Mood } from "@/lib/agent-gaze";
import { onMotionChange, reducedMotion } from "@/lib/appearance";
import { pathBox, unionBox, type Box } from "@/lib/path-box";

// A face (lib/agents.ts): a flat shape and two eyes that move like a small
// creature: the person's avatar and Duo wear it; the
// suggestion cards are in Suggestion.tsx. Motion lives in styles.css (`.agent-av`): two layers, the
// state's motion over a breath, and eyes of their own; transform and opacity
// only. It stops when reduced motion is asked for, off screen and while the
// window is hidden.
//
// Every moving part is an HTML layer around a piece of SVG (2026-12-09): a
// transform on an SVG group is repainted on the main thread every frame (the
// rail's face cost ~3 % of a core in WebContent plus ~2 % in the GPU process,
// asleep too), the same keyframes on an HTML element are composited: 0.0 %
// in the page's and graphics processes (the window server still moves the
// layers, a little). Each layer has the box of the SVG group it replaces
// (its fill-box, lib/path-box.ts), so origins and percentages land where they
// did and the face looks the same.

/** what the face is doing: the attention layer's states */
export type AgentState = "idle" | "think" | "work" | "wait" | "done" | "error";

/** the eyes each state wears */
const EXPR: Record<AgentState, "neutral" | "happy" | "sleepy" | "alert" | "closed"> = {
  idle: "neutral",
  think: "neutral",
  work: "neutral",
  wait: "alert",
  done: "happy",
  error: "sleepy",
};

/** a face's fill on each theme and its eyes (lib/agents.ts faceInk: lightness
 *  moved only as far as 3:1 needs); `theme` draws one theme's fill on both,
 *  for a preview of the other theme */
const fillOf = (f: Face, theme?: "dark" | "light") => {
  const ink = faceInk(f);
  if (theme) ink["--c"] = ink["--c-light"] = theme === "dark" ? ink["--c"] : ink["--c-light"];
  return ink as CSSProperties;
};

/** one eye's outline when it is a line (asleep, glad), else null (a pill) */
const eyePath = (cx: number, cy: number, expr: (typeof EXPR)[AgentState]) =>
  expr === "closed" ? `M${cx - 1.5} ${cy + 0.4}q1.5 1 3 0` : expr === "happy" ? `M${cx - 1.6} ${cy + 0.7}Q${cx} ${cy - 1.9} ${cx + 1.6} ${cy + 0.7}` : null;

function Eyes({ face, expr }: { face: Face; expr: (typeof EXPR)[AgentState] }) {
  const s = SHAPES[face.shape];
  return (
    <>
      {[-1, 1].map((side) => {
        const cx = 12 + side * s.ex;
        const cy = s.ey;
        const d = eyePath(cx, cy, expr);
        // asleep: two closed lids, a soft curve; glad: two arcs
        if (d) return <path key={side} d={d} fill="none" stroke="var(--eye)" strokeWidth={expr === "closed" ? 1.2 : 1.5} strokeLinecap="round" />;
        const w = expr === "alert" ? 2.8 : expr === "sleepy" ? 3.2 : 2.3;
        const h = expr === "alert" ? 5.4 : expr === "sleepy" ? 1.3 : 4.2;
        return <rect key={side} x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={Math.min(w, h) / 2} fill="var(--eye)" />;
      })}
    </>
  );
}

/** a shape's fill-box, worked out once per outline */
const boxes = new Map<string, Box>();
const shapeBox = (d: string) => {
  let b = boxes.get(d);
  if (!b) boxes.set(d, (b = pathBox(d)));
  return b;
};

/** the face's whole 24-unit box */
const FULL: Box = { x: 0, y: 0, w: 24, h: 24 };

/** An HTML layer over `b` (in the face's 24-unit box) placed inside its
 *  parent layer's box `inBox`, `k` px a unit. Corners on whole px: a
 *  composited layer lands on a whole pixel, and the drawing inside, put back
 *  by the same rounded amount, then sits exactly where the SVG drew it (a
 *  fraction moved some faces by one device pixel; the origin moves < 0.5 px). */
const at = (b: Box, k: number, inBox: Box = FULL): CSSProperties => ({
  left: Math.round(b.x * k) - Math.round(inBox.x * k),
  top: Math.round(b.y * k) - Math.round(inBox.y * k),
  width: b.w * k,
  height: b.h * k,
});

/** stops the loops off screen and while the window is hidden */
function useStill(ref: React.RefObject<Element | null>): boolean {
  const [off, setOff] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setOff(!e.isIntersecting));
    io.observe(el);
    const vis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", vis);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
    };
  }, [ref]);
  return off || hidden;
}

/** One agent's face, `size` px across, doing `state`. At 16 px and under
 *  only the breath and the blink stay, with nothing drawn around it.
 *
 *  An idle face (or a glad, "done" one) also sees the cursor (owner,
 *  2026-11-27; lib/agent-gaze.ts): inside its field the eyes follow it and
 *  the body leans toward it, a sleeping face wakes (two blinks and a hop),
 *  on the face it is glad (^ ^), a click gives a little "boop". Left alone it
 *  dozes and falls asleep. Reduced motion: it wakes and sleeps, but its eyes
 *  don't travel. `watch={false}` keeps a face out of it. */
export function AgentAvatar({
  face: own,
  size = 24,
  state = "idle",
  className,
  watch = true,
  still: stopped = false,
  theme,
  cap,
  dot: withDot = true,
}: {
  /** the face to draw: the person's (lib/my-avatar.ts faceOf) or Duo's */
  face: Face;
  size?: number;
  state?: AgentState;
  className?: string;
  watch?: boolean;
  /** no motion at all (the person's avatar can be set still) */
  still?: boolean;
  /** one theme's colours whatever the app's (the colour picker's previews) */
  theme?: "dark" | "light";
  /** something worn on the head, in the drawing's own box: it leans and breathes with it */
  cap?: ReactNode;
  /** the state's dot at its corner (off where a count or a line says it) */
  dot?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const still = useStill(ref) || stopped;
  const face: Face = own;
  const s = SHAPES[face.shape];
  const tiny = size <= 16;
  const [ax, ay] = s.at;
  const gazes = watch && !tiny && (state === "idle" || state === "done");
  const [mood, setMood] = useState<Mood>("awake");
  const [waking, setWaking] = useState(false);
  const moodRef = useRef<Mood>("awake");
  const lastSeen = useRef(Date.now());
  /** the cursor is in the field now (a still cursor sends no moves) */
  const inside = useRef(false);
  const gazeRef = useRef<HTMLSpanElement>(null);
  const leanRef = useRef<HTMLSpanElement>(null);
  const breathRef = useRef<HTMLSpanElement>(null);
  const [calm, setCalm] = useState(() => reducedMotion());
  useEffect(() => onMotionChange(() => setCalm(reducedMotion())), []);
  const to = (m: Mood) => {
    if (moodRef.current === m) return;
    moodRef.current = m;
    setMood(m);
  };
  /** px a unit of the face's 24-unit box */
  const k = size / 24;
  const aim = (x: number, y: number, lean: number) => {
    if (gazeRef.current) gazeRef.current.style.transform = x || y ? `translate(${(x * k).toFixed(2)}px, ${(y * k).toFixed(2)}px)` : "";
    if (leanRef.current) leanRef.current.style.transform = lean ? `rotate(${lean.toFixed(1)}deg)` : "";
  };

  // the cursor, while the face is on screen and its window shown
  useEffect(() => {
    if (!gazes || still || !ref.current) return;
    const el = ref.current;
    return watchPointer(el, size, (g) => {
      inside.current = !!g?.inside;
      if (!g || !g.inside) {
        aim(0, 0, 0);
        if (moodRef.current === "glad") to("watch");
        return;
      }
      lastSeen.current = Date.now();
      if (moodRef.current === "sleep" || moodRef.current === "drowsy") {
        // waking: two blinks and a little hop, then it looks
        setWaking(true);
        window.setTimeout(() => setWaking(false), 520);
      }
      to(g.over ? "glad" : "watch");
      if (calm) return aim(0, 0, 0);
      // in the face's 24-unit box; aim() turns it into px for the eyes' layer
      const o = gazeOffset(g.dx, g.dy, size);
      aim(o.x, o.y, o.lean);
    });
  }, [gazes, still, size, calm]);

  // left alone: awake, then drowsy, then asleep
  useEffect(() => {
    if (!gazes) {
      to("awake");
      aim(0, 0, 0);
      return;
    }
    lastSeen.current = Date.now();
    const id = window.setInterval(() => {
      if (inside.current) {
        lastSeen.current = Date.now();
        return;
      }
      // before the first step nothing changes (watching, glad or just awake)
      const next = moodAfter(Date.now() - lastSeen.current);
      if (next !== "watch") to(next);
    }, 1000);
    return () => window.clearInterval(id);
  }, [gazes]);

  const boop = () => {
    if (!gazes) return;
    lastSeen.current = Date.now();
    to("glad");
    const b = breathRef.current;
    if (!b || calm) return;
    b.classList.remove("agent-boop");
    void b.offsetWidth;
    b.classList.add("agent-boop");
  };

  const shownMood = gazes ? mood : null;
  const expr: (typeof EXPR)[AgentState] =
    shownMood === "sleep" && !waking ? "closed" : shownMood === "drowsy" ? "sleepy" : shownMood === "glad" ? "happy" : EXPR[state];
  // the layers' boxes, each the fill-box of the SVG group it stands for: the
  // shape (the breath), the shape with its state dot (the lean and the
  // state's motion); the eyes blink about their own centre
  const body = shapeBox(s.d);
  const dot = withDot && !tiny && (state === "wait" || state === "error");
  const dotBox: Box = { x: ax + 1 - 2.6, y: ay - 1 - 2.6, w: 5.2, h: 5.2 };
  const move = dot ? unionBox(body, dotBox) : body;
  const lid = eyePath(12 + s.ex, s.ey, expr);
  const eyeY = lid ? ((b: Box) => b.y + b.h / 2)(pathBox(lid)) : s.ey;
  /** the 24-unit drawing inside the breath's layer, where it was */
  const art = at(FULL, k, body);
  return (
    <span
      ref={ref}
      aria-hidden
      data-state={state}
      data-mood={shownMood ?? undefined}
      data-waking={waking || undefined}
      data-still={still ? "" : undefined}
      onPointerDown={boop}
      className={cn("agent-av relative inline-block shrink-0", tiny && "agent-av-tiny", className)}
      style={{ ...fillOf(face, theme), width: size, height: size }}
    >
      <span ref={leanRef} className="agent-lean" style={at(move, k)}>
        <span className="agent-move">
          <span ref={breathRef} className="agent-breath" style={at(body, k, move)} onAnimationEnd={(e) => e.currentTarget.classList.remove("agent-boop")}>
            <svg width={size} height={size} viewBox="0 0 24 24" style={art}>
              <path d={s.d} className="agent-fill" />
            </svg>
            <span ref={gazeRef} className="agent-gaze" style={art}>
              <span className="agent-eyes" style={{ transformOrigin: `${12 * k}px ${eyeY * k}px` }}>
                <svg width={size} height={size} viewBox="0 0 24 24">
                  <Eyes face={face} expr={expr} />
                </svg>
              </span>
            </span>
            {cap && (
              <span className="agent-cap" style={art}>
                {cap}
              </span>
            )}
          </span>
          {/* the state dot, ringed in the surface's colour as its SVG stroke was */}
          {dot && (
            <span
              className={state === "wait" ? "agent-dot agent-dot-warn" : "agent-dot agent-dot-bad"}
              style={{ ...at({ x: dotBox.x - 0.75, y: dotBox.y - 0.75, w: dotBox.w + 1.5, h: dotBox.h + 1.5 }, k, move), borderWidth: 1.5 * k }}
            />
          )}
        </span>
      </span>
      {!tiny &&
        state === "think" &&
        // the thought dots: a row to its right, small to big
        [[1.6, 0.4, 0.75], [3.9, 0.2, 1], [6.7, 0, 1.3]].map(([dx, dy, r], n) => (
          <span key={n} className="agent-bub" style={{ ...at({ x: ax + dx - r, y: ay + dy - r, w: 2 * r, h: 2 * r }, k), animationDelay: `${n * 0.2}s` }} />
        ))}
      {!tiny &&
        state === "done" &&
        [[-9, -7], [9, -7], [-11, 1], [11, 1], [0, -11]].map(([dx, dy], n) => (
          <span key={n} className="agent-spark" style={{ ...at({ x: 12 - 1.1, y: s.ey - 5 - 1.1, w: 2.2, h: 2.2 }, k), "--dx": `${dx * k}px`, "--dy": `${dy * k}px` } as CSSProperties} />
        ))}
      {/* asleep: a small z z off its upper right (faces big enough to read it) */}
      {shownMood === "sleep" && !waking && size >= 28 && (
        <span aria-hidden className="agent-zz" style={{ left: (size * ax) / 24, top: (size * ay) / 24 - size * 0.18 }}>
          <i>z</i>
          <i>z</i>
        </span>
      )}
    </span>
  );
}
