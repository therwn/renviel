import type { BackgroundTask, StreamEvent, SubagentItem } from "../api";

/** Events that only carry numbers and are never drawn: the token counter
 *  (the runner's live estimate arrives every 250ms WHILE an answer streams)
 *  and the context meter. They sit between a stream's deltas, so they must
 *  not end its text or thinking block — and each keeps one place in the
 *  list (the newest numbers replace it) instead of piling up. `status` (the
 *  CLI's phase, "compacting") is never drawn either: it only names the
 *  working line. */
const NUMBERS_ONLY = new Set<StreamEvent["type"]>(["turn_usage", "context", "status", "session_started"]);

/** Events that leave a "retrying…" line standing; anything else means the
 *  request went through (or ended). */
const KEEPS_RETRY = new Set<StreamEvent["type"]>([
  "retry",
  "status",
  "turn_usage",
  "context",
  "session_started",
  "background_wait",
]);

/** The last entry that is drawn — trailing numbers-only ones don't count. */
function lastDrawn(list: StreamEvent[]): number {
  let i = list.length - 1;
  while (i >= 0 && NUMBERS_ONLY.has(list[i].type)) i--;
  return i;
}

/** Token deltas grow the text / thinking entry they continue; anything
 *  else in between (a step, a plan…) starts a new one. */
export function appendLive(list: StreamEvent[], ev: StreamEvent): StreamEvent[] {
  const at = lastDrawn(list);
  const prev = at >= 0 ? list[at] : undefined;
  if (ev.type === "text_delta") {
    return prev?.type === "text" && prev.delta
      ? list.map((x, i) => (i === at ? { ...prev, text: prev.text + ev.text } : x))
      : [...list, { type: "text", text: ev.text, delta: true }];
  }
  if (ev.type === "reasoning_delta") {
    return prev?.type === "reasoning" && prev.delta
      ? list.map((x, i) => (i === at ? { ...prev, text: prev.text + ev.text } : x))
      : [...list, { type: "reasoning", text: ev.text, delta: true }];
  }
  return [...list, ev];
}

/** One turn's live view after `ev`. Providers stream cumulative updates for
 *  one item (reasoning text, in-progress tool calls) — they replace the entry
 *  in place instead of stacking duplicates; a plan update replaces the
 *  previous plan (only the latest list shows). */
export function mergeLive(list: StreamEvent[], ev: StreamEvent): StreamEvent[] {
  // a request that went through ends the retry line
  if (!KEEPS_RETRY.has(ev.type) && list.some((x) => x.type === "retry")) {
    list = list.filter((x) => x.type !== "retry");
  }
  if (ev.type === "plan") return [...list.filter((x) => x.type !== "plan"), ev];
  // the CLI's phase: only a phase worth naming is kept ("" and "requesting" end it)
  if (ev.type === "status") {
    const rest = list.filter((x) => x.type !== "status");
    return ev.status && ev.status !== "requesting" ? [...rest, ev] : rest;
  }
  // one retry line, the newest attempt
  if (ev.type === "retry") return [...list.filter((x) => x.type !== "retry"), ev];
  // a note (context compacted…): not twice in a row
  if (ev.type === "notice") {
    const at = lastDrawn(list);
    const prev = at >= 0 ? list[at] : undefined;
    return prev?.type === "notice" && prev.message === ev.message ? list : [...list, ev];
  }
  if (ev.type === "task" || ev.type === "background_wait") return foldTasks(list, ev);
  // an answered request's card goes (answered here, or codex moved on)
  if (ev.type === "approval_done") return list.filter((x) => !(x.type === "approval" && x.id === ev.id));
  // the token counter and the context meter: only the latest numbers matter,
  // and they stay where they first appeared
  if (ev.type === "turn_usage" || ev.type === "context") {
    const at = list.findIndex((x) => x.type === ev.type);
    return at >= 0 ? list.map((x, i) => (i === at ? ev : x)) : [...list, ev];
  }
  if (ev.type === "subagent" || ev.type === "subagent_step" || ev.type === "subagent_done")
    return foldAgents(list, ev);
  if (ev.type === "text_delta" || ev.type === "reasoning_delta") return appendLive(list, ev);
  if (ev.type === "tool_start" || ev.type === "tool_output" || ev.type === "tool_end") return foldTool(list, ev);
  // shown under the finished answer, from the stored rows (lib/sources.ts)
  if (ev.type === "sources") return list;
  if (ev.type === "image") return foldImage(list, ev);
  // a card this window already shows (the resync and the event can both bring it)
  if (ev.type === "approval" && list.some((x) => x.type === "approval" && x.id === ev.id)) return list;
  const at = lastDrawn(list);
  const prev = at >= 0 ? list[at] : undefined;
  // CLIs without call ids resend a call as it progresses: an id-less copy of
  // the previous id-less row replaces it (two real calls in a row only merge
  // here; CLIs with ids keep every call its own row)
  const merged =
    prev &&
    ((prev.type === "reasoning" && ev.type === "reasoning" && ev.text.startsWith(prev.text)) ||
      (prev.type === "tool" &&
        ev.type === "tool" &&
        prev.id === undefined &&
        prev.name === ev.name &&
        prev.detail === ev.detail));
  return merged ? list.map((x, i) => (i === at ? ev : x)) : [...list, ev];
}

