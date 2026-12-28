import { dec } from "./locale-number";
import { currentLang, type I18nKey } from "../i18n";

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** 1234 → "1.2k" (the same shape the turn footer uses) */
const tokens = (n: number): string =>
  n >= 1_000_000 ? `${dec((n / 1_000_000).toFixed(1))}M` : n >= 1_000 ? `${dec((n / 1_000).toFixed(1))}k` : String(n);

/** 5000 → "5,000" / "5.000", as the UI's language groups digits */
const count = (n: number): string => new Intl.NumberFormat(currentLang() === "tr" ? "tr-TR" : "en-US").format(n);

/** two texts a CLI wrote (a summary and its details), one after the other as given */
const both = (a: string, b: string): string => (!a ? b : !b ? a : /[.!?:;]$/.test(a) ? `${a} ${b}` : `${a}. ${b}`);

/** what Codex's automatic approval review looked at (codex_rpc.rs `reviewed_action`) */
function reviewedAction(a: unknown, t: T): string {
  const o = a && typeof a === "object" ? (a as Record<string, unknown>) : {};
  const s = (k: string): string => (typeof o[k] === "string" ? (o[k] as string) : "");
  switch (o.kind) {
    case "command":
      return t("chat.notice.actCommand", { text: s("text") });
    case "stdin":
      return t("chat.notice.actStdin");
    case "patch":
      return s("files") ? t("chat.notice.actPatch", { files: s("files") }) : t("chat.notice.actFileChange");
    case "network":
      return t("chat.notice.actNetwork", { target: s("target") });
    case "mcp":
      return t("chat.notice.actMcp", { server: s("server"), tool: s("tool") });
    case "permissions":
      return t("chat.notice.actPermissions");
    default:
      return t("chat.notice.actOther");
  }
}

/** Codex's goal lines (codex_rpc.rs `goal_updated`): the objective stays as written */
function goalText(d: Record<string, unknown>, str: (k: string) => string, message: string, t: T): string {
  const goal = str("goal");
  const budget = typeof d.budget === "number" ? count(d.budget) : "";
  const used = typeof d.used === "number" ? count(d.used) : "";
  switch (d.state) {
    case "set":
      return budget ? t("chat.notice.goalSetBudget", { goal, budget }) : t("chat.notice.goalSet", { goal });
    case "resumed":
      return t("chat.notice.goalResumed", { goal });
    case "paused":
      return t("chat.notice.goalPaused", { goal });
    case "blocked":
      return t("chat.notice.goalBlocked", { goal });
    case "usage_limited":
      return t("chat.notice.goalUsageLimited", { goal });
    case "budget_limited":
      return budget ? t("chat.notice.goalBudgetLimitedOf", { goal, budget, used: used || "0" }) : t("chat.notice.goalBudgetLimited", { goal });
    case "complete":
      return t("chat.notice.goalComplete", { goal });
    case "other":
      return t("chat.notice.goalOther", { goal, status: str("status") || "?" });
    default:
      return message;
  }
}

/** The one line of a `notice` event / a persisted `system/info` row, in the
 *  UI's language. `detail` is the JSON the backend attached (`{code, …}`,
 *  claude_tasks.rs / main.rs `push_notice`); anything it doesn't know — or
 *  can't parse — shows the English `message` as it is. */
/** The calls a refusal note names (main.rs denied_calls_notice), as they were */
function callList(d: Record<string, unknown>): string {
  const calls = Array.isArray(d.calls) ? d.calls.filter((c): c is string => typeof c === "string") : [];
  if (!calls.length) return "";
  return `: ${calls.join(" · ")}${typeof d.n === "number" && d.n > calls.length ? " · …" : ""}`;
}

