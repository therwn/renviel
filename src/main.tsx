import React, { lazy, Suspense } from "react";
import { installLinkGuard } from "./lib/link-guard";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import AppErrorBoundary from "./components/AppErrorBoundary";
import { LucideProvider } from "lucide-react";
import { ICON_STROKE } from "./lib/icon-stroke";
import { ConfirmHost } from "./components/ConfirmHost";
import { TitleTips } from "./components/TitleTips";
import { setDraftScope } from "./lib/drafts";
import { SESSION_WINDOW_DRAFT_SCOPE, sessionIdFromLabel, visualFromLabel } from "./lib/session-window";
import "./styles.css";
import { installAppearance } from "./lib/appearance";
import { installFocusMode } from "./lib/focus-mode";
import { installPageMenu } from "./lib/page-menu";
import { waitBeforeShow } from "./lib/first-show";

// Windows draws the UI in the bundled Inter (styles.css, font-display: block):
// fetched only when App's first frame needs text, that frame drew its labels
// invisible and popped them in. Start it now, beside the App chunk, and let the
// hidden main window wait for it (lib/first-show.ts). macOS puts SF first.
if (document.documentElement.dataset.os !== "mac" && document.fonts) waitBeforeShow(document.fonts.load('400 13px "Inter"'));

// each window loads only its own root: the island, the tray and the computer-use
// pill parsed the whole app (2.2 MB of JS) to draw a pill
const App = lazy(() => import("./App"));
const TrayUsage = lazy(() => import("./components/TrayUsage"));
const NotchIsland = lazy(() => import("./components/NotchIsland"));
const SessionWindow = lazy(() => import("./components/SessionWindow"));
const VisualWindow = lazy(() => import("./components/VisualWindow"));
const ComputerUseIndicator = lazy(() => import("./components/ComputerUseIndicator").then((m) => ({ default: m.ComputerUseIndicator })));
const ComputerUseCursor = lazy(() => import("./components/ComputerUseCursor"));

async function boot() {
  // Settings → Appearance in every window: index.html painted the cached
  // choice already, this keeps it following the theme and other windows
  installAppearance();
  // focus rings only while walking the app with Tab (lib/focus-mode.ts)
  installFocusMode();
  // no browser menu (Refresh, Print) on the page itself (lib/page-menu.ts)
  installPageMenu();
  // `vite dev` in a plain browser (dev/ipc-stub.js): a fake backend with
  // demo data, so the UI can be clicked through (never in a release build)
  if (import.meta.env.DEV && (window as unknown as { __RENVIEL_STUB__?: boolean }).__RENVIEL_STUB__) {
    // `?demo`: every rich scene at once (history, eight providers, limits,
    // sidebar attention states, automations) — the mock modules read these
    // flags when they load, so they go into the address first
    const q = new URLSearchParams(location.search);
    // `?island`: the notch island on a fake menu bar, with its own mock (dev/island-preview.tsx)
    if (q.has("island")) {
      const { renderIslandPreview } = await import("./dev/island-preview");
      return renderIslandPreview();
    }
    // `?agentcursor`: the agent cursor looping a demo in both themes and in a page (dev/agent-cursor-preview.tsx)
    if (q.has("agentcursor")) {
      const { renderAgentCursorPreview } = await import("./dev/agent-cursor-preview");
      return renderAgentCursorPreview();
    }
    // `?cupreview`: computer use's pill and its desktop cursor over a fake app (dev/computer-use-preview.tsx)
    if (q.has("cupreview")) {
      const { renderComputerUsePreview } = await import("./dev/computer-use-preview");
      return renderComputerUsePreview();
    }
    if (q.has("demo")) {
      for (const f of ["usage", "quota", "attention", "automations"]) if (!q.has(f)) q.set(f, "");
      history.replaceState(null, "", `${location.pathname}?${q.toString().replace(/=(&|$)/g, "$1")}`);
    }
    const { installDevMocks } = await import("./dev/mock-ipc");
    installDevMocks();
  }
  // the menu-bar popover is a second window on the same frontend
  const isTray = (() => {
    try {
      return getCurrentWindow().label === "tray";
    } catch {
      return false;
    }
  })();
  // …and the notch island (macOS, island.rs)
  const isIsland = (() => {
    try {
      return getCurrentWindow().label === "island";
    } catch {
      return false;
    }
  })();
  // …and computer use's "agent is using the computer" pill (computer_use.rs)
  const isIndicator = (() => {
    try {
      return getCurrentWindow().label === "cu-indicator";
    } catch {
      return false;
    }
  })();
  // …and its agent cursor over the desktop (computer_cursor.rs)
  const isCursor = (() => {
    try {
      return getCurrentWindow().label === "cu-cursor";
    } catch {
      return false;
    }
  })();
  // so is a session's own window (label `session-<id>`, main.rs open_session_window):
  // it renders SessionWindow, never App — the main window is the one host of everything
  // that sends or notifies by itself
  const sessionId = (() => {
    try {
      return sessionIdFromLabel(getCurrentWindow().label);
    } catch {
      return null;
    }
  })();
  // …and keeps drafts of its own (a session can be open in both windows)
  if (sessionId) setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
  // a visual in a window of its own (open_visual_window): the card alone
  const visual = (() => {
    // the browser mock draws one window as `?visualwin=<session>:<id>` (dev only)
    const dev = import.meta.env.DEV && new URLSearchParams(location.search).get("visualwin");
    if (dev) return visualFromLabel(`visual-${dev}`);
    try {
      return visualFromLabel(getCurrentWindow().label);
    } catch {
      return null;
    }
  })();

  // no link may take an app window to the app's own protocols (lib/link-guard.ts)
  installLinkGuard();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {/* every window's icons at one stroke (lib/icon-stroke.ts) */}
      <LucideProvider strokeWidth={ICON_STROKE}>
        <AppErrorBoundary>
          <Suspense fallback={null}>
            {isIndicator ? <ComputerUseIndicator /> : isCursor ? <ComputerUseCursor /> : isIsland ? <NotchIsland /> : isTray ? <TrayUsage /> : sessionId ? <SessionWindow sessionId={sessionId} /> : visual ? <VisualWindow session={visual.session} id={visual.id} /> : <App />}
          </Suspense>
          {/* the app's own yes / no dialog (confirmDialog) in the windows that ask */}
          {!isIsland && !isTray && !isIndicator && !isCursor && <ConfirmHost />}
          {/* every `title` tooltip in the app's look instead of the browser's */}
          {!isIsland && !isIndicator && !isCursor && <TitleTips />}
        </AppErrorBoundary>
      </LucideProvider>
    </React.StrictMode>
  );
}
void boot();
