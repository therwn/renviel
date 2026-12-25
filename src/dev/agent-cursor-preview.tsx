// `?agentcursor` in the plain-browser dev page: the agent cursor (lib/agent-cursor.ts)
// looping a demo (click, rest, type, swipe, tap, rest, hide) over a dark and a
// light Renviel surface (components/AgentCursor.tsx) and injected as script into
// a page whose CSP allows no styles at all (the in-app browser's case).
// `&reduce` starts with reduced motion on. DEV only: main.tsx imports it.
import { useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import { AgentCursor } from "../components/AgentCursor";
import { AGENT_CURSOR_KEY, AGENT_CURSOR_SCRIPT, type AgentCursorApi, type AgentCursorEvent } from "../lib/agent-cursor";

type Step =
  | { type: "click" | "move"; at: string; label: string; ms: number }
  | { type: "type"; at: string; label: string; ms: number }
  | { type: "swipe"; at: string; label: string; ms: number }
  | { type: "rest"; label?: string; ms: number }
  | { type: "hide"; ms: number };

const STEPS: Step[] = [
  { type: "click", at: "save", label: "Clicking · Save", ms: 1200 },
  { type: "rest", label: "Thinking", ms: 1300 },
  { type: "type", at: "email", label: "Typing · Email", ms: 1700 },
  { type: "rest", ms: 900 },
  { type: "swipe", at: "feed", label: "Swipe · Feed", ms: 1400 },
  { type: "click", at: "settings", label: "Tapping · Settings", ms: 1200 },
  { type: "move", at: "title", label: "Fix the login redirect · Read · Title", ms: 1200 },
  { type: "rest", label: "Thinking", ms: 1600 },
  { type: "hide", ms: 1200 },
];

/** One step as an event, coordinates relative to `origin` (a pane) or the viewport (a page). */
function eventFor(root: ParentNode, origin: DOMRect | null, s: Step): AgentCursorEvent | null {
  if (s.type === "rest") return { type: "rest", label: s.label };
  if (s.type === "hide") return { type: "hide", fade: true };
  const el = root.querySelector(`[data-demo="${s.at}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const ox = origin?.left ?? 0;
  const oy = origin?.top ?? 0;
  const box = { x: r.left - ox, y: r.top - oy, w: r.width, h: r.height };
  if (s.type === "type") return { type: "type", rect: box, label: s.label };
  if (s.type === "swipe")
    return { type: "swipe", x: box.x + box.w / 2, y: box.y + box.h * 0.8, to: { x: box.x + box.w / 2, y: box.y + box.h * 0.2 }, label: s.label };
  return { type: s.type, x: box.x + box.w * 0.55, y: box.y + box.h * 0.6, label: s.label };
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
<title>A page</title></head>
<body bgcolor="#f4ead5" text="#3b2b12" link="#8a3b12">
<h2 data-demo="title">Checkout</h2>
<p>A page with its own colours and a CSP that allows no styles. The cursor sets
its look through the CSSOM inside a closed shadow root.</p>
<form><p>Email <input data-demo="email" size="30" value=""></p>
<p><button type="button" data-demo="save">Save</button> <a href="#" data-demo="settings">Settings</a></p></form>
<table data-demo="feed" bgcolor="#14213d" width="100%" cellpadding="14"><tr><td><font color="#fca311">Feed</font><br>
<font color="#e5e5e5">Dark content under the cursor: the outline keeps the dots readable.<br>Item two<br>Item three<br>Item four</font></td></tr></table>
</body></html>`;

function Surface({ dark, ev, reduce }: { dark: boolean; ev: AgentCursorEvent | null; reduce: boolean }) {
  // the theme tokens resolve at the root, so each pane paints its own (styles.css values)
  const c = dark
    ? { bg: "rgb(16 16 17)", fg: "rgb(226 228 236)", muted: "rgb(146 147 151)", line: "rgb(40 40 42)", card: "rgb(22 22 22)" }
    : { bg: "rgb(255 255 255)", fg: "rgb(17 17 18)", muted: "rgb(106 107 111)", line: "rgb(232 232 234)", card: "rgb(250 250 251)" };
  return (
    <div className="rounded-xl border" style={{ borderColor: c.line }}>
      <div className="relative h-[420px] overflow-hidden rounded-xl" style={{ background: c.bg, color: c.fg }} data-pane={dark ? "dark" : "light"}>
        <div className="flex gap-5 p-5">
          <div className="flex-1 space-y-3">
            <div data-demo="title" className="text-[15px] font-semibold">
              {dark ? "Dark theme" : "Light theme"}
            </div>
            <p className="text-[12.5px]" style={{ color: c.muted }}>
              Renviel's own DOM (the Device panel, the desktop overlay): the React wrapper.
            </p>
            <label className="block text-[12px]" style={{ color: c.muted }}>
              Email
              <input data-demo="email" className="mt-1 block h-8 w-full rounded-md border px-2 text-[13px]" style={{ background: c.card, color: c.fg, borderColor: c.line }} defaultValue="" />
            </label>
            <div className="flex gap-2">
              <button data-demo="save" className="h-8 rounded-md px-3 text-[12.5px] font-medium" style={{ background: c.fg, color: c.bg }}>
                Save
              </button>
              <button className="h-8 rounded-md border px-3 text-[12.5px]" style={{ borderColor: c.line }}>
                Cancel
              </button>
            </div>
          </div>
          <div data-demo="feed" className="relative h-[370px] w-[180px] shrink-0 overflow-hidden rounded-2xl border-4 border-neutral-700 bg-gradient-to-b from-sky-300 via-amber-200 to-rose-400 p-3 text-[12px] text-neutral-900">
            <div className="mt-4 space-y-2">
              {["Wi-Fi", "Bluetooth", "Battery", "Settings", "Display", "Sound"].map((n) => (
                <div key={n} data-demo={n === "Settings" ? "settings" : undefined} className="rounded-lg bg-white/70 px-2 py-1.5">
                  {n}
                </div>
              ))}
            </div>
          </div>
        </div>
        <AgentCursor event={ev} theme={dark ? "dark" : "light"} reduce={reduce} />
      </div>
    </div>
  );
}

/** One cursor standing still, drawn 3× (a transform scales the vector crisply). */
function CloseUp({ bg, theme, ev }: { bg: string; theme: "light" | "dark"; ev: AgentCursorEvent }) {
  const [now, setNow] = useState<AgentCursorEvent>(ev);
  useEffect(() => {
    // again before the 10 s idle hides it
    const t = setInterval(() => setNow({ ...ev }), 4000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="h-[180px] w-[450px] overflow-hidden rounded-xl border border-border">
      <div className="relative h-[60px] w-[150px] origin-top-left scale-[3]" style={{ background: bg }}>
        <AgentCursor event={now} theme={theme} reduce />
      </div>
    </div>
  );
}

const BUSY = "linear-gradient(90deg, rgb(20 33 61) 0 35%, rgb(252 163 17) 35% 55%, rgb(229 229 229) 55%)";

function Preview() {
  const q = new URLSearchParams(location.search);
  const [reduce, setReduce] = useState(q.has("reduce"));
  const [paused, setPaused] = useState(false);
  const [pageTheme, setPageTheme] = useState<"light" | "dark">("dark");
  const [evs, setEvs] = useState<{ dark: AgentCursorEvent | null; light: AgentCursorEvent | null }>({ dark: null, light: null });
  const [step, setStep] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const look = useRef({ reduce, pageTheme });
  look.current = { reduce, pageTheme };

  const pageApi = (): AgentCursorApi | null => {
    const w = frame.current?.contentWindow as (Window & Record<symbol, AgentCursorApi>) | null | undefined;
    const d = frame.current?.contentDocument;
    // not before the page has loaded: the first about:blank shares its window with it
    if (!w || !d?.head || !loaded.current) return null;
    if (!w[Symbol.for(AGENT_CURSOR_KEY)]) {
      // what the in-app browser will do: the installer as page script
      const s = d.createElement("script");
      s.textContent = `${AGENT_CURSOR_SCRIPT};`;
      d.head.appendChild(s);
    }
    return w[Symbol.for(AGENT_CURSOR_KEY)] ?? null;
  };

  useEffect(() => {
    const s = STEPS[step % STEPS.length];
    const pane = (k: "dark" | "light") => {
      const el = document.querySelector(`[data-pane="${k}"]`);
      return el ? eventFor(el, el.getBoundingClientRect(), s) : null;
    };
    setEvs({ dark: pane("dark"), light: pane("light") });
    const d = frame.current?.contentDocument;
    const ev = d ? eventFor(d, null, s) : null;
    if (ev) pageApi()?.send({ ...ev, theme: look.current.pageTheme, reduce: look.current.reduce });
    if (paused) return;
    const t = setTimeout(() => setStep((n) => n + 1), s.ms);
    return () => clearTimeout(t);
  }, [step, paused]);

  useEffect(() => {
    pageApi()?.set({ theme: pageTheme, reduce });
  }, [pageTheme, reduce]);

  return (
    <div className="min-h-screen bg-background p-6 text-foreground">
      <div className="mb-4 flex flex-wrap items-center gap-4 text-[13px]">
        <div className="text-[16px] font-semibold">Agent cursor</div>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={reduce} onChange={(e) => setReduce(e.target.checked)} /> Reduced motion
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} /> Paused
        </label>
        <label className="flex items-center gap-1.5">
          Page cursor theme
          <select value={pageTheme} onChange={(e) => setPageTheme(e.target.value as "light" | "dark")} className="rounded border border-border bg-card px-1">
            <option value="dark">dark</option>
            <option value="light">light</option>
          </select>
        </label>
        <button className="rounded-md border border-border px-2 py-0.5" onClick={() => setStep((n) => n + 1)}>
          Next step
        </button>
        <span className="text-muted-foreground">
          step {(step % STEPS.length) + 1}/{STEPS.length}: {STEPS[step % STEPS.length].type}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Surface dark ev={evs.dark} reduce={reduce} />
        <Surface dark={false} ev={evs.light} reduce={reduce} />
        <iframe ref={frame} title="A page" srcDoc={PAGE} onLoad={() => (loaded.current = true)} className="h-[422px] w-full rounded-xl border border-border bg-white" />
      </div>
      <div className="mt-6 mb-2 text-[13px] font-semibold">Close up, 3×</div>
      <div className="flex flex-wrap gap-4" data-closeups>
        <CloseUp bg="rgb(16 16 17)" theme="dark" ev={{ type: "move", x: 10, y: 8, label: "Clicking · Save" }} />
        <CloseUp bg="rgb(255 255 255)" theme="light" ev={{ type: "move", x: 10, y: 8, label: "Clicking · Save" }} />
        <CloseUp bg={BUSY} theme="dark" ev={{ type: "move", x: 26, y: 12 }} />
        <CloseUp bg={BUSY} theme="light" ev={{ type: "move", x: 26, y: 12 }} />
      </div>
    </div>
  );
}

export function renderAgentCursorPreview() {
  // the page itself light (the dark pane carries .dark), whatever the saved theme
  document.documentElement.classList.remove("dark");
  document.documentElement.style.colorScheme = "light";
  ReactDOM.createRoot(document.getElementById("root")!).render(<Preview />);
}
