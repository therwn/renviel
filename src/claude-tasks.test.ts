import { beforeAll, describe, expect, it } from "vitest";
import type { StreamEvent } from "./api";
import { backgroundWaiting, livePhase, mergeLive } from "./lib/live";
import { noticeText } from "./lib/notice";
import { setCurrentLanguage, t as translate } from "./i18n";

beforeAll(() => setCurrentLanguage("en"));

const run = (evs: StreamEvent[]) => evs.reduce<StreamEvent[]>((l, e) => mergeLive(l, e), []);
const tasksOf = (l: StreamEvent[]) => l.find((e) => e.type === "tasks");

describe("Claude Code's background tasks in the live view", () => {
  it("a started task is one row; its patch and notification end it once", () => {
    const l = run([
      { type: "task", id: "b1", tool_use_id: "toolu_1", kind: "local_bash", description: "wait", status: "running", started: true },
      { type: "task", id: "b1", status: "completed" },
      { type: "task", id: "b1", status: "completed", summary: 'Background command "wait" completed (exit code 0)', output_file: "/tmp/x.output" },
    ]);
    expect(l).toHaveLength(1);
    const e = tasksOf(l);
    expect(e?.type === "tasks" && e.items).toHaveLength(1);
    if (e?.type !== "tasks") throw new Error("no tasks entry");
    expect(e.items[0]).toMatchObject({ id: "b1", kind: "local_bash", description: "wait", status: "completed", summary: expect.stringContaining("exit code 0"), output_file: "/tmp/x.output" });
    expect(e.items[0].ended).not.toBeNull();
  });

  it("a finished task is not made running again by a late patch", () => {
    const l = run([
      { type: "task", id: "b", description: "x", status: "running", started: true },
      { type: "task", id: "b", status: "failed", summary: "failed with exit code 3" },
      { type: "task", id: "b", status: "running" },
    ]);
    const e = tasksOf(l);
    expect(e?.type === "tasks" && e.items[0].status).toBe("failed");
  });

  it("a patch for a task this window never saw start adds no row", () => {
    const l = run([{ type: "task", id: "ghost", status: "completed" }]);
    expect(l).toEqual([]);
  });

  it("the card keeps the place where the first task started", () => {
    const l = run([
      { type: "text", text: "Starting." },
      { type: "task", id: "a", description: "one", status: "running", started: true },
      { type: "tool", name: "Read", detail: "x" },
      { type: "task", id: "b", description: "two", status: "running", started: true },
    ]);
    expect(l.map((e) => e.type)).toEqual(["text", "tasks", "tool"]);
    const e = tasksOf(l);
    expect(e?.type === "tasks" && e.items.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("says what the turn waits for once the model is done, and stops when it takes over", () => {
    let l = run([
      { type: "task", id: "a", description: "dev server", status: "running", started: true },
      { type: "background_wait", waiting: true, running: 1 },
    ]);
    expect(backgroundWaiting(l)).toBe(1);
    l = mergeLive(l, { type: "background_wait", waiting: false, running: 1 });
    expect(backgroundWaiting(l)).toBe(0);
    // waiting with no row (this window opened mid-turn) still counts
    expect(backgroundWaiting(run([{ type: "background_wait", waiting: true, running: 3 }]))).toBe(3);
    expect(backgroundWaiting([])).toBe(0);
  });
});

describe("the CLI's phase, retries and notes", () => {
  it("compacting names the phase until a status ends it, and never breaks a text block", () => {
    let l = run([{ type: "text_delta", text: "Hel" }, { type: "status", status: "compacting" }]);
    expect(livePhase(l)).toBe("compacting");
    // the answer goes on in the same bubble
    l = mergeLive(l, { type: "text_delta", text: "lo" });
    expect(l.filter((e) => e.type === "text")).toEqual([{ type: "text", text: "Hello", delta: true }]);
    l = mergeLive(l, { type: "status", status: "" });
    expect(livePhase(l)).toBeNull();
    // a request starting is no phase either
    expect(livePhase(run([{ type: "status", status: "requesting" }]))).toBeNull();
  });

  it("keeps one retry line, the newest, and drops it once a request goes through", () => {
    let l = run([
      { type: "retry", attempt: 1, max: 10, delay_ms: 500, status: 529, reason: "overloaded" },
      { type: "retry", attempt: 2, max: 10, delay_ms: 1100, status: 529, reason: "overloaded" },
    ]);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ type: "retry", attempt: 2 });
    // numbers between attempts leave it
    l = mergeLive(l, { type: "turn_usage", input: 1, output: 1, estimated: true });
    expect(l.some((e) => e.type === "retry")).toBe(true);
    l = mergeLive(l, { type: "text_delta", text: "back" });
    expect(l.some((e) => e.type === "retry")).toBe(false);
  });

  it("a note is not shown twice in a row", () => {
    const n: StreamEvent = { type: "notice", message: "Context compacted", detail: null };
    expect(run([n, n])).toHaveLength(1);
  });
});

describe("notices in the UI's language", () => {
  const en = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate("en", k, v);
  const tr = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate("tr", k, v);

  it("words a compaction from its detail", () => {
    const detail = JSON.stringify({ code: "compact", pre_tokens: 184230, post_tokens: 6100, trigger: "auto" });
    expect(noticeText("Context compacted (184.2k tokens before)", detail, en)).toBe("Context compacted (184.2k tokens before)");
    expect(noticeText("Context compacted (184.2k tokens before)", detail, tr)).toBe("Bağlam sıkıştırıldı (öncesinde 184.2k token)");
    // a small session
    expect(noticeText("x", JSON.stringify({ code: "compact", pre_tokens: 129 }), en)).toBe("Context compacted (129 tokens before)");
    expect(noticeText("Context compacted", JSON.stringify({ code: "compact", pre_tokens: null }), en)).toBe("Context compacted");
  });

  it("words a refused tool with the CLI's own reason", () => {
    const detail = JSON.stringify({ code: "denied", tool: "Bash", what: "npm publish", reason: "This command requires approval" });
    expect(noticeText("fallback", detail, en)).toBe("Bash was not run: npm publish (This command requires approval)");
    expect(noticeText("fallback", detail, tr)).toBe("Bash çalıştırılmadı: npm publish (This command requires approval)");
    expect(noticeText("fallback", JSON.stringify({ code: "denied", tool: "WebFetch", what: "", reason: "" }), en)).toBe("WebFetch was not run");
  });

  it("words the lines Renviel writes for Codex, Pi, Antigravity and an import", () => {
    const d = (o: Record<string, unknown>) => JSON.stringify(o);
    // codex_rpc.rs COMPACTED, antigravity.rs compaction_update
    expect(noticeText("Codex compacted the conversation to free up context.", d({ code: "compact" }), tr)).toBe("Bağlam sıkıştırıldı");
    expect(noticeText("x", d({ code: "compacting" }), tr)).toBe("Bağlam, modelin penceresine sığsın diye sıkıştırılıyor");
    expect(noticeText("x", d({ code: "cut_off" }), tr)).toBe("Yanıt, modelin çıktı sınırına ulaştı ve kesildi");
    expect(noticeText("x", d({ code: "auto_unchecked", n: 2 }), en)).toBe("Auto couldn't check some actions, so they didn't run (2)");
    // the calls themselves (main.rs denied_calls_notice); an old row names none
    expect(noticeText("x", d({ code: "denied_calls", n: 1, calls: ["npm publish"] }), en)).toBe("Not allowed, so not run (1): npm publish");
    expect(noticeText("x", d({ code: "auto_unchecked", n: 9, calls: ["a", "b"] }), en)).toBe("Auto couldn't check some actions, so they didn't run (9): a · b · …");
    expect(noticeText("x", d({ code: "mcp_failed", server: "docs", reason: "timed out" }), en)).toBe("The MCP server docs didn't start: timed out");
    expect(noticeText("x", d({ code: "import_dropped", n: 40 }), tr)).toBe("Bu uzun terminal oturumunun ilk 40 satırı alınmadı");
    const declined = d({ code: "approval_declined", agent: "Codex", what: "npm publish", why: "mode" });
    expect(noticeText("x", declined, en)).toBe(
      "Codex asked for approval (npm publish). Declined: this permission mode can't ask. Use Supervised to answer such requests",
    );
    expect(noticeText("x", declined, tr)).toMatch(/^Codex onay istedi \(npm publish\)\. Reddedildi: /);
    expect(noticeText("x", d({ code: "question_unanswered", agent: "Codex", what: "" }), en)).toBe(
      "Codex asked a question. Nobody is watching this run, so it got no answer",
    );
    expect(noticeText("x", d({ code: "ended_early", agent: "Antigravity", reason: "max_tokens" }), tr)).toBe("Antigravity turu erken bitirdi (max_tokens)");
    expect(noticeText("x", d({ code: "mcp_declined", server: "gh", link: true, said: "Sign in" }), en)).toBe(
      'The MCP server gh asked you to open a link: "Sign in". Declined: Renviel can\'t answer these yet',
    );
  });

  it("words Codex's goal, review, hook, model and warning lines, keeping the CLI's own words", () => {
    const d = (o: Record<string, unknown>) => JSON.stringify(o);
    // codex_rpc.rs goal_updated
    const goal = (state: string, extra: Record<string, unknown> = {}) =>
      d({ code: "goal", state, status: "active", goal: "ship the feature", budget: 5000, used: 0, ...extra });
    expect(noticeText("x", goal("set"), en)).toBe('Goal set: "ship the feature" (token budget 5,000)');
    expect(noticeText("x", goal("set", { budget: null }), tr)).toBe('Hedef belirlendi: "ship the feature"');
    expect(noticeText("x", goal("paused"), tr)).toBe('Hedef duraklatıldı: "ship the feature"');
    expect(noticeText("x", goal("budget_limited", { used: 5000 }), en)).toBe(
      'Goal stopped, its token budget is used up (5,000 of 5,000): "ship the feature"',
    );
    expect(noticeText("x", goal("complete"), tr)).toBe('Hedef tamamlandı: "ship the feature"');
    expect(noticeText("x", goal("other", { status: "somethingNew" }), en)).toBe('Goal somethingNew: "ship the feature"');
    expect(noticeText("Goal cleared.", d({ code: "goal_cleared" }), tr)).toBe("Hedef kaldırıldı");
    // review mode
    expect(noticeText("x", d({ code: "review_mode", entered: true, review: "look at it" }), tr)).toBe("Codex inceleme moduna geçti: look at it");
    expect(noticeText("x", d({ code: "review_mode", entered: true, review: "" }), en)).toBe("Codex entered review mode");
    expect(noticeText("x", d({ code: "review_mode", entered: false }), tr)).toBe("Codex inceleme modundan çıktı");
    // the automatic approval review
    const cmd = { kind: "command", text: "touch /tmp/x.txt" };
    expect(noticeText("x", d({ code: "review_verdict", status: "denied", risk: null, action: cmd, reason: "" }), en)).toBe(
      'Codex\'s approval review denied the command "touch /tmp/x.txt"',
    );
    expect(noticeText("x", d({ code: "review_verdict", status: "denied", risk: "high", action: cmd, reason: "It would delete the home folder" }), tr)).toBe(
      'Codex\'in onay incelemesi şunu reddetti: "touch /tmp/x.txt" komutu. Gerekçe: It would delete the home folder',
    );
    expect(noticeText("x", d({ code: "review_verdict", status: "approved", risk: "critical", action: { kind: "network", target: "x.dev" }, reason: "" }), tr)).toBe(
      "Codex'in onay incelemesi şunu kritik riskle onayladı: x.dev adresine ağ erişimi",
    );
    expect(noticeText("x", d({ code: "review_verdict", status: "timedOut", action: { kind: "patch", files: "" }, reason: "" }), en)).toBe(
      "Codex's approval review timed out on a file change, so it was not approved",
    );
    expect(noticeText("stored", d({ code: "review_verdict", status: "somethingNew", action: cmd }), en)).toBe("stored");
    // the CLI's own words are filled in once: a placeholder inside them stays as written
    expect(
      noticeText("x", d({ code: "review_verdict", status: "approved", risk: "high", action: { kind: "command", text: "echo {reason} {risk}" }, reason: "No." }), tr),
    ).toBe('Codex\'in onay incelemesi şunu yüksek riskle onayladı: "echo {reason} {risk}" komutu. Gerekçe: No.');
    expect(noticeText("x", goal("set", { goal: "keep {budget} and $& as text" }), en)).toBe(
      'Goal set: "keep {budget} and $& as text" (token budget 5,000)',
    );
    expect(noticeText("x", d({ code: "review_verdict", status: "denied", risk: null, action: { kind: "patch", files: "src/a.ts" }, reason: "" }), tr)).toBe(
      "Codex'in onay incelemesi şunu reddetti: src/a.ts üzerinde bir değişiklik",
    );
    expect(noticeText("x", d({ code: "review_warning", said: "guardian assessment was not valid JSON" }), tr)).toBe(
      "Codex'in onay incelemesi: guardian assessment was not valid JSON",
    );
    // hooks
    expect(noticeText("x", d({ code: "hook", event: "preToolUse", state: "blocked", said: "rm -rf is not allowed" }), en)).toBe(
      "Codex preToolUse hook blocked it: rm -rf is not allowed",
    );
    expect(noticeText("x", d({ code: "hook", event: "stop", state: "stopped", said: "" }), tr)).toBe("Codex stop hook'u turu durdurdu");
    // a run without an event name is "a" hook in either language
    expect(noticeText("x", d({ code: "hook", event: "", state: "failed", said: "exit code 2" }), tr)).toBe(
      "Bir Codex hook'u başarısız oldu: exit code 2",
    );
    expect(noticeText("x", d({ code: "hook", event: "", state: "reported", said: "" }), en)).toBe("A Codex hook reported");
    expect(noticeText("x", d({ code: "hook_prompt", said: "Keep going." }), tr)).toBe("Bir Codex hook'u konuşmaya şunu ekledi: Keep going.");
    // the model, the account, deprecations and config
    const rerouted = { code: "model_rerouted", from: "gpt-a", to: "gpt-b" };
    expect(noticeText("x", d({ ...rerouted, why: "cyber", reason: "" }), tr)).toBe(
      "Codex bu turda modeli değiştirdi: gpt-a istendi, gpt-b ile çalıştı. İstek, yüksek riskli siber etkinlik olarak işaretlendi",
    );
    expect(noticeText("x", d({ ...rerouted, why: "other", reason: "somethingNew" }), en)).toBe(
      "Codex changed the model for this turn: asked for gpt-a, ran on gpt-b (reason: somethingNew)",
    );
    expect(noticeText("x", d({ code: "verification", names: "Trusted Access for Cyber" }), tr)).toBe(
      "Codex'e göre bu hesabın doğrulanması gerekiyor: Trusted Access for Cyber",
    );
    expect(noticeText("x", d({ code: "deprecation", summary: "`foo` is deprecated", details: "Use `bar` instead." }), en)).toBe(
      "Codex deprecation notice: `foo` is deprecated. Use `bar` instead.",
    );
    expect(noticeText("x", d({ code: "config_warning", summary: "Invalid key", details: "", path: "/h/config.toml" }), tr)).toBe(
      "Codex yapılandırma uyarısı: Invalid key (/h/config.toml)",
    );
  });

  it("groups a goal's token budget as the UI's language does", () => {
    setCurrentLanguage("tr");
    try {
      const detail = JSON.stringify({ code: "goal", state: "set", goal: "g", budget: 1250000 });
      expect(noticeText("x", detail, tr)).toBe('Hedef belirlendi: "g" (token bütçesi 1.250.000)');
    } finally {
      setCurrentLanguage("en");
    }
  });

  it("an old row without a code still shows its stored English line", () => {
    expect(noticeText("Codex left review mode.", null, tr)).toBe("Codex left review mode.");
    expect(noticeText('Goal set: "ship it"', undefined, tr)).toBe('Goal set: "ship it"');
  });

  it("falls back to the stored line for anything it does not know", () => {
    expect(noticeText("The first 40 rows were left out.", null, en)).toBe("The first 40 rows were left out.");
    expect(noticeText("plain", "not json", en)).toBe("plain");
    expect(noticeText("plain", JSON.stringify({ code: "something-new" }), en)).toBe("plain");
    expect(noticeText("plain", "42", en)).toBe("plain");
  });
});
