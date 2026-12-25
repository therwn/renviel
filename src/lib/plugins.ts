// The plugin directory (Customize → Plugins): the curated catalog
// (src/plugins-catalog.json) and the pure rules the page applies to it. Every
// install, list and removal is the account's own CLI (plugins.rs), by catalog
// id or by the CLI's own `name@marketplace` id.
import catalog from "../plugins-catalog.json";
import type { InstalledPlugin, Profile, Provider } from "../api";
import { foldCase, foldIncludes } from "./search";

export type PluginCli = "claude" | "codex";
export type PluginCategory = "workflow" | "review" | "code" | "connect" | "design" | "security" | "learn";
/** what a plugin brings: hooks and MCP servers run programs on their own */
export type PluginPart = "commands" | "agents" | "skills" | "hooks" | "mcp" | "lsp" | "styles" | "apps";

export interface PluginMarket {
  /** the name its own manifest declares (the CLI's key) */
  name: string;
  /** other names the CLI may list it under (Codex's curated catalog is
   *  `openai-curated-remote` on a ChatGPT sign-in, `openai-api-curated` on a key) */
  aliases?: string[];
  cli: PluginCli;
  /** GitHub owner/repo of the marketplace */
  repo: string;
  /** who keeps it */
  label: string;
}

export interface CatalogPlugin {
  id: string;
  market: string;
  /** its name in the marketplace */
  name: string;
  title: string;
  category: PluginCategory;
  /** who made it */
  author: string;
  parts: PluginPart[];
  /** needs its own sign-in or key once installed */
  signin?: boolean;
  /** a program it starts that the computer must have (a language server, uv…) */
  requires?: string;
  featured?: boolean;
  /** its page (the folder in the marketplace, or its own repository) */
  url: string;
  en: string;
  tr: string;
}

export const PLUGINS: readonly CatalogPlugin[] = catalog.plugins as CatalogPlugin[];
export const PLUGIN_MARKETS: Record<string, PluginMarket> = catalog.markets as Record<string, PluginMarket>;
/** when the entries were last read against their marketplaces */
export const PLUGINS_CHECKED: string = catalog.checked;

export const PLUGIN_CATEGORIES: readonly PluginCategory[] = ["workflow", "review", "code", "connect", "design", "security", "learn"];
export const PLUGIN_CLIS: readonly PluginCli[] = ["claude", "codex"];
/** the CLIs' own names (the provider list says "Claude") */
export const PLUGIN_CLI_NAME: Record<PluginCli, string> = { claude: "Claude Code", codex: "Codex" };

export const pluginCli = (p: CatalogPlugin): PluginCli => PLUGIN_MARKETS[p.market].cli;
export const pluginDesc = (p: CatalogPlugin, lang: "en" | "tr") => (lang === "tr" ? p.tr : p.en);
/** its hooks run commands by themselves, its MCP or language servers start programs */
export const runsPrograms = (p: Pick<CatalogPlugin, "parts">) => p.parts.some((x) => x === "hooks" || x === "mcp" || x === "lsp");

/** The accounts with a plugin system: signed-in Claude Code and Codex accounts
 *  (of one CLI when given). */
export function pluginAccounts(profiles: Profile[], cli?: PluginCli): Profile[] {
  return profiles.filter((p) => (cli ? p.provider === cli : PLUGIN_CLIS.includes(p.provider as PluginCli)) && !!p.account_hint);
}

/** Search over title, name, author and both descriptions; a category and a CLI narrow it. */
export function filterPlugins(list: readonly CatalogPlugin[], q: string, category: PluginCategory | "all", cli: PluginCli | "all"): CatalogPlugin[] {
  const needle = foldCase(q.trim());
  return list.filter(
    (p) =>
      (category === "all" || p.category === category) &&
      (cli === "all" || pluginCli(p) === cli) &&
      (!needle || [p.title, p.name, p.author, p.en, p.tr].some((h) => foldIncludes(h, needle)))
  );
}

/** The CLI id an entry goes by in its marketplace's own name (an account may
 *  list it under an alias: `matchesEntry`). */
export const pluginId = (p: CatalogPlugin) => `${p.name}@${PLUGIN_MARKETS[p.market].name}`;

/** Every name the entry's marketplace may be listed under. */
export const marketNames = (p: CatalogPlugin): string[] => {
  const m = PLUGIN_MARKETS[p.market];
  return [m.name, ...(m.aliases ?? [])];
};

/** Whether an installed plugin is the catalog entry. */
export const matchesEntry = (x: InstalledPlugin, p: CatalogPlugin) =>
  x.catalog_id === p.id || (x.name === p.name && marketNames(p).includes(x.marketplace));

/** Which accounts hold the entry, by the lists their CLIs gave. */
export function pluginHolders(p: CatalogPlugin, installed: Record<string, InstalledPlugin[] | undefined>): string[] {
  return Object.entries(installed)
    .filter(([, list]) => list?.some((x) => matchesEntry(x, p)))
    .map(([pid]) => pid);
}

/** The catalog entry an installed plugin is. */
export const catalogEntry = (x: InstalledPlugin): CatalogPlugin | undefined =>
  (x.catalog_id ? PLUGINS.find((p) => p.id === x.catalog_id) : undefined) ?? PLUGINS.find((p) => matchesEntry(x, p));

/** "plugin:failed:<the CLI's words>" → the locale key of its explanation and
 *  the CLI's own words, when it gave some. */
export function pluginError(err: unknown): { key: string; detail: string } {
  const text = String(err).replace(/^Error:\s*/, "");
  const [, code = "", ...rest] = text.split(":");
  const detail = rest.join(":").trim();
  switch (code) {
    case "failed":
      return { key: "custom.plugins.err.failed", detail };
    case "timeout":
      return { key: "custom.plugins.err.timeout", detail: "" };
    case "git":
      return { key: "custom.plugins.err.git", detail: "" };
    case "command":
      return { key: "custom.plugins.err.command", detail: "" };
    case "cli-missing":
      return { key: "custom.plugins.err.cliMissing", detail: "" };
    case "unsupported":
    case "wrong-cli":
      return { key: "custom.plugins.err.wrongCli", detail: "" };
    case "managed":
      return { key: "custom.plugins.err.managed", detail: "" };
    case "not-listed":
      return { key: "custom.plugins.err.notListed", detail: "" };
    case "not-in-catalog":
      return { key: "custom.plugins.err.notInCatalog", detail: "" };
    default:
      return { key: "custom.plugins.err.other", detail: text.startsWith("plugin:") ? "" : text };
  }
}

/** The plugins that need the one being removed (`plugin:required-by:<names>`,
 *  plugins.rs): the removal waits for a yes. Null for any other answer. */
export function requiredBy(err: unknown): string | null {
  const m = /^(?:Error:\s*)?plugin:required-by:(.+)$/s.exec(String(err));
  return m ? m[1].trim() : null;
}

/** The providers a plugin entry's CLI is (for the logo). */
export const cliProvider = (cli: PluginCli): Provider => cli;