/** Live output kept per tool row (the persisted row keeps model::TOOL_OUTPUT_CAP). */
export const LIVE_OUTPUT_CAP = 16_000;

/** The last `cap` characters of `text`, cut at a line start. */
export function tailOutput(text: string, cap = LIVE_OUTPUT_CAP): string {
  if (text.length <= cap) return text;
  const tail = text.slice(text.length - cap);
  const nl = tail.indexOf("\n");
  return nl >= 0 && nl + 1 < tail.length ? tail.slice(nl + 1) : tail;
}

type ToolEvent = Extract<StreamEvent, { type: "tool_start" | "tool_output" | "tool_end" }>;
type ToolEntry = Extract<StreamEvent, { type: "tool" }>;

/** A call with an id is ONE `tool` entry: its start (and codex's later
 *  copies) set what it is, output grows it, the end says how it went. */
function foldTool(list: StreamEvent[], ev: ToolEvent): StreamEvent[] {
  const at = list.findIndex((x) => x.type === "tool" && x.id === ev.id);
  const cur = at >= 0 ? (list[at] as ToolEntry) : undefined;
  let next: ToolEntry;
  if (ev.type === "tool_start") {
    next = {
      ...(cur ?? { status: "running" as const }),
      type: "tool",
      id: ev.id,
      name: ev.name,
      detail: ev.detail,
      body: ev.body ?? cur?.body ?? null,
    };
  } else if (!cur) {
    return list; // output of a call this window never saw start
  } else if (ev.type === "tool_output") {
    next = { ...cur, output: tailOutput((cur.output ?? "") + ev.delta) };
  } else {
    next = {
      ...cur,
      status: ev.ok ? "ok" : "failed",
      output: ev.output != null ? tailOutput(ev.output) : cur.output,
      exit_code: ev.exit_code ?? null,
      duration_ms: ev.duration_ms ?? null,
    };
  }
  return at >= 0 ? list.map((x, i) => (i === at ? next : x)) : [...list, next];
}

/** An image joins its call's entry (each copy once); one whose call this
 *  window never saw gets an entry of its own. */
function foldImage(list: StreamEvent[], ev: Extract<StreamEvent, { type: "image" }>): StreamEvent[] {
  const img = { path: ev.path, mime: ev.mime, alt: ev.alt };
  const key = ev.tool_id ?? `image-${ev.id}`;
  const at = list.findIndex((x) => x.type === "tool" && x.id === key);
  if (at < 0) {
    return [...list, { type: "tool", id: key, name: "image", detail: ev.alt, status: "ok", images: [img] }];
  }
  const cur = list[at] as ToolEntry;
  if (cur.images?.some((i) => i.path === ev.path)) return list;
  return list.map((x, i) => (i === at ? { ...cur, images: [...(cur.images ?? []), img] } : x));
}

