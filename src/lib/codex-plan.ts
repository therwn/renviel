// ChatGPT plans the Codex CLI isn't offered on (OpenAI's Codex pricing page,
// 2026-11-04: Free and Go don't list the CLI). Renviel only warns: the
// plan comes from the sign-in itself (`codex_plan` in main.rs) and OpenAI may
// widen it, so nothing is refused here.
import type { Profile } from "../api";

const NO_CLI_PLANS: Record<string, string> = { free: "Free", go: "Go" };

/** "Free" / "Go" when this Codex account's ChatGPT plan may not include the
 *  Codex CLI, else null (other providers, endpoint accounts, paid plans). */
export function codexPlanWithoutCli(p: Pick<Profile, "provider" | "plan_type" | "endpoint"> | null | undefined): string | null {
  if (!p || p.provider !== "codex" || p.endpoint) return null;
  return NO_CLI_PLANS[(p.plan_type ?? "").toLowerCase()] ?? null;
}
