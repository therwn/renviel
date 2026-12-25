// The steps of Add account (SignInDialog): pure, so the way through them and
// the list of services are tested without a window.
import type { Provider, SignInService } from "../api";
import type { I18nKey } from "../i18n";

/** CLIs that hold accounts of other services: they get a list first */
export const HOSTS: Provider[] = ["opencode", "pi"];
export const isHost = (p: Provider) => HOSTS.includes(p);

/** the tiles, in the order they are shown, by the account's own name */
export const TILES: { provider: Provider; name: string; desc: I18nKey }[] = [
  { provider: "codex", name: "ChatGPT", desc: "signIn.tile.codex" },
  { provider: "claude", name: "Claude", desc: "signIn.tile.claude" },
  { provider: "copilot", name: "GitHub Copilot", desc: "signIn.tile.copilot" },
  { provider: "antigravity", name: "Google", desc: "signIn.tile.antigravity" },
  { provider: "grok", name: "Grok Build", desc: "signIn.tile.grok" },
  { provider: "opencode", name: "OpenCode", desc: "signIn.tile.host" },
  { provider: "pi", name: "Pi", desc: "signIn.tile.host" },
];
export const tileName = (p: Provider) => TILES.find((t) => t.provider === p)?.name ?? p;

/** whose page the browser shows */
export const PAGE_OF: Record<Provider, string> = {
  codex: "ChatGPT",
  claude: "Anthropic",
  copilot: "GitHub",
  antigravity: "Google",
  grok: "SpaceXSI",
  opencode: "OpenCode",
  pi: "Pi",
};
/** and Grok Build's since its 2.x: the sign-in is on Cursor's page
 *  (`grok_signs_in_through_cursor`) */
export const GROK2_PAGE = "Cursor";

export type Step =
  | { p: "pick" }
  /** what to know before it starts; for a host without its CLI too */
  | { p: "pre"; provider: Provider }
  | { p: "list"; provider: Provider }
  | { p: "ask"; provider: Provider; service: SignInService }
  | { p: "key"; provider: Provider; service: SignInService }
  | { p: "install"; provider: Provider }
  | { p: "web"; provider: Provider; service?: SignInService }
  | { p: "terminal"; provider: Provider }
  | { p: "fail"; provider: Provider; service?: SignInService }
  | { p: "done"; provider: Provider; service?: SignInService };

/** where the window opens: at the choice, or at what was chosen */
export const firstStep = (p?: Provider): Step => (p ? { p: isHost(p) ? "list" : "pre", provider: p } : { p: "pick" });

/** Where Back goes; null = there is nothing before it (`fixed`: the window was
 *  opened for one account, so there is no choosing another). */
export function before(s: Step, fixed: boolean): Step | null {
  const start: Step | null = fixed ? null : { p: "pick" };
  switch (s.p) {
    case "pick":
    case "done":
      return null;
    case "pre":
    case "list":
      return start;
    case "ask":
    case "key":
      return { p: "list", provider: s.provider };
    case "web":
    case "fail":
      if (s.service) return { p: "ask", provider: s.provider, service: s.service };
      return { p: "pre", provider: s.provider };
    case "terminal":
      return { p: isHost(s.provider) ? "list" : "pre", provider: s.provider };
    case "install":
      return { p: "pre", provider: s.provider };
  }
}

/** the steps that wait for something outside the window: a click beside it
 *  must not end them */
export const waits = (s: Step) => s.p === "web" || s.p === "terminal" || s.p === "install";

/* ── the services of OpenCode and Pi ── */

/** names people know, by service id: the CLIs' lists say "OpenAI" for a
 *  ChatGPT plan and "OpenCode" for its Zen keys */