/** A running turn's answer as ONE text: providers that send whole messages
 *  (Cursor's "Looking it up…", then "Narrowing it down…") used to draw one
 *  bubble each, and the finished turn then merged them into a single message.
 *  The live view now reads like the finished one: the pieces in order, a blank
 *  line between them. `at` = where the first piece sits in the list. */
export function liveAnswer(list: StreamEvent[]): { text: string; at: number } | null {
  let at = -1;
  const parts: string[] = [];
  list.forEach((e, i) => {
    if (e.type !== "text" || !e.text.trim()) return;
    if (at < 0) at = i;
    parts.push(e.text.trim());
  });
  return at < 0 ? null : { text: parts.join("\n\n"), at };
}

/** What the chat's screen-reader live region says as the view goes from
 *  `prev` to `cur` (null = nothing): only a turn that ended in the session
 *  on screen counts. Chat isn't remounted per session, so opening an idle
 *  session while another one runs also flips `running` from true to false. */
export function turnEndAnnouncement(
  prev: { sid: string; running: boolean },
  cur: { sid: string; running: boolean },
  last: { role: string; kind?: string | null } | undefined,
): "chat.announce.done" | "chat.announce.error" | null {
  if (prev.sid !== cur.sid || !prev.running || cur.running) return null;
  return last?.role === "system" && (last.kind === "error" || last.kind === "usagelimit")
    ? "chat.announce.error"
    : "chat.announce.done";
}

export type AgentEvent = Extract<StreamEvent, { type: "subagent" | "subagent_step" | "subagent_done" }>;

/** One subagent event applied to a turn's list (the chat's `agents` entry and
 *  the sidebar's rows under a session share it). */
export function subagentsAfter(items: SubagentItem[], ev: AgentEvent): SubagentItem[] {
  if (ev.type === "subagent") {
    return items.some((a) => a.id === ev.id)
      ? items.map((a) => (a.id === ev.id && a.status !== "running" ? { ...a, step: null, status: "running" as const } : a))
      : [...items, { id: ev.id, name: ev.name, description: ev.description, step: null, status: "running" }];
  }
  if (ev.type === "subagent_step") return items.map((a) => (a.id === ev.id ? { ...a, step: ev.step } : a));
  return items.map((a) => (a.id === ev.id ? { ...a, status: ev.ok ? "done" : "failed" } : a));
}

/** A turn's subagents live in one `agents` entry (kept where the first one
 *  started): a start adds a row, a step updates it, a result closes it. A
 *  start for an agent that already finished is it working again (Codex
 *  agents take follow-up work): its row goes back to running. */
function foldAgents(list: StreamEvent[], ev: AgentEvent): StreamEvent[] {
  const at = list.findIndex((x) => x.type === "agents");
  const items = at >= 0 ? (list[at] as Extract<StreamEvent, { type: "agents" }>).items : [];
  const next = subagentsAfter(items, ev);
  const entry: StreamEvent = { type: "agents", items: next };
  return at >= 0 ? list.map((x, i) => (i === at ? entry : x)) : [...list, entry];
}

type TaskEvent = Extract<StreamEvent, { type: "task" | "background_wait" }>;
type TasksEntry = Extract<StreamEvent, { type: "tasks" }>;

const TASK_ENDED = new Set<BackgroundTask["status"]>(["completed", "failed", "stopped"]);

/** A turn's background tasks live in one `tasks` entry (kept where the first
 *  one started): a start adds a row, a patch updates it, and `background_wait`
 *  says whether the model is done and only these keep the CLI open. A patch for
 *  a row this window never saw (a command that ran in the foreground, a
 *  subagent's own call) is dropped. */
