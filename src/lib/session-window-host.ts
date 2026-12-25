import type { ConfirmYes } from "./confirm-words";
import type { AgentEventPayload, Profile, Session, Settings } from "../api";
import type { I18nKey } from "../i18n";
import { providerName } from "../providers";
import { addToDraft } from "./drafts";
import { restoreRefused } from "./send-restore";
import { owedHandoff } from "./handoff";
import {
  applyEvent,
  applySnapshot,
  IDLE_TURN,
  isBusyRefusal,
  lastUserIndex,
  sameProviderAfterLimit,
  startsTurn,
  type TurnSnapshot,
  type TurnView,
} from "./session-window";
import { errorDescription, errorText } from "./error-text";

// The host of ONE session in its own window (components/SessionWindow.tsx).
// A plain class, like the goal loop's engine, so every rule is held by tests
// with fake deps. It is deliberately small: it loads the session, keeps its
// turn in view from the agent events of that session, and does what the
// window's person asks (send, stop, switch, model, rename…) through the same
// backend commands the main window uses.
//
// What it must NEVER be: a second App. Nothing here sends, notifies or
// schedules on its own — no queue, no auto-continue, no workflow, no goal
// loop, no automation, no notification, no update check, no settings write.
// src/session-window.test.ts pins that: the import graph of this file and of
// the window's root holds none of those modules, and the only backend calls
// they make are the ones in `HostApi`.

/** The backend calls a session window makes — nothing else (a test lists every `api.` in these files). */
export interface HostApi {
  getSession: (id: string) => Promise<Session | null>;
  listProfiles: () => Promise<Profile[]>;
  getSettings: () => Promise<Settings>;
  turnSnapshot: (sessionId: string) => Promise<TurnSnapshot>;
  sendMessage: (sessionId: string, text: string, displayText?: string, attachments?: string[], permOverride?: "force" | "read-only") => Promise<void>;
  truncateSession: (sessionId: string, keep: number) => Promise<Session>;
  previewHandoff: (sessionId: string, profileId: string, resend?: boolean) => Promise<{ doc_path: string; prompt: string }>;
  switchProvider: (sessionId: string, profileId: string, docPath: string, keep?: number) => Promise<Session>;
  stopTurn: (sessionId: string) => Promise<void>;
  setSessionModel: (sessionId: string, model: string | null) => Promise<Session>;
  setSessionEffort: (sessionId: string, effort: string | null) => Promise<Session>;
  setSessionWorkdir: (sessionId: string, workdir: string) => Promise<Session>;
  renameSession: (sessionId: string, title: string) => Promise<Session>;
  setMessagePinned: (sessionId: string, idx: number, pinned: boolean) => Promise<Session>;
  setSessionOptions: (sessionId: string, webSearch: boolean, extraDirs: string[]) => Promise<Session>;
}

export interface HostDeps {
  api: HostApi;
  confirm: (message: string, title?: string, opts?: { yes?: ConfirmYes }) => Promise<boolean>;
  info: (message: string) => void;
  error: (message: string, description?: string) => void;
  t: (key: I18nKey, vars?: Record<string, string | number>) => string;
}

export interface HostState {
  /** loading: nothing read yet; gone: the session no longer exists */
  phase: "loading" | "ready" | "gone";
  session: Session | null;
  profiles: Profile[];
  profilesLoaded: boolean;
  settings: Settings | null;
  turn: TurnView;
  /** the title of the session this one was forked from; null = it is gone, undefined = not a fork */
  forkSourceTitle: string | null | undefined;
}

const INITIAL: HostState = {
  phase: "loading",
  session: null,
  profiles: [],
  profilesLoaded: false,
  settings: null,
  turn: IDLE_TURN,
  forkSourceTitle: undefined,
};

/** A burst of writes (a send saves, then the turn saves…) is read once. */
const SAVED_DEBOUNCE_MS = 120;

export class SessionWindowHost {
  private state: HostState = INITIAL;
  private listeners = new Set<() => void>();
  /** how many events of this session the window has seen: a `turn_snapshot` asked at one count and answered at another is stale */
  private seq = 0;
  /** synchronous mirror of `state.turn.running` — two sends in one tick must not both pass the check */
  private running = false;
  private attached = false;
  private savedTimer: ReturnType<typeof setTimeout> | null = null;
  private readSeq = 0;

