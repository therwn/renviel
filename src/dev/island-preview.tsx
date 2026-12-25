// `?island` in the plain-browser dev page: the notch island (components/NotchIsland.tsx)
// on a fake menu bar, with its own tiny mock backend. Hovering the pill expands it here
// (the real window gets that from island.rs, which watches the cursor). Options:
// `?island=plain` (a screen without a notch), `&feed=running|many|setup|start|idle`,
// `&lang=tr`.
// DEV only: main.tsx imports it behind `import.meta.env.DEV`.
import { LucideProvider } from "lucide-react";
import { ICON_STROKE } from "../lib/icon-stroke";
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { LangContext } from "../i18n";
import { Island } from "../components/NotchIsland";
import type { IdleKind, IslandFeed, IslandGeometry, IslandIdle, IslandItem } from "../lib/island";

const NOTCH: IslandGeometry = { pill_w: 277, pill_h: 32, notch_w: 185, setup_pill_w: 191, win_w: 400, win_h: 420 };
const PLAIN: IslandGeometry = { pill_w: 168, pill_h: 26, notch_w: 0, setup_pill_w: 168, win_w: 400, win_h: 420 };

const ITEMS: IslandItem[] = [
  { session_id: "s1", title: "Fix the login redirect", label: "Work", provider: "claude", state: "needs-you", reason: "approval" },
  { session_id: "s2", title: "Migrate the billing tables", label: "Personal", provider: "codex", state: "error", reason: "error" },
  { session_id: "s3", title: "Write tests for the parser", label: "Work", provider: "codex", state: "running", reason: "running" },
  { session_id: "s4", title: "Refactor the settings modal into smaller parts", label: "Team", provider: "opencode", state: "running", reason: "running" },
];
const MANY: IslandItem[] = [
  ...ITEMS,
  ...Array.from({ length: 6 }, (_, n): IslandItem => ({
    session_id: `m${n}`,
    title: `Background task ${n + 1}`,
    label: "Work",
    provider: n % 2 ? "cursor" : "claude",
    state: "running",
    reason: "running",
  })),
];

const HOUR = 3_600_000;
function idleOf(kind: IdleKind): IslandIdle {
  const now = Date.now();
  return {
    kind,
    accounts:
      kind === "setup"
        ? []
        : [
            { provider: "codex", label: "Work", used: 38, window_minutes: 300, resets_at: String(Math.floor((now + 2 * HOUR) / 1000)) },
            { provider: "claude", label: "Personal", used: 91, window_minutes: 10080, resets_at: String(Math.floor((now + 50 * HOUR) / 1000)) },
            { provider: "cursor", label: "Team", used: null, window_minutes: null, resets_at: null },
          ],
    recent:
      kind === "idle"
        ? [
            { session_id: "r1", title: "Fix the login redirect", provider: "claude", label: "Work", at: now - 4 * 60_000 },
            { session_id: "r2", title: "Write tests for the parser", provider: "codex", label: "Work", at: now - 1.3 * HOUR },
            { session_id: "r3", title: "Refactor the settings modal into smaller parts", provider: "codex", label: "Team", at: now - 26 * HOUR },
          ]
        : [],
  };
}

function feedFor(name: string | null): IslandFeed {
  if (name === "setup" || name === "start" || name === "idle") return { items: [], idle: idleOf(name) };
  if (name === "running") return { items: ITEMS.filter((i) => i.state === "running"), idle: idleOf("idle") };
  if (name === "many") return { items: MANY, idle: idleOf("idle") };
  return { items: ITEMS, idle: idleOf("idle") };
}

const STEPS = ["$ npm test -- parser", "Edit · src/settings/Modal.tsx", "Read · src/lib/parse.ts"];

function Preview() {
  const q = new URLSearchParams(location.search);
  const [plain, setPlain] = useState(q.get("island") === "plain");
  const [feedName, setFeedName] = useState(q.get("feed"));
  const [lang, setLang] = useState(q.get("lang") ?? "en");
  const [expanded, setExpanded] = useState(false);
  const g = plain ? PLAIN : NOTCH;
  const feed = feedFor(feedName);
  const btn = "rounded-md border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/80 hover:bg-white/10";
  return (
    <LangContext.Provider value={lang}>
      <div className="dark fixed inset-0 bg-gradient-to-br from-slate-700 via-slate-800 to-indigo-900">
        {/* the menu bar: app menus on the left, status items on the right */}
        <div
          className="absolute inset-x-0 top-0 flex items-center justify-between bg-black/30 px-4 text-[13px] text-white/90 backdrop-blur"
          style={{ height: plain ? 25 : 32 }}
        >
          <div className="flex gap-4">
            <span className="font-semibold">Finder</span>
            <span>File</span>
            <span>Edit</span>
            <span>View</span>
          </div>
          <div className="flex gap-4">
            <span>Wi-Fi</span>
            <span>Sat 18 Oct 14:05</span>
          </div>
        </div>
        {!plain && (
          <div
            className="pointer-events-none absolute left-1/2 top-0 z-10 -translate-x-1/2 bg-black"
            style={{ width: g.notch_w, height: g.pill_h, borderRadius: "0 0 10px 10px" }}
            aria-hidden
          />
        )}
        {/* the island's window: hangs from the screen's top (under the menu bar without a notch) */}
        {(feed.items.length > 0 || !plain) && (
          <div
            className="absolute left-1/2 -translate-x-1/2"
            style={{ top: plain ? 25 + 6 : 0, width: g.win_w, height: g.win_h, pointerEvents: "none" }}
          >
            <div style={{ pointerEvents: "auto" }}>
              <Island feed={feed} geometry={g} expanded={expanded} onHover={setExpanded} />
            </div>
          </div>
        )}
        <div className="absolute bottom-4 left-4 flex flex-wrap gap-2">
          <button className={btn} onClick={() => setPlain((p) => !p)}>
            {plain ? "notch screen" : "screen without a notch"}
          </button>
          {["mixed", "running", "many", "setup", "start", "idle"].map((f) => (
            <button key={f} className={btn} onClick={() => setFeedName(f)}>
              feed: {f}
            </button>
          ))}
          <button className={btn} onClick={() => setLang((l) => (l === "tr" ? "en" : "tr"))}>
            lang: {lang}
          </button>
          <button className={btn} onClick={() => setExpanded((e) => !e)}>
            {expanded ? "collapse" : "expand"}
          </button>
        </div>
      </div>
    </LangContext.Provider>
  );
}

export function renderIslandPreview() {
  mockWindows("island");
  // the island's window wears the dark tokens (NotchIsland adds them to its own <html>)
  document.documentElement.classList.add("dark");
  const started = Date.now() / 1000;
  mockIPC((cmd, raw) => {
    const a = (raw ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "running_turns":
        return MANY.filter((i) => i.state === "running" || i.state === "needs-you").map((i, n) => ({
          session_id: i.session_id,
          title: i.title,
          workdir: "renviel",
          provider: i.provider,
          label: i.label,
          started: started - 47 - n * 95,
          step: n === 1 ? null : STEPS[n % STEPS.length],
          tokens_in: 0,
          tokens_out: 0,
          tokens_estimated: false,
          check: null,
        }));
      case "show_main_window": {
        const w = window as unknown as { __islandOpened?: unknown[] };
        (w.__islandOpened ??= []).push(a.sessionId ?? null);
        console.info("[island] open", a.sessionId);
        return null;
      }
      default:
        return null;
    }
  });
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <LucideProvider strokeWidth={ICON_STROKE}>
        <Preview />
      </LucideProvider>
    </React.StrictMode>
  );
}
