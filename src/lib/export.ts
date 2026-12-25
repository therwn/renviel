// Session → Markdown for "Export session" / "Copy conversation". Only what
// the transcript shows, the way it shows it: hidden holders (handoff, turn)
// are skipped, the switch divider's JSON becomes a sentence, plans become a
// checklist and second opinions are labelled as such.

import type { ChatMsg, PlanItem, Provider, Session } from "../api";
import type { I18nKey } from "../i18n";
import { providerName } from "../providers";
import { uiLocale } from "./locale-number";
import { msgProvider } from "./msg-provider";

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

interface SwitchSide {
  provider?: Provider | null;
  label?: string;
  model?: string | null;
}

function parseJson<V>(s: string | null | undefined): V | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as V;
  } catch {
    return null;
  }
}

/** every line of `text` quoted, with an optional bold label on top */
function quote(text: string, label?: string): string[] {
  const body = text.split("\n").map((l) => (l ? `> ${l}` : ">"));
  return label ? [`> **${label}**`, ">", ...body] : body;
}

function switchLine(m: ChatMsg, t: T): string | null {
  const info = parseJson<{ from?: SwitchSide; to?: SwitchSide }>(m.text);
  if (!info?.to) return null;
  const side = (s?: SwitchSide) => {
    if (!s?.provider) return "?";
    const name = providerName(s.provider);
    const label = s.label && s.label !== name ? ` · ${s.label}` : "";
    return `${name}${label} (${s.model || t("chat.switch.defaultModel")})`;
  };
  return `_${t("chat.export.switched", { from: side(info.from), to: side(info.to) })}_`;
}

function msgLines(m: ChatMsg, t: T): string[] {
  switch (m.role) {
    case "user":
      return [
        `## ${t("chat.you")}`,
        "",
        m.text,
        ...(m.attachments ?? []).map((a) => `_${t("chat.export.attachment", { path: a })}_`),
        "",
      ];
    case "agent": {
      const p = msgProvider(m);
      const who = m.profile_label ?? (p ? providerName(p) : t("chat.agent"));
      const head = m.kind === "second" ? `${t("chat.second.title")} · ${who}` : who;
      return [`## ${head}`, "", m.text, ""];
    }
    case "tool":
      return [`> _${m.kind}:_ ${m.text.split("\n")[0] ?? ""}`, ""];
    case "plan": {
      const items = parseJson<PlanItem[]>(m.detail);
      if (!Array.isArray(items) || !items.length) return [];
      return [
        `**${t("chat.plan.title")}**`,
        "",
        ...items.map((i) => `- [${i.status === "completed" ? "x" : " "}] ${i.text}`),
        "",
      ];
    }
    case "system":
      switch (m.kind) {
        case "handoff": // silent — never shown in the transcript
        case "turn": // empty holder of a tool-only turn's summary
        case "permission": // a card in the app, not part of the conversation
        case "foldertrust": // likewise (the folder's trust card)
          return [];
        case "switch": {
          const line = switchLine(m, t);
          return line ? [line, ""] : [];
        }
        case "error":
          return [...quote(m.text, t("chat.error.title")), ""];
        case "usagelimit":
          return [...quote(m.text, t("chat.export.limit")), ""];
        default:
          return m.text ? [...quote(m.text), ""] : [];
      }
    default:
      // reasoning rows stay collapsed in the app — not part of the export
      return [];
  }
}

export function sessionMarkdown(
  session: Pick<Session, "title" | "workdir" | "messages">,
  t: T,
  exportedAt: Date = new Date(),
): string {
  const lines = [
    `# ${session.title}`,
    "",
    `_${t("chat.export.meta", { date: exportedAt.toLocaleString(uiLocale()), dir: session.workdir })}_`,
    "",
  ];
  for (const m of session.messages) lines.push(...msgLines(m, t));
  return lines.join("\n");
}

/** default file name (no extension): letters and digits of any script
 *  survive — `\w` is ASCII-only even with /u, so "Giriş" became "Giri_" */
export function exportFileName(title: string): string {
  const safe = title.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "_");
  return Array.from(safe).slice(0, 60).join("") || "session";
}
