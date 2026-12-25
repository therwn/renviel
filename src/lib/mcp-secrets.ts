// MCP server env values live in the system keychain (src-tauri/src/mcp_secrets.rs):
// the settings the webview gets hold a reference in each value's place, and a
// value typed here goes to the keychain when Settings is saved. The webview
// never reads a stored value back: it shows the field as saved and lets the
// person type a new one.
import type { McpServer, Settings } from "../api";

/** mirrors mcp_secrets.rs `REF_PREFIX` + its 32-hex id check */
const REF = /^renviel-keychain:[0-9a-f]{32}$/;

/** a value kept in the system keychain (only its reference is here) */
export const isMcpSecretRef = (v: string): boolean => REF.test(v);

/** The arg that holds a secret: the retired directory entry for Postgres put
 *  the DSN, password included, in args (mcp-catalog.ts `RETIRED`). The
 *  backend keeps it in the keychain like an env value; mirrors
 *  mcp_secrets.rs `secret_arg`. */
export const mcpSecretArg = (s: McpServer): number | null =>
  s.name.trim() === "postgres" &&
  s.command.trim() === "npx" &&
  s.args.length >= 3 &&
  s.args[0] === "-y" &&
  s.args[1] === "@modelcontextprotocol/server-postgres"
    ? 2
    : null;

/** every keychain reference the servers' env values and args hold, once each, sorted */
export const mcpSecretRefs = (servers: McpServer[]): string[] =>
  [...new Set(servers.flatMap((s) => [...Object.values(s.env), ...s.args]).filter(isMcpSecretRef))].sort();

/** a value typed in this window is still in the servers' list: the backend
 *  puts it in the keychain when it saves them (what it stashes: every
 *  non-empty env value, and the one secret arg) */
export const typedMcpValue = (servers: McpServer[]): boolean =>
  servers.some((s) => {
    const arg = mcpSecretArg(s);
    return [...Object.values(s.env), ...(arg === null ? [] : [s.args[arg]])].some((v) => v !== "" && !isMcpSecretRef(v));
  });

/** an arg as a list shows it: a stored one as dots */
export const shownArg = (a: string): string => (isMcpSecretRef(a) ? "•••" : a);

/** What an env value's field shows: nothing for a stored value (its
 *  placeholder says it is saved), the text otherwise. */
export const envFieldText = (v: string): string => (isMcpSecretRef(v) ? "" : v);

/** The value after the person typed `text` into the field of a row that held
 *  `stored` (its keychain reference, if it had one): what they typed replaces
 *  it, and clearing the field brings the saved value back (a row is removed
 *  with its own button). */
export const envFieldValue = (text: string, stored: string | undefined): string =>
  text === "" && stored && isMcpSecretRef(stored) ? stored : text;

/** The server as an export file holds it: a stored value as its keychain
 *  reference (only an id, never the value), a value typed but not saved yet
 *  left out, the names kept. Imported on this computer the references find
 *  their items again; on another computer they name nothing and are cleared
 *  when Settings is saved (mcp_secrets.rs `stash_in`). */
export const mcpServerForExport = (s: McpServer): McpServer => {
  const secret = mcpSecretArg(s);
  return {
    ...s,
    args: s.args.map((a, i) => (i === secret && !isMcpSecretRef(a) ? "" : a)),
    env: Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, isMcpSecretRef(v) ? v : ""])),
  };
};

/** the settings as an export file holds them: no MCP env value, stored or typed */
export const settingsForExport = (s: Settings): Settings => ({
  ...s,
  mcp_servers: (s.mcp_servers ?? []).map(mcpServerForExport),
});

/** Imported servers merged with the ones staged now: a variable the file
 *  leaves empty keeps the value this computer holds for the same server and
 *  variable (an import must not throw a stored key away; its item would be
 *  deleted at Save). Anything the file does carry wins. */
export const keepOwnMcpValues = (imported: McpServer[], current: McpServer[]): McpServer[] =>
  imported.map((m) => {
    const own = current.find((c) => c.name === m.name);
    if (!own) return m;
    const keep = (v: string, mine: string | undefined) => (v === "" && mine !== undefined && isMcpSecretRef(mine) ? mine : v);
    return {
      ...m,
      args: m.args.map((a, i) => keep(a, own.args[i])),
      env: Object.fromEntries(Object.entries(m.env).map(([k, v]) => [k, keep(v, own.env[k])])),
    };
  });
