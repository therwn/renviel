// How a provider account is named on screen, one rule for every place that
// shows one (the sidebar, Customize, the session's blocks, the chat header,
// pickers, the island, notifications): a name the person gave as it is, an
// auto-named account ("Claude", "Claude 2") by its sign-in (the email). The
// sign-in then goes on a second line or into a tooltip where there is room.
// Two auto-named accounts of one provider can share a sign-in (a personal and
// a Team workspace on one email: `account_identity` = email + workspace), so
// every helper that says more than the name takes the list the account is
// shown among and, for such twins, adds the label ("Anthropic 2") instead.
import type { Provider } from "../api";
import type { I18nKey } from "../i18n";
import { PROVIDERS, providerName } from "../providers";
import { WEB_NAMES, KEY_NAMES } from "./sign-in";

export type Named = { id?: string; provider: Provider; label: string; account_hint?: string | null; auth_kind?: string | null };
/** the accounts shown alongside (a picker's rows, every profile) */
type Among = readonly Named[] | null | undefined;

/** the backend's placeholders for a sign-in that names nobody (Google's: the
 *  token is never read for an email) */
const NO_NAME = ["logged in", "Google account"];

/** the services an OpenCode account holds as people know them: its hint is
 *  their raw ids ("openai, zai"). A ChatGPT plan and an OpenAI key go by one
 *  id; it is the plan only where the account's one sign-in in the browser must
 *  be it: a key called a plan would hide what it costs */
function openCodeNames(hint: string, kind?: string | null): string {
  const ids = hint.split(",").map((x) => x.trim());
  const web = ids.filter((id) => WEB_NAMES[id]);
  const plan = kind === "oauth" && web.length === 1 && ids.every((id) => web.includes(id) || KEY_ONLY.includes(id));
  return ids.map((id) => (plan && WEB_NAMES[id]) || KEY_NAMES[id] || HINT_NAMES[id] || id).join(", ");
}
/** services OpenCode takes a key for, never a sign-in */
const KEY_ONLY = ["opencode", "opencode-go", "google", "anthropic", "openrouter", "deepseek", "mistral", "moonshotai", "groq", "zai", "zai-coding-plan"];
const HINT_NAMES: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  "github-copilot": "GitHub Copilot",
  "opencode-go": "OpenCode Go",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  mistral: "Mistral",
  moonshotai: "Moonshot AI",
  groq: "Groq",
  zai: "Z.ai",
  "zai-coding-plan": "Z.AI Coding Plan",
};

/** the label Renviel gave the account itself, not one the person typed:
 *  the provider's group ("Anthropic", "Anthropic 2", `autoProfileLabel`) or,
 *  from older builds, its name ("Claude") or a name the provider had then
 *  ("xAI") */
export function isAutoLabel(p: Pick<Named, "provider" | "label">): boolean {
  const spec = PROVIDERS.find((x) => x.id === p.provider);
  if (!spec) return false;
  return [spec.group, spec.name, ...(spec.formerly ?? [])].some(
    (base) => !!base && (p.label === base || (p.label.startsWith(`${base} `) && /^\d+$/.test(p.label.slice(base.length + 1))))
  );
}

/** the sign-in the account names (an email, a host), or null when there is
 *  none or only the "logged in" placeholder */
export function accountSignIn(p: Pick<Named, "account_hint" | "auth_kind"> & { provider?: Provider }): string | null {
  const hint = p.account_hint?.trim();
  if (!hint || NO_NAME.includes(hint)) return null;
  return p.provider === "opencode" ? openCodeNames(hint, p.auth_kind) : hint;
}

/** what stands for the sign-in where one has to be said: itself, or that there is one */
export function signInText(p: Named, t: (key: I18nKey) => string): string {
  return accountSignIn(p) ?? t(p.provider === "antigravity" ? "signIn.tile.antigravity" : "signIn.connected");
}

/** the account's name everywhere: a given name as it is, an auto-named one by
 *  its sign-in */
export function accountName(p: Named): string {
  const signIn = accountSignIn(p);
  return isAutoLabel(p) && signIn ? signIn : p.label;
}

/** another account of the provider in `all` would show under the same name
 *  (two auto-named accounts with one sign-in) */
export function hasTwin(p: Named, all?: Among): boolean {
  if (!all || !isAutoLabel(p)) return false;
  const name = accountName(p);
  return all.some(
    (o) => o !== p && !(p.id != null && o.id === p.id) && o.provider === p.provider && accountName(o) === name
  );
}

/** what goes under the name (or in its tooltip): the sign-in, when the name
 *  isn't it already, else the label of an account that has a twin in `all` */
export function accountDetail(p: Named, all?: Among): string | null {
  const signIn = accountSignIn(p);
  if (signIn && signIn !== accountName(p)) return signIn;
  return hasTwin(p, all) ? p.label : null;
}

/** name and what goes under it on one line, for a list item with no room
 *  for two: "Work · me@work.dev", "me@work.dev", "me@x.dev · Anthropic 2" */
export function accountLine(p: Named, all?: Among): string {
  const detail = accountDetail(p, all);
  return detail ? `${accountName(p)} · ${detail}` : accountName(p);
}

/** the name alone where it fits only one short line (the island, a list
 *  of names), with the label only for a twin: "Work",
 *  "me@x.dev", "me@x.dev · Anthropic 2" */
export function uniqueAccountName(p: Named, all?: Among): string {
  return hasTwin(p, all) ? `${accountName(p)} · ${p.label}` : accountName(p);
}

/** with the provider in front, where no mark shows it (a notification, a tab,
 *  a reviewer's byline): "Claude · Work", "Claude · me@x.dev", "Claude" */
export function providerAccountName(p: Named, all?: Among): string {
  const provider = providerName(p.provider);
  const name = uniqueAccountName(p, all);
  return name && name !== provider ? `${provider} · ${name}` : provider;
}

/** the small line beside or under the name where a mark shows the provider
 *  too: the provider and what the name doesn't already say
 *  ("Codex · me@work.dev", "Claude · Anthropic 2", "Codex") */
export function accountCaption(p: Named, all?: Among): string {
  const detail = accountDetail(p, all);
  return detail ? `${providerName(p.provider)} · ${detail}` : providerName(p.provider);
}

/** the name of the account a stored message was written by: messages keep
 *  the provider and the label the account had then, so the account still
 *  holding that label is named the way it is everywhere else; a gone or
 *  renamed account keeps the stored label */
export function stampedAccountName(
  m: { provider?: Provider | null; profile_label?: string | null },
  all: Among
): string | null {
  if (!m.profile_label) return null;
  const hits = (all ?? []).filter((p) => p.provider === m.provider && p.label === m.profile_label);
  return hits.length === 1 ? uniqueAccountName(hits[0], all) : m.profile_label;
}
