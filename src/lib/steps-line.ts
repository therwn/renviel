// The one line a finished turn's steps fold into (Chat.tsx StageGroup): how
// long it worked and whether a step failed. Pure, over the stored rows.
import type { ChatMsg } from "../api";
import { isSteeredAt } from "./requests";

const isWork = (m: ChatMsg) => m.role === "tool" || m.role === "reasoning";

/** How long the run of steps in rows `first`…`last` worked, in ms. A turn whose
 *  steps are one run is its whole time, as the CLI counted it; one split by a
 *  message or an answer between is timed from the rows' own clock. Null when
 *  that isn't known, and for a stopped turn: its footer says "Stopped · 7s". */
export function workedMs(msgs: readonly ChatMsg[], first: number, last: number): number | null {
  let alone = true;
  for (let i = first - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.turn && m.kind !== "second") break;
    if (m.role === "user" && !isSteeredAt(msgs, i)) break;
    if (isWork(m)) alone = false;
  }
  for (let i = last + 1; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.turn && m.kind !== "second") {
      if (m.turn.stopped) return null;
      if (alone && m.turn.duration_ms > 0) return m.turn.duration_ms;
      break;
    }
    if (m.role === "user" && !isSteeredAt(msgs, i)) break;
    if (isWork(m)) alone = false;
  }
  const from = msgs[first]?.ts;
  const to = msgs[last + 1]?.ts;
  return from && to && to > from && to - from <= 86_400 ? (to - from) * 1000 : null;
}

/** programs that answer "no" with exit code 1: nothing found, the files
 *  differ, the condition is false */
const SAYS_NO = /^(?:rg|e?grep|fgrep|ugrep|ag|ack|diff|cmp|test|\[|pgrep|which|where|findstr|git\s+(?:-C\s+\S+\s+|-\S+\s+)*(?:grep|diff|merge-base|check-ignore|show-ref))(?:\s|$)/;

/** what a shell was given to run: `bash -lc '…'`, `pwsh -Command "…"`, `cmd /c …` */
const SHELL = /^(?:"[^"]*[\\/]|\S*[\\/])?(?:(?:ba|z)?sh|pwsh|powershell|cmd)(?:\.exe)?"?\s+(?:-\S+\s+(?:bypass\s+)?)*?(?:-l?c|-command|\/[dsc](?:\s+\/[dsc])*)\s+(['"]?)([\s\S]*)\1$/i;
const said = (part: string) => SAYS_NO.test(part.trim().replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, ""));

/** A call that really failed: not a search that found nothing. The command's
 *  last part gives the exit code (`cd x && rg y`); a chain that ended without
 *  a word stopped at a part that says no (`test -f a && cat a`). A CLI that
 *  gives no code of its own writes it over the output. */
export function stepFailed(m: Pick<ChatMsg, "kind" | "text" | "tool">): boolean {
  if (m.tool?.ok !== false) return false;
  if (!["command", "Bash", "shell"].includes(m.kind)) return true;
  const output = m.tool.output ?? "";
  const written = /^\s*(?:Error: )?Exit code (\d+)\b/i.exec(output);
  const code = m.tool.exit_code ?? (written ? Number(written[1]) : null);
  if (code !== 1) return true;
  const text = m.text.trim();
  // (a separator inside quotes is part of what is searched for)
  const inner = (SHELL.exec(text)?.[2] ?? text).replace(/\\["']/g, "_").replace(/"[^"]*"|'[^']*'/g, "_");
  const parts = inner.split(/&&|\|\||[|;\n]/).filter((p) => p.trim());
  if (said(parts[parts.length - 1] ?? "")) return false;
  const silent = !output.replace(written?.[0] ?? "", "").trim();
  return !(silent && /&&/.test(inner) && parts.some(said));
}

export const failedSteps = (rows: readonly ChatMsg[]): number => rows.filter((m) => m.role === "tool" && stepFailed(m)).length;

/** a stretch of thinking in one line: its first words, without markdown's marks */
export function thoughtPreview(text: string): string {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  return line.replace(/[*_`#>]+/g, "").trim().slice(0, 160);
}
