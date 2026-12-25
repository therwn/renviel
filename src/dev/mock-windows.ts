// Dev only: session windows in the plain-browser mock.
//
// There is no second native window in a plain browser, so a session window is a
// second PAGE. `?satellite=<session id>` renders SessionWindow (main.tsx) against
// the full mock of its own page; add `&proxy` and the page has no backend of its
// own: every command goes to the main page (the first one, without those
// parameters) over a BroadcastChannel and every event the main page emits comes
// back, so the two pages share one session store, one set of running turns and one
// event stream — what the real app's two windows do. Playwright can open both in
// one browser context and look at them side by side.
import { emit as emitLocal } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const CHANNEL = "renviel-mock-windows";

type Msg =
  | { t: "event"; event: string; payload: unknown }
  | { t: "invoke"; id: number; cmd: string; args: unknown }
  | { t: "result"; id: number; ok: boolean; value: unknown }
  | { t: "open"; sessionId: string }
  | { t: "closed"; sessionId: string };

type Handler = (cmd: string, raw: unknown) => unknown;

const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;

/** `?satellite=<id>` (and `&proxy`): this page is a session window. */
export function satelliteParam(): { id: string; proxy: boolean } | null {
  const q = new URLSearchParams(location.search);
  const id = q.get("satellite");
  return id ? { id, proxy: q.has("proxy") } : null;
}

/** The main page's events also go to the proxy pages. */
export function broadcast(event: string, payload: unknown) {
  try {
    channel?.postMessage({ t: "event", event, payload } satisfies Msg);
  } catch {
    /* a payload that can't be cloned isn't one a window needs */
  }
}

/** Commands that write a session (the backend's `save_session` callers). */
const WRITES = new Set([
  "send_message",
  "truncate_session",
  "rename_session",
  "set_session_model",
  "set_session_effort",
  "set_session_workdir",
  "set_session_options",
  "set_session_pinned",
  "set_message_pinned",
  "set_session_compare",
  "set_session_resume_at",
  "switch_provider",
  "set_session_worktree",
]);

/** The main page's side: which sessions have a window, the proxy pages' commands, `session-saved`. */
export function createWindowsMock(emit: (event: string, payload?: unknown) => unknown) {
  const open = new Set<string>();
  const list = () => [...open].sort();
  const announce = () => void emit("session-windows", list());
  let handler: Handler | null = null;

  channel?.addEventListener("message", async (e: MessageEvent<Msg>) => {
    const m = e.data;
    if (m.t === "invoke" && handler) {
      try {
        const value = await handler(m.cmd, m.args);
        channel.postMessage({ t: "result", id: m.id, ok: true, value: value ?? null } satisfies Msg);
      } catch (err) {
        channel.postMessage({ t: "result", id: m.id, ok: false, value: String(err) } satisfies Msg);
      }
    } else if (m.t === "open") {
      open.add(m.sessionId);
      announce();
    } else if (m.t === "closed") {
      open.delete(m.sessionId);
      announce();
    }
  });

  return {
    /** wraps the mock's handler: it is what proxy pages are answered with, and a command that
     *  writes a session announces it (like `Store::save_session`, only while a window exists) */
    capture(h: Handler): Handler {
      const wrapped: Handler = (cmd, raw) => {
        const out = h(cmd, raw);
        const a = (raw ?? {}) as Record<string, unknown>;
        const sid = (a.sessionId ?? a.id) as string | undefined;
        if (open.size && sid && WRITES.has(cmd)) void Promise.resolve(out).then(() => emit("session-saved", sid));
        return out;
      };
      handler = wrapped;
      return wrapped;
    },
    /** the session-window commands of the main page */
    ipc(cmd: string, a: Record<string, unknown>): unknown {
      switch (cmd) {
        case "open_session_window":
          // (a real window would open here; a test opens the second page itself)
          ((window as unknown as { __mockOpened?: string[] }).__mockOpened ??= []).push(String(a.sessionId));
          open.add(String(a.sessionId));
          announce();
          return null;
        case "session_windows":
          return list();
        default:
          return null;
      }
    },
    /** a deleted session takes its window with it */
    close(id: string) {
      if (open.delete(id)) announce();
    },
  };
}

/** A session window page with no backend of its own: everything goes to the main page. */
export function installProxyMock(sessionId: string) {
  mockWindows(`session-${sessionId}`);
  let seq = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  channel?.addEventListener("message", (e: MessageEvent<Msg>) => {
    const m = e.data;
    if (m.t === "event") void emitLocal(m.event, m.payload);
    else if (m.t === "result") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(m.value);
    }
  });
  mockIPC(
    (cmd, args) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        channel?.postMessage({ t: "invoke", id, cmd, args } satisfies Msg);
      }),
    { shouldMockEvents: true },
  );
  channel?.postMessage({ t: "open", sessionId } satisfies Msg);
  window.addEventListener("pagehide", () => channel?.postMessage({ t: "closed", sessionId } satisfies Msg));
}