  constructor(
    readonly sid: string,
    private deps: HostDeps,
  ) {}

  snapshot = (): HostState => this.state;
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };

  private set(patch: Partial<HostState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  private setTurn(turn: TurnView) {
    this.running = turn.running;
    if (turn !== this.state.turn) this.set({ turn });
  }

  /** The window is on screen: read everything. The caller has its listeners registered
   *  already, so an event between the reads and the first one isn't lost. */
  start = async (): Promise<void> => {
    this.attached = true;
    await Promise.all([this.reload(), this.loadProfiles(), this.loadSettings()]);
    await this.sync();
  };

  /** The window goes away (or React remounts it): timers stop, answers that are still on the way are ignored. */
  detach = () => {
    this.attached = false;
    if (this.savedTimer) clearTimeout(this.savedTimer);
    this.savedTimer = null;
  };

  // ---- reading --------------------------------------------------------

  /** One read of the session. undefined = nothing to apply: it couldn't be read, or a newer
   *  read was started meanwhile (the latest read wins — an older answer must never put an
   *  older transcript back). null = the session is gone. */
  private async read(): Promise<Session | null | undefined> {
    const mine = ++this.readSeq;
    let s: Session | null;
    try {
      s = await this.deps.api.getSession(this.sid);
    } catch {
      return undefined;
    }
    return mine === this.readSeq && this.attached ? s : undefined;
  }

  /** The session's state a read brought, as a patch (null = gone). */
  private fromRead(s: Session | null): Partial<HostState> {
    return s ? { phase: "ready", session: s } : { phase: "gone", session: null };
  }

  /** The session, from the backend. */
  reload = async (): Promise<void> => {
    const s = await this.read();
    if (s === undefined) return;
    this.set(this.fromRead(s));
    if (s) void this.loadForkSource(s);
  };

  private async loadForkSource(s: Session) {
    if (!s.forked_from) {
      if (this.state.forkSourceTitle !== undefined) this.set({ forkSourceTitle: undefined });
      return;
    }
    const src = await this.deps.api.getSession(s.forked_from).catch(() => undefined);
    // (undefined = couldn't ask: keep what is shown)
    if (src === undefined || !this.attached) return;
    const title = src ? src.title : null;
    if (title !== this.state.forkSourceTitle) this.set({ forkSourceTitle: title });
  }

  loadProfiles = async () => {
    const list = await this.deps.api.listProfiles().catch(() => null);
    if (list && this.attached) this.set({ profiles: list, profilesLoaded: true });
  };

  loadSettings = async () => {
    const s = await this.deps.api.getSettings().catch(() => null);
    if (s && this.attached) this.set({ settings: s });
  };

  /** What the backend says about the session's turn: a turn this window never heard start,
   *  the approval cards it waits on, or one that ended unheard. Asked at the start and
   *  every few seconds; an answer that raced an event is dropped and asked again. */
  sync = async (tries = 3): Promise<void> => {
    for (let i = 0; i < tries && this.attached; i++) {
      const askedAt = this.seq;
      let snap: TurnSnapshot;
      try {
        snap = await this.deps.api.turnSnapshot(this.sid);
      } catch {
        return;
      }
      if (!this.attached) return;
      const was = this.state.turn.running;
      const next = applySnapshot(this.state.turn, snap, askedAt, this.seq);
      if (!next) continue;
      this.setTurn(next);
      // a turn that ended unheard left its reply in the transcript
      if (was && !next.running) void this.reload();
      return;
    }
  };

  // ---- what the backend tells the window ------------------------------

  /** An agent event. Only this window's session counts (events go to every window);
   *  second opinions stream beside it and are the main window's. */
  handleEvent = ({ session_id, event }: AgentEventPayload) => {
    if (session_id !== this.sid) return;
    this.seq++;
    if (event.type === "done") {
      void this.finishTurn();
      return;
    }
    this.setTurn(applyEvent(this.state.turn, event));
    // a turn another window sent: its request was written just before the marker, so it is in the
    // transcript now (a write seen while the turn runs would wait for the `done`)
    if (startsTurn(event)) void this.reload();
  };

  /** The turn ended: the stored transcript takes over from the live rows in ONE step — the rows
   *  go and the reply comes in together. (Dropping the rows first and reading after left a frame
   *  where the page was shorter and then grew, and the chat's scroll-follow lost the bottom.) The
   *  turn stays marked running until the transcript is here; whatever the read says, it then ends. */
  private finishTurn = async () => {
    const at = this.seq;
    const s = await this.read();
    if (!this.attached) return;
    // events that came in meanwhile belong to what follows (a queued message the other window sent
    // right away): they already moved the turn view on, and it stays where they put it
    const newer = this.seq !== at;
    if (!newer) this.running = false;
    this.set({ ...(newer ? {} : { turn: IDLE_TURN }), ...(s === undefined ? {} : this.fromRead(s)) });
    if (s) void this.loadForkSource(s);
    // quotas may have moved
    void this.loadProfiles();
  };

  /** A session was written. A turn's own write arrives just before its `done`, with the
   *  live rows still showing the same reply: while a turn runs the window waits for `done`. */
  handleSaved = (id: string) => {
    if (id !== this.sid || this.running) return;
    if (this.savedTimer) clearTimeout(this.savedTimer);
    this.savedTimer = setTimeout(() => {
      this.savedTimer = null;
      if (this.attached && !this.running) void this.reload();
    }, SAVED_DEBOUNCE_MS);
  };

  handleSettingsChanged = () => {
    void this.loadSettings();
    void this.loadProfiles();
  };

  /** Back in front (focus, visible again): whatever changed meanwhile is read. */
  handleFocus = () => {
    void this.reload();
    void this.loadProfiles();
    void this.sync();
  };

  /** The slow safety net: a missed event is corrected within a few seconds. */
  handlePoll = () => {
    void this.sync();
  };

  // ---- what the window's person asks ----------------------------------

  /** Shows `s` when it is this window's session (the answer of a command that returns the updated one). */
  show = (s: Session | null | undefined) => {
    if (s && s.id === this.sid && this.attached) this.set({ phase: "ready", session: s });
  };

  /** Sends `text`, with the handoff note a switch still owes riding along silently (the same
   *  road as App's `sendTo`). One send per call: the running mark is set before anything is
   *  awaited, so a second Enter in the same tick finds the session busy. Resolves to whether
   *  the message went out. */
  send = async (text: string, attachments: string[] = [], truncateIdx?: number, permOverride?: "force" | "read-only"): Promise<boolean> => {
    if (this.running) return false;
    this.setTurn({ running: true, live: [] });
    const { api } = this.deps;
    let sent = false;
    try {
      let sess: Session | null = null;
      // edit / retry: the message and everything after it are dropped, then it goes again
      if (truncateIdx != null) {
        sess = await api.truncateSession(this.sid, truncateIdx);
        this.show(sess);
      }
      sess ??= await api.getSession(this.sid);
      const handoff = sess ? owedHandoff(sess)?.prompt : undefined;
      // permOverride: Cursor's permission card ("Allow and retry") or the notes
      // action's read-only turn, this one turn only
      if (handoff) await api.sendMessage(this.sid, `${handoff}\n\n${text}`, text, attachments, permOverride);
      else await api.sendMessage(this.sid, text, undefined, attachments, permOverride);
      sent = true;
      await this.reload();
    } catch (e) {
      // (a turn that did start still ends with its `done`)
      if (!sent) this.setTurn(isBusyRefusal(e) ? { running: true, live: this.state.turn.live } : IDLE_TURN);
      // edit / retry cut the request before send_message refused: back into the message box
      const restored = restoreRefused(this.sid, { sent, truncateIdx, text, attachments });
      this.fail(e, restored ? this.deps.t("chat.send.restored") : undefined);
    }
    return sent;
  };

  stop = async () => {
    await this.deps.api.stopTurn(this.sid).catch((e) => this.fail(e));
  };

  /** Switch account now (only while idle: the note is built from a finished turn). The note waits in
   *  the divider the switch leaves, and the next send carries it (`owedHandoff`). */
  /** true once the session is on that account (the picker then sets a model) */
  switchTo = async (profileId: string): Promise<boolean> => {
    const { api, t } = this.deps;
    const a = this.state.session;
    if (!a) return false;
    if (this.running) {
      this.deps.info(t("app.switch.busy"));
      return false;
    }
    if (a.profile_id === profileId) return true;
    const provider = sameProviderAfterLimit(a, this.state.profiles, profileId);
    if (provider && !(await this.deps.confirm(t("app.switch.sameProviderLimit", { name: providerName(provider) }), t("app.switch.sameProviderTitle"), { yes: "switch" }))) return false;
    try {
      const prev = await api.previewHandoff(this.sid, profileId);
      // a message sent while the note was being written makes it stale
      if (this.running) throw new Error(t("app.switch.busy"));
      this.show(await api.switchProvider(this.sid, profileId, prev.doc_path));
      return true;
    } catch (e) {
      if (this.running) this.deps.info(t("app.switch.busy"));
      else this.deps.error(t("app.err.handoff", { error: String(e) }));
      return false;
    }
  };

  /** The usage-limit card's "switch and continue": hand over to the account and send the last request
   *  again, in one step (the dead turn goes, the note is written while it is still there). */
  switchAndResend = async (profileId: string) => {
    const { api, t } = this.deps;
    const a = this.state.session;
    if (!a || this.running) return;
    const idx = lastUserIndex(a.messages);
    if (idx < 0) return this.switchTo(profileId);
    const last = a.messages[idx];
    const label = this.state.profiles.find((p) => p.id === profileId)?.label ?? profileId;
    let switched = false;
    let sent = false;
    // busy from the first click on — a double click must not switch twice
    this.setTurn({ running: true, live: [] });
    try {
      const prev = await api.previewHandoff(this.sid, profileId, true);
      this.show(await api.switchProvider(this.sid, profileId, prev.doc_path, idx));
      switched = true;
      await api.sendMessage(this.sid, `${prev.prompt}\n\n${last.text}`, last.text, last.attachments);
      sent = true;
      await this.reload();
    } catch (e) {
      if (sent) {
        this.fail(e);
        return;
      }
      this.setTurn(isBusyRefusal(e) ? this.state.turn : IDLE_TURN);
      if (switched) {
        // the dead turn is gone and the request with it: back into the message box
        addToDraft(this.sid, last.text, last.attachments ?? []); // with its files, like App does
      }
      void this.reload();
      this.deps.error(t("app.err.resend", { error: String(e) }), switched ? t("sw.resendRestored", { label }) : undefined);
    }
  };

  setModel = async (model: string | null, efforts?: string[]) => {
    try {
      let s = await this.deps.api.setSessionModel(this.sid, model);
      // an effort the new model doesn't accept would still reach the CLI
      if (efforts && s.effort && !efforts.includes(s.effort)) s = await this.deps.api.setSessionEffort(this.sid, null);
      this.show(s);
    } catch (e) {
      this.fail(e);
    }
  };

  setEffort = async (effort: string | null) => this.change(() => this.deps.api.setSessionEffort(this.sid, effort));
  setWorkdir = async (workdir: string) => this.change(() => this.deps.api.setSessionWorkdir(this.sid, workdir));
  rename = async (title: string) => this.change(() => this.deps.api.renameSession(this.sid, title));
  pinMessage = async (idx: number, pinned: boolean) => this.change(() => this.deps.api.setMessagePinned(this.sid, idx, pinned));
  setOptions = async (webSearch: boolean, extraDirs: string[]) => this.change(() => this.deps.api.setSessionOptions(this.sid, webSearch, extraDirs));

  /** a refusal in words, the original under a sentence that replaced it */
  private fail(e: unknown, own?: string) {
    const more = errorDescription(e, own);
    if (more) this.deps.error(errorText(e), more);
    else this.deps.error(errorText(e));
  }

  private async change(call: () => Promise<Session>) {
    try {
      this.show(await call());
    } catch (e) {
      this.fail(e);
    }
  }
}
