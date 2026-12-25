import type { ChatMsg } from "../api";
import { t, type I18nKey } from "../i18n";
import { latestTurnIndex } from "./check";
import { readTurn } from "./goal-loop";

// "Verify after changes" (Settings → Advanced, `Settings.verify_after_changes`,
// off by default): after a turn that changed files, the chat offers a card
// whose one click sends a short turn that checks the change in the in-app
// browser (dev_servers, browser_open, browser_snapshot / _screenshot /
// _console / _network: agent_browser.rs). Never sent by itself, and only where
// those tools reach the agent: Renviel's tools on and reaching this account's
// turn in this mode (`agentToolsReach`, the same test as "Show as a visual").

/** the message the card sends (its words in the app's language) */
export const VERIFY_PROMPT_KEY: I18nKey = "verifyBrowser.prompt";

/** the card's own message, in either language: a turn it started doesn't
 *  bring the card back (a check that touched files would ask again and again) */
const ownPrompts = (): string[] => (["en", "tr"] as const).map((l) => t(l, VERIFY_PROMPT_KEY).trim());

/** Whether the card shows under the session's latest turn. */
export function verifyOffer(o: {
  /** the setting */
  on: boolean;
  /** Settings → Advanced "Renviel tools for agents" */
  agentTools: boolean;
  /** Renviel's tools reach this account's turn (`agentToolsReach`) */
  reach: boolean;
  running: boolean;
  messages: ChatMsg[];
}): boolean {
  if (!o.on || !o.agentTools || o.running) return false;
  if (!o.reach) return false;
  const turn = readTurn(o.messages);
  // ended well and changed files (a turn without a checkpoint can't say: no card)
  if (turn.end !== "ok" || turn.changed !== true) return false;
  const latest = latestTurnIndex(o.messages);
  if (latest >= 0 && o.messages[latest].turn?.reverted) return false;
  let ask = "";
  for (let i = o.messages.length - 1; i >= 0; i--) {
    if (o.messages[i].role === "user") {
      ask = o.messages[i].text.trim();
      break;
    }
  }
  return !ownPrompts().includes(ask);
}
