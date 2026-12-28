import type { McpServer, Profile } from "../api";
import { MCP_CATALOG, type McpEntry } from "../mcp-catalog";

// Which accounts an MCP server reaches, and what the + menu (components/McpMenu.tsx)
// says about one: ready to use, off, or missing something it can't run without.

/** the server is on for this account; mirrors model.rs `McpServer::applies_to` */
export const reaches = (s: Pick<McpServer, "profiles" | "off">, id: string): boolean =>
  (!s.profiles?.length || s.profiles.includes(id)) && !s.off?.includes(id);

/** the server switched on or off for one account; the others keep what they had.
 *  A list of accounts stays a list (off takes the account out), but the last one
 *  goes to `off`: an empty list would mean every account. */
export function setReach(s: McpServer, id: string, on: boolean): McpServer {
  const profiles = s.profiles ?? [];
  const rest = profiles.filter((p) => p !== id);
  const off = (s.off ?? []).filter((p) => p !== id);
  if (on) return { ...s, profiles: profiles.length ? [...rest, id] : [], off };
  return rest.length ? { ...s, profiles: rest, off } : { ...s, off: [...off, id] };
}

/** the directory's entry a server was added from */
export const mcpEntryOf = (s: Pick<McpServer, "name">): McpEntry | undefined => MCP_CATALOG.find((e) => e.id === s.name);

/** The servers the + menu offers before anything is added, in this order. Picked
 *  by hand (well known, one row each), not from anybody's use: Renviel doesn't
 *  measure it. */
export const READY_MCP = ["playwright", "context7", "notion", "linear", "github", "figma"];

/** what the menu lists under the person's own servers: the ready ones that aren't
 *  added, or with a search the whole directory's matches */
export function mcpOffers(installed: readonly Pick<McpServer, "name">[], query: string): McpEntry[] {
  const have = new Set(installed.map((s) => s.name));
  const q = query.trim().toLowerCase();
  if (!q) return READY_MCP.filter((id) => !have.has(id)).flatMap((id) => MCP_CATALOG.find((e) => e.id === id) ?? []);
  const free = MCP_CATALOG.filter((e) => !have.has(e.id));
  // a name first, then what the server is for ("docs", "browser")
  const named = free.filter((e) => e.name.toLowerCase().includes(q));
  return [...named, ...free.filter((e) => !named.includes(e) && e.desc.toLowerCase().includes(q))];
}

/** what adding it takes: a field to fill in (its card in Customize opens), a
 *  sign-in in the browser on first use, or nothing */
export function mcpNeeds(e: McpEntry): "key" | "setup" | "signin" | null {
  const required = (e.setup ?? []).filter((f) => f.required);
  if (required.length) return required.some((f) => f.secret) ? "key" : "setup";
  return e.args.includes("mcp-remote") && !e.noSignIn ? "signin" : null;
}

/** The key the directory requires for this server is empty, and nothing else was
 *  filled in that could stand for it (Slack takes other tokens too). Such a server
 *  is never started; mirrors model.rs `McpServer::lacks_key`. */
export function mcpLacksKey(s: McpServer): boolean {
  const entry = mcpEntryOf(s);
  const need = entry?.setup?.find((f) => f.kind === "env" && f.required)?.key;
  if (!entry || !need || entry.command !== s.command.trim() || s.env[need] === undefined || s.env[need].trim()) return false;
  return Object.entries(s.env).every(([k, v]) => !v.trim() || v === entry.env[k]);
}

/** the server can't work as it is: a key its directory entry requires is empty, or
 *  a value isn't in this computer's keychain (`lost`). An empty value nobody
 *  requires says nothing: the person may have left it out on purpose. */
export function mcpKeyMissing(s: McpServer, lost: ReadonlySet<string>): boolean {
  if ([...Object.values(s.env), ...s.args].some((v) => lost.has(v))) return true;
  return mcpLacksKey(s);
}

/** values left empty that nobody called optional, by name */
export function mcpEmptyValues(s: McpServer): string[] {
  const optional = (k: string) => !!mcpEntryOf(s)?.setup?.some((f) => f.key === k && !f.required);
  return Object.keys(s.env).filter((k) => !s.env[k].trim() && !optional(k));
}

/** the accounts Settings → MCP shows as picked; null = every account */
export function pickedAccounts(s: Pick<McpServer, "profiles" | "off">, accounts: readonly Pick<Profile, "id">[]): string[] | null {
  if (!s.profiles?.length && !accounts.some((a) => s.off?.includes(a.id))) return null;
  return accounts.filter((a) => reaches(s, a.id)).map((a) => a.id);
}