function foldTasks(list: StreamEvent[], ev: TaskEvent, now = Date.now()): StreamEvent[] {
  const at = list.findIndex((x) => x.type === "tasks");
  const cur: TasksEntry = at >= 0 ? (list[at] as TasksEntry) : { type: "tasks", items: [], waiting: false, running: 0 };
  let next: TasksEntry = cur;
  if (ev.type === "background_wait") {
    next = { ...cur, waiting: ev.waiting, running: ev.running };
  } else if (ev.started) {
    if (!cur.items.some((r) => r.id === ev.id)) {
      const row: BackgroundTask = {
        id: ev.id,
        kind: ev.kind ?? null,
        description: ev.description ?? "",
        status: ev.status ?? "running",
        started: now,
        ended: null,
        summary: null,
        output_file: null,
      };
      next = { ...cur, items: [...cur.items, row] };
    }
  } else if (cur.items.some((r) => r.id === ev.id)) {
    next = {
      ...cur,
      items: cur.items.map((r): BackgroundTask => {
        if (r.id !== ev.id) return r;
        // a finished task stays as it ended (its two end messages arrive in turn)
        const status = ev.status && (!TASK_ENDED.has(r.status) || TASK_ENDED.has(ev.status)) ? ev.status : r.status;
        return {
          ...r,
          status,
          description: ev.description || r.description,
          summary: ev.summary ?? r.summary,
          output_file: ev.output_file ?? r.output_file,
          ended: TASK_ENDED.has(status) ? (r.ended ?? now) : null,
        };
      }),
    };
  }
  if (next === cur) return list;
  // a wait with no rows (this window started mid-turn) still names the working line
  return at >= 0 ? list.map((x, i) => (i === at ? next : x)) : [...list, next];
}

/** What a live turn waits for, once the model is done: how many background
 *  tasks still run (0 = not waiting). */
export function backgroundWaiting(list: StreamEvent[]): number {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.type === "tasks") return e.waiting ? e.running : 0;
  }
  return 0;
}

/** The CLI's phase worth naming on the working line ("compacting"), or null. */
export function livePhase(list: StreamEvent[]): string | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.type === "status") return e.status || null;
  }
  return null;
}

/** The approval / question cards a turn has asked so far, in one session. */
export type CardBatch = { sid: string; ids: Set<string> };

/** Where the card on screen stands among the turn's cards ("2/3"): every card
 *  the turn has asked counts, so answering moves the counter on. The batch
 *  lasts the whole turn (`liveEmpty`: its live rows are gone, so it ended) and
 *  one session, not only while several wait at once: Claude asks one tool at a
 *  time, and its second and third cards showed no count (2026-10-25). Mutates
 *  `batch.current`, as a render-time ref. */
export function cardPosition(
  batch: { current: CardBatch },
  sid: string,
  liveEmpty: boolean,
  pending: string[]
): { at: number; of: number } {
  if (batch.current.sid !== sid || liveEmpty) batch.current = { sid, ids: new Set() };
  for (const id of pending) batch.current.ids.add(id);
  const of = batch.current.ids.size;
  return { at: of - pending.length + 1, of };
}

/** Approval requests of a live turn still waiting for an answer. */
export function pendingApprovals(list: StreamEvent[]): Extract<StreamEvent, { type: "approval" }>[] {
  return list.filter((e): e is Extract<StreamEvent, { type: "approval" }> => e.type === "approval");
}

/** `list` plus the approval requests it doesn't show yet. A window that
 *  restarted mid-turn is handed the cards still waiting; one that was
 *  already told of some (the event and the resync can both reach it) must
 *  not show them twice. The same list comes back when nothing is new. */
export function withApprovals(list: StreamEvent[], approvals: Extract<StreamEvent, { type: "approval" }>[]): StreamEvent[] {
  const shown = new Set(pendingApprovals(list).map((a) => a.id));
  const fresh = approvals.filter((a) => !shown.has(a.id));
  return fresh.length ? [...list, ...fresh] : list;
}

/** The latest token numbers of a live turn (null = none yet). */
export function liveUsage(list: StreamEvent[]): Extract<StreamEvent, { type: "turn_usage" }> | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.type === "turn_usage") return e;
  }
  return null;
}