export function noticeText(message: string, detail: string | null | undefined, t: T): string {
  if (!detail) return message;
  let d: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(detail);
    if (!parsed || typeof parsed !== "object") return message;
    d = parsed as Record<string, unknown>;
  } catch {
    return message;
  }
  const str = (k: string): string => (typeof d[k] === "string" ? (d[k] as string) : "");
  // the agent's name is the same in every language; what it asked about, as it said it
  const agent = str("agent") || "?";
  const what = str("what") ? ` (${str("what")})` : "";
  switch (d.code) {
    case "compact":
      return typeof d.pre_tokens === "number"
        ? t("chat.notice.compact", { n: tokens(d.pre_tokens) })
        : t("chat.notice.compactPlain");
    case "compact_failed":
      return t("chat.notice.compactFailed", { reason: str("reason") || "?" });
    case "denied": {
      const tool = str("tool") || "?";
      const what = str("what");
      const base = what ? t("chat.notice.deniedWhat", { tool, what }) : t("chat.notice.denied", { tool });
      // the CLI's own words for why, as it said them
      const reason = str("reason");
      return reason ? `${base} (${reason})` : base;
    }
    // Claude's --fallback-model took over (Settings → Models → Claude)
    case "model_fallback":
      return str("from") && str("to") ? t("composer.notice.fallback", { from: str("from"), to: str("to") }) : message;
    // the lines Renviel words itself for the other agents (codex_rpc.rs,
    // pi.rs, antigravity.rs, the import note in main.rs)
    case "compacting":
      return t("chat.notice.compacting");
    case "cut_off":
      return t("chat.notice.cutOff");
    case "auto_unchecked":
      return typeof d.n === "number" ? t("chat.notice.autoUnchecked", { n: d.n }) + callList(d) : message;
    case "denied_calls":
      return typeof d.n === "number" ? t("chat.notice.deniedCalls", { n: d.n }) + callList(d) : message;
    case "import_dropped":
      return typeof d.n === "number" ? t("chat.notice.importDropped", { n: d.n }) : message;
    case "mcp_failed":
      return t("chat.notice.mcpFailed", { server: str("server") || "MCP", reason: str("reason") || "?" });
    case "mcp_declined": {
      const said = str("said") ? `: "${str("said")}"` : "";
      const server = str("server") || "MCP";
      return t(d.link === true ? "chat.notice.mcpLink" : "chat.notice.mcpInput", { server, said });
    }
    case "approval_declined": {
      const why = str("why");
      const key = why === "unseen" ? "chat.notice.approvalUnseen" : why === "unattended" ? "chat.notice.approvalUnattended" : why === "subagent" ? "chat.notice.approvalSubagent" : "chat.notice.approvalMode";
      return t(key, { agent, what });
    }
    case "question_unanswered":
      return t("chat.notice.questionUnanswered", { agent, what });
    case "unreadable":
      return t("chat.notice.unreadable", { agent, what });
    case "too_long":
      return t("chat.notice.tooLong", { agent, what });
    case "ambiguous_command":
      return t("chat.notice.ambiguous", { agent, what });
    case "unsupported":
      return t("chat.notice.unsupported", { agent, method: str("method") || "?" });
    case "fresh_session":
      return t("chat.notice.freshSession", { agent });
    case "stopped_at_declined":
      return t("chat.notice.stoppedAtDeclined", { agent });
    case "ended_early":
      return t("chat.notice.endedEarly", { agent, reason: str("reason") || "?" });
    case "effort_refused":
      return t("chat.notice.effortRefused", { agent, reason: str("reason") || "?" });
    // Codex's own notifications, framed by Renviel (codex_rpc.rs): what the
    // CLI said (a goal, a hook's output, a warning) goes in as it wrote it
    case "goal":
      return goalText(d, str, message, t);
    case "goal_cleared":
      return t("chat.notice.goalCleared");
    case "review_mode":
      if (d.entered !== true) return t("chat.notice.reviewLeft");
      return str("review") ? t("chat.notice.reviewEnteredOn", { review: str("review") }) : t("chat.notice.reviewEntered");
    case "review_warning":
      return str("said") ? t("chat.notice.reviewWarning", { said: str("said") }) : message;
    case "review_strict":
      return t("chat.notice.reviewStrict");
    case "review_verdict": {
      const action = reviewedAction(d.action, t);
      const risk = str("risk");
      const riskWord = risk === "high" ? t("chat.notice.riskHigh") : risk === "critical" ? t("chat.notice.riskCritical") : risk || "?";
      const status = str("status");
      const lead =
        status === "denied"
          ? t("chat.notice.reviewDenied", { action })
          : status === "timedOut"
            ? t("chat.notice.reviewTimedOut", { action })
            : status === "aborted"
              ? t("chat.notice.reviewAborted", { action })
              : status === "approved"
                ? t("chat.notice.reviewRisky", { action, risk: riskWord })
                : "";
      if (!lead) return message;
      return str("reason") ? t("chat.notice.reviewReason", { lead, reason: str("reason") }) : lead;
    }
    case "hook": {
      // a run without an event name gets its own wording ("A Codex hook …")
      const event = str("event");
      const state = str("state");
      const lead = event
        ? t(
            state === "failed"
              ? "chat.notice.hookFailed"
              : state === "blocked"
                ? "chat.notice.hookBlocked"
                : state === "stopped"
                  ? "chat.notice.hookStopped"
                  : "chat.notice.hookReported",
            { event },
          )
        : t(
            state === "failed"
              ? "chat.notice.hookFailedAny"
              : state === "blocked"
                ? "chat.notice.hookBlockedAny"
                : state === "stopped"
                  ? "chat.notice.hookStoppedAny"
                  : "chat.notice.hookReportedAny",
          );
      return str("said") ? `${lead}: ${str("said")}` : lead;
    }
    case "hook_prompt":
      return str("said") ? t("chat.notice.hookPrompt", { said: str("said") }) : message;
    case "model_rerouted": {
      const vars = { from: str("from") || "?", to: str("to") || "?" };
      if (d.why === "cyber") return t("chat.notice.reroutedCyber", vars);
      if (d.why === "other" && str("reason")) return t("chat.notice.reroutedReason", { ...vars, reason: str("reason") });
      return t("chat.notice.reroutedNone", vars);
    }
    case "verification":
      return str("names") ? t("chat.notice.verification", { names: str("names") }) : message;
    case "deprecation": {
      const said = both(str("summary"), str("details"));
      return said ? t("chat.notice.deprecation", { said }) : message;
    }
    case "config_warning": {
      const said = both(str("summary"), str("details"));
      if (!said) return message;
      const line = t("chat.notice.configWarning", { said });
      return str("path") ? `${line} (${str("path")})` : line;
    }
    default:
      return message;
  }
}