export const WEB_NAMES: Record<string, string> = { openai: "ChatGPT", "openai-codex": "ChatGPT", xai: "Grok" };
export const KEY_NAMES: Record<string, string> = { opencode: "OpenCode Zen", google: "Google Gemini", xai: "xAI" };
const WEB_DESC: Record<string, I18nKey> = {
  openai: "signIn.svc.chatgpt",
  "openai-codex": "signIn.svc.chatgpt",
  "github-copilot": "signIn.svc.copilot",
  xai: "signIn.svc.grok",
};
/** whose page a service's sign-in is on, where the name doesn't say it */
const WEB_PAGES: Record<string, string> = { "github-copilot": "GitHub", xai: "SpaceXSI" };
export const pageOf = (id: string, name: string) => WEB_PAGES[id] ?? name;
/** the services that give a short code first (service_login.rs) */
const WITH_CODE: Record<string, string[]> = { opencode: ["github-copilot", "xai"], pi: ["github-copilot", "xai", "kimi-coding", "meta"] };
export const showsCode = (host: Provider, id: string) => !!WITH_CODE[host]?.includes(id);
/** a mark the app has already */
const MARKS: Record<string, Provider> = { openai: "codex", "openai-codex": "codex", "github-copilot": "copilot", xai: "grok" };
/** where each one makes its keys (every address checked, 2026-12-24) */
const KEY_PAGES: Record<string, string> = {
  anthropic: "https://platform.claude.com/settings/keys",
  cerebras: "https://cloud.cerebras.ai",
  deepseek: "https://platform.deepseek.com/api_keys",
  "fireworks-ai": "https://app.fireworks.ai/settings/users/api-keys",
  fireworks: "https://app.fireworks.ai/settings/users/api-keys",
  google: "https://aistudio.google.com/apikey",
  groq: "https://console.groq.com/keys",
  huggingface: "https://huggingface.co/settings/tokens",
  mistral: "https://console.mistral.ai/api-keys",
  moonshotai: "https://platform.moonshot.ai/console/api-keys",
  nvidia: "https://build.nvidia.com/settings/api-keys",
  openai: "https://platform.openai.com/api-keys",
  opencode: "https://opencode.ai/auth",
  "opencode-go": "https://opencode.ai/auth",
  openrouter: "https://openrouter.ai/settings/keys",
  together: "https://api.together.ai/settings/api-keys",
  togetherai: "https://api.together.ai/settings/api-keys",
  xai: "https://console.x.ai",
  zai: "https://z.ai/manage-apikey/apikey-list",
  "zai-coding-plan": "https://z.ai/manage-apikey/apikey-list",
};
/** the keys most people come with, first; the rest by name */
const COMMON = ["opencode", "opencode-go", "openrouter", "deepseek", "zai-coding-plan", "zai", "google", "anthropic", "openai", "mistral", "moonshotai", "groq"];
const WEB_FIRST = ["openai", "openai-codex", "github-copilot", "xai"];

/* ── what outlives the window ── */

/** how long a sign-in in a terminal is looked for after its window closed */
const TERMINAL_MS = 15 * 60_000;
let terminalAt = -Infinity;
export const terminalOpened = (now = Date.now()) => void (terminalAt = now);
export const terminalMayEnd = (now = Date.now()) => now - terminalAt < TERMINAL_MS;

/** the account made for the sign-in that is open: quitting the app leaves it
 *  behind with nothing in it, and the next launch clears it away */
const MADE = "renviel-sign-in-made";
export const rememberMade = (id: string) => {
  try {
    localStorage.setItem(MADE, id);
  } catch {}
};
/** it stays, or it is gone (`id`: only when it is still that one) */
export const forgetMade = (id?: string) => {
  try {
    if (!id || localStorage.getItem(MADE) === id) localStorage.removeItem(MADE);
  } catch {}
};
/** that account, when nothing ever came of it */
export function leftBehind(profiles: { id: string; account_hint?: string | null; endpoint?: unknown }[], sessions: { profile_id: string }[]): string | null {
  let id: string | null = null;
  try {
    id = localStorage.getItem(MADE);
  } catch {}
  const p = id ? profiles.find((x) => x.id === id) : undefined;
  return p && !p.account_hint && !p.endpoint && !sessions.some((s) => s.profile_id === p.id) ? p.id : null;
}

export interface ServiceRow {
  service: SignInService;
  /** how this row signs in */
  way: "web" | "key";
  name: string;
  desc?: I18nKey;
  mark?: Provider;
}

const rank = (order: string[], id: string) => (order.indexOf(id) + 1 || order.length + 1);
const byRank = (order: string[]) => (a: ServiceRow, b: ServiceRow) =>
  rank(order, a.service.id) - rank(order, b.service.id) || a.name.localeCompare(b.name, "en", { sensitivity: "base" });

/** one row per way in: a service with a page and a key is in both lists */
export function serviceRows(list: SignInService[]): { web: ServiceRow[]; key: ServiceRow[] } {
  const web = list
    .filter((s) => s.web)
    .map((s): ServiceRow => ({ service: s, way: "web", name: WEB_NAMES[s.id] ?? s.name, desc: s.has === "web" ? "signIn.connected" : WEB_DESC[s.id], mark: MARKS[s.id] }));
  const key = list
    .filter((s) => s.key)
    .map((s): ServiceRow => ({ service: s, way: "key", name: KEY_NAMES[s.id] ?? s.name, desc: s.has === "key" ? "signIn.connected" : s.plan ? "signIn.svc.plan" : undefined }));
  return { web: web.sort(byRank(WEB_FIRST)), key: key.sort(byRank(COMMON)) };
}

export const keyPage = (id: string): string | undefined => KEY_PAGES[id];

/** "İ", "I", "ı" and "i" are one letter to someone looking for a name */
const fold = (s: string) => s.replace(/[İIı]/g, "i").toLowerCase().replace(/[\s.\-_]+/g, "");

export function findRows(rows: ServiceRow[], q: string): ServiceRow[] {
  const want = fold(q);
  return want ? rows.filter((r) => fold(r.name).includes(want) || fold(r.service.id).includes(want)) : rows;
}
