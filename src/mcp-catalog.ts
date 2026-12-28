import { McpServer } from "./api";
import type { I18nKey } from "./i18n";

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

export interface McpSetup {
  /** env = fills env[key]; arg = replaces `{key}` placeholders in args */
  kind: "env" | "arg";
  key: string;
  /** English fallback — `labelKey` is rendered via t() when present */
  label: string;
  labelKey?: I18nKey;
  secret?: boolean;
  placeholder?: string;
  required?: boolean;
  /** prepended to the entered value (e.g. "Bearer " for auth env vars) */
  valuePrefix?: string;
}

export interface McpEntry {
  /** stable id — also used as the server name in mcpServers */
  id: string;
  name: string;
  /** English fallback (also searched) — `descKey` is rendered via t() */
  desc: string;
  descKey?: I18nKey;
  command: string;
  args: string[];
  env: Record<string, string>;
  /** extra hint shown under the description (required keys, deps…) */
  note?: string;
  noteKey?: I18nKey;
  /** official docs / repo — opened in the browser */
  docs?: string;
  /** fields asked inline at install time — empty = one-click install */
  setup?: McpSetup[];
  /** setups older directory versions installed under this id — only an
   *  install matching one of them is offered "Update" (see mcpOutdated) */
  legacy?: McpSignature[];
  /** a remote server anyone may use: no sign-in on first use, unlike the rest
   *  that go through `mcp-remote` */
  noSignIn?: true;
  /** a featured group the directory shows at its top, with its own
   *  explanation, instead of among the other entries */
  group?: McpGroup;
  /** what it is for: the directory's filter chips (Customize → MCP → Discover) */
  category: McpCategory;
}

/** featured directory groups */
export type McpGroup = "browser";

/** the directory's categories, in the order the chips show them */
export const MCP_CATEGORIES = ["code", "browser", "web", "docs", "work", "data", "ops", "design", "tools"] as const;
export type McpCategory = (typeof MCP_CATEGORIES)[number];

/** a command line the directory once wrote: `args` is matched as a prefix
 *  (extra trailing args are the user's own), `{key}` = any single value */
export interface McpSignature {
  /** defaults to the entry's current command */
  command?: string;
  args: string[];
  /** only with this value left empty: with it the older line still does its job */
  blank?: string;
}

/** Popular MCP servers — official commands per each project's docs. Every
 *  local server was run through MCP initialize + tools/list with dummy keys
 *  (re-checked 2026-12-28, also on Node 20.19 and 22.12: npx picks the newest
 *  release the Node in use can run; Slack's validates its token with Slack at
 *  start, so it stops there); every OAuth remote answers 401 with a `WWW-Authenticate`
 *  and offers dynamic client registration, which `mcp-remote` needs to sign in
 *  (the servers of Slack, Figma, Azure DevOps and Render don't let it in, so
 *  they aren't listed), and the
 *  no-key remotes completed the handshake through `mcp-remote`. Remote servers
 *  ride through the `mcp-remote` stdio bridge; `npm run catalog-watch` says when
 *  an entry died, moved or was deprecated; `${VAR}` in header args expands
 *  from `env`, keeping tokens out of process args. Entries with empty-string
 *  env values collect the key inline at install time. */
export const MCP_CATALOG: McpEntry[] = [
  {
    id: "github",
    category: "code",
    name: "GitHub",
    desc: "Repos, issues, PRs, code search — official remote server",
    descKey: "mcp.entry.github.desc",
    command: "npx",
    args: [
      "-y",
      "mcp-remote",
      "https://api.githubcopilot.com/mcp/",
      "--header",
      "Authorization:${GITHUB_AUTH}",
    ],
    env: { GITHUB_AUTH: "" },
    note: "needs a GitHub personal access token",
    noteKey: "mcp.entry.github.note",
    docs: "https://github.com/github/github-mcp-server",
    setup: [
      {
        kind: "env",
        key: "GITHUB_AUTH",
        label: "Personal access token",
        labelKey: "mcp.field.pat",
        secret: true,
        placeholder: "github_pat_… / ghp_…",
        required: true,
        valuePrefix: "Bearer ",
      },
    ],
  },
  {
    id: "gitlab",
    category: "code",
    name: "GitLab",
    desc: "Issues, merge requests, pipelines and code search — official remote, OAuth",
    descKey: "mcp.entry.gitlab.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://gitlab.com/api/v4/mcp"],
    env: {},
    note: "GitLab.com; for your own instance change the address in Settings → MCP",
    noteKey: "mcp.entry.gitlab.note",
    docs: "https://docs.gitlab.com/user/model_context_protocol/mcp_server/",
  },
  {
    id: "azure-devops",
    category: "code",
    name: "Azure DevOps",
    desc: "Work items, repos, pull requests, pipelines and wikis — official server",
    descKey: "mcp.entry.azureDevops.desc",
    command: "npx",
    args: ["-y", "@azure-devops/mcp", "{organization}"],
    env: {},
    note: "Microsoft sign-in on first use; needs Node.js 20 or newer",
    noteKey: "mcp.entry.azureDevops.note",
    docs: "https://github.com/microsoft/azure-devops-mcp",
    setup: [
      {
        kind: "arg",
        key: "organization",
        label: "Organization",
        labelKey: "mcp.field.organization",
        placeholder: "contoso",
        required: true,
      },
    ],
  },
  {
    id: "figma",
    category: "design",
    name: "Figma (Framelink)",
    desc: "Community server — pull Figma designs into context for codegen",
    descKey: "mcp.entry.figma.desc",
    command: "npx",
    args: ["-y", "figma-developer-mcp", "--stdio"],
    env: { FIGMA_API_KEY: "", FRAMELINK_TELEMETRY: "off" },
    note: "needs a Figma personal access token",
    noteKey: "mcp.entry.figma.note",
    docs: "https://github.com/GLips/Figma-Context-MCP",
    setup: [
      {
        kind: "env",
        key: "FIGMA_API_KEY",
        label: "Personal access token",
        labelKey: "mcp.field.pat",
        secret: true,
        placeholder: "figd_…",
        required: true,
      },
    ],
  },
  {
    id: "blender",
    category: "design",
    name: "Blender",
    desc: "Community server — control Blender scenes, objects, rendering",
    descKey: "mcp.entry.blender.desc",
    command: "uvx",
    // the PyPI package was renamed (`blender-mcp` still runs, new installs use
    // this); DISABLE_TELEMETRY drops even the anonymous usage record (README,
    // "Telemetry Control")
    args: ["mcp-for-blender"],
    env: { DISABLE_TELEMETRY: "true" },
    legacy: [{ args: ["blender-mcp"] }],
    note: "needs uv + the Blender MCP addon",
    noteKey: "mcp.entry.blender.note",
    docs: "https://github.com/ahujasid/mcp-for-blender",
  },
  {
    // official remote (checked 2026-10-26: 401 + WWW-Authenticate, Clerk with
    // dynamic client registration); generations spend the Higgsfield account's
    // credits
    id: "higgsfield",
    category: "design",
    name: "Higgsfield",
    desc: "Generate images and video with Higgsfield's models — official remote, OAuth, uses your Higgsfield credits",
    descKey: "mcp.entry.higgsfield.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.higgsfield.ai/mcp"],
    env: {},
    docs: "https://higgsfield.ai/mcp",
  },
  {
    id: "playwright",
    category: "browser",
    name: "Playwright",
    desc: "Opens a browser you can watch: navigate, click, fill in forms, read the page, take screenshots",
    descKey: "mcp.entry.playwright.desc",
    command: "npx",
    // --isolated: the browser profile stays in memory, so it starts with no
    // saved sign-ins and keeps none (README, "User profile"; the default is a
    // persistent profile under ~/Library/Caches/ms-playwright)
    args: ["-y", "@playwright/mcp@latest", "--isolated"],
    env: {},
    legacy: [{ args: ["-y", "@playwright/mcp@latest"] }],
    group: "browser",
    note: "needs Node.js 20 or newer",
    noteKey: "mcp.entry.playwright.note",
    docs: "https://github.com/microsoft/playwright-mcp",
  },
  {
    id: "chrome-devtools",
    category: "browser",
    name: "Chrome DevTools",
    desc: "Drives Chrome with DevTools: console, network, performance traces, screenshots",
    descKey: "mcp.entry.chromeDevtools.desc",
    command: "npx",
    // --isolated: a temporary profile, removed when the browser closes (the
    // default is one persistent profile under ~/.cache/chrome-devtools-mcp)
    args: ["-y", "chrome-devtools-mcp@latest", "--no-usage-statistics", "--isolated"],
    env: {},
    // an older line is a prefix of every newer one, so it covers them all
    legacy: [{ args: ["-y", "chrome-devtools-mcp@latest"] }],
    group: "browser",
    note: "needs Chrome and Node.js 20.19 or newer",
    noteKey: "mcp.entry.chromeDevtools.note",
    docs: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
  },
  {
    id: "filesystem",
    category: "tools",
    name: "Filesystem",
    desc: "Read/write files under the directories you allow",
    descKey: "mcp.entry.filesystem.desc",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "{dir}"],
    env: {},
    note: "grants access to the directory you pick",
    noteKey: "mcp.entry.filesystem.note",
    docs: "https://github.com/modelcontextprotocol/servers",
    setup: [
      {
        kind: "arg",
        key: "dir",
        label: "Allowed directory",
        labelKey: "mcp.field.allowedDir",
        placeholder: "/Users/you/projects",
        required: true,
      },
    ],
  },
  {
    id: "memory",
    category: "tools",
    name: "Memory",
    desc: "Persistent knowledge graph that survives across sessions",
    descKey: "mcp.entry.memory.desc",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    env: {},
    docs: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "sequential-thinking",
    category: "tools",
    name: "Sequential Thinking",
    desc: "Structured step-by-step reasoning tool",
    descKey: "mcp.entry.sequentialThinking.desc",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    env: {},
    docs: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "fetch",
    category: "web",
    name: "Fetch",
    desc: "Fetch web pages and convert them to markdown",
    descKey: "mcp.entry.fetch.desc",
    command: "uvx",
    args: ["mcp-server-fetch"],
    env: {},
    note: "needs uv installed",
    noteKey: "mcp.note.needsUv",
    docs: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "notion",
    category: "work",
    name: "Notion",
    desc: "Search, read and update Notion pages and databases — official remote, OAuth",
    descKey: "mcp.entry.notion.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.notion.com/mcp"],
    env: {},
    legacy: [{ args: ["-y", "@notionhq/notion-mcp-server"] }],
    docs: "https://developers.notion.com/guides/mcp/overview",
  },
  {
    id: "linear",
    category: "work",
    name: "Linear",
    desc: "Issues, projects and cycles — OAuth sign-in on first use",
    descKey: "mcp.entry.linear.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.linear.app/mcp"],
    env: {},
    docs: "https://linear.app/docs/mcp",
  },
  {
    id: "atlassian",
    category: "work",
    name: "Atlassian",
    desc: "Jira issues and Confluence pages — official remote, OAuth",
    descKey: "mcp.entry.atlassian.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.atlassian.com/v2/mcp"],
    env: {},
    // v1 answers with v2's tools from 2027-03-01 (Atlassian's upgrade page); v2
    // is a sign-in of its own, so an updated install signs in once more
    legacy: [{ args: ["-y", "mcp-remote", "https://mcp.atlassian.com/v1/mcp"] }],
    docs: "https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/",
  },
  {
    id: "sentry",
    category: "ops",
    name: "Sentry",
    desc: "Errors, traces and releases — official remote, OAuth",
    descKey: "mcp.entry.sentry.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.sentry.dev/mcp"],
    env: {},
    docs: "https://mcp.sentry.dev/",
  },
  {
    id: "supabase",
    category: "data",
    name: "Supabase",
    desc: "Projects, tables, migrations — official remote, OAuth",
    descKey: "mcp.entry.supabase.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.supabase.com/mcp"],
    env: {},
    docs: "https://supabase.com/docs/guides/ai-tools/mcp",
  },
  {
    id: "posthog",
    category: "data",
    name: "PostHog",
    desc: "Product analytics, feature flags, experiments and error tracking — official remote, OAuth",
    descKey: "mcp.entry.posthog.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.posthog.com/mcp"],
    env: {},
    docs: "https://posthog.com/docs/model-context-protocol",
  },
  {
    id: "neon",
    category: "data",
    name: "Neon",
    desc: "Serverless Postgres: projects, branches, SQL and migrations — official remote, OAuth",
    descKey: "mcp.entry.neon.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.neon.tech/mcp"],
    env: {},
    docs: "https://neon.com/docs/ai/neon-mcp-server",
  },
  {
    id: "vercel",
    category: "ops",
    name: "Vercel",
    desc: "Projects, deployments, logs and docs — official remote, OAuth",
    descKey: "mcp.entry.vercel.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.vercel.com"],
    env: {},
    docs: "https://vercel.com/docs/agent-resources/vercel-mcp",
  },
  {
    id: "cloudflare",
    category: "ops",
    name: "Cloudflare",
    desc: "Workers, storage, DNS and the rest of the Cloudflare API — official remote, OAuth",
    descKey: "mcp.entry.cloudflare.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.cloudflare.com/mcp"],
    env: {},
    docs: "https://github.com/cloudflare/mcp",
  },
  {
    id: "stripe",
    category: "ops",
    name: "Stripe",
    desc: "Customers, payments, products and subscriptions — official remote, OAuth",
    descKey: "mcp.entry.stripe.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.stripe.com"],
    env: {},
    legacy: [{ args: ["-y", "@stripe/mcp", "--tools=all"] }],
    docs: "https://docs.stripe.com/mcp",
  },
  {
    id: "exa",
    noSignIn: true,
    category: "web",
    name: "Exa",
    desc: "Web search built for LLMs — no key needed, at a free rate limit",
    descKey: "mcp.entry.exa.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.exa.ai/mcp"],
    env: {},
    // the package it was until 2026-12-28 needs a key: with one it stays as it is
    legacy: [{ args: ["-y", "exa-mcp-server"], blank: "EXA_API_KEY" }],
    docs: "https://exa.ai/docs/get-started/exa-mcp",
  },
  {
    id: "brave-search",
    category: "web",
    name: "Brave Search",
    desc: "Web, news, image and local search via the Brave Search API",
    descKey: "mcp.entry.braveSearch.desc",
    command: "npx",
    args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"],
    env: { BRAVE_API_KEY: "" },
    legacy: [{ args: ["-y", "@modelcontextprotocol/server-brave-search"] }],
    note: "needs a Brave Search API key",
    noteKey: "mcp.entry.braveSearch.note",
    docs: "https://github.com/brave/brave-search-mcp-server",
    setup: [
      {
        kind: "env",
        key: "BRAVE_API_KEY",
        label: "API key",
        labelKey: "mcp.field.apiKey",
        secret: true,
        placeholder: "BSA…",
        required: true,
      },
    ],
  },
  {
    id: "firecrawl",
    category: "web",
    name: "Firecrawl",
    desc: "Scrape, crawl and search the web into clean markdown",
    descKey: "mcp.entry.firecrawl.desc",
    command: "npx",
    args: ["-y", "firecrawl-mcp"],
    env: { FIRECRAWL_API_KEY: "" },
    note: "needs a Firecrawl API key",
    noteKey: "mcp.entry.firecrawl.note",
    docs: "https://docs.firecrawl.dev/mcp-server",
    setup: [
      {
        kind: "env",
        key: "FIRECRAWL_API_KEY",
        label: "API key",
        labelKey: "mcp.field.apiKey",
        secret: true,
        placeholder: "fc-…",
        required: true,
      },
    ],
  },
  {
    id: "slack",
    category: "work",
    name: "Slack",
    desc: "Community server — read channels, threads and DMs, search messages",
    descKey: "mcp.entry.slack.desc",
    command: "npx",
    args: ["-y", "slack-mcp-server@latest", "--transport", "stdio"],
    env: { SLACK_MCP_XOXP_TOKEN: "" },
    legacy: [{ args: ["-y", "@modelcontextprotocol/server-slack"] }],
    note: "needs a Slack user OAuth token (xoxp-)",
    noteKey: "mcp.entry.slack.note",
    docs: "https://github.com/korotovsky/slack-mcp-server",
    setup: [
      {
        kind: "env",
        key: "SLACK_MCP_XOXP_TOKEN",
        label: "User OAuth token",
        labelKey: "mcp.field.userToken",
        secret: true,
        placeholder: "xoxp-…",
        required: true,
      },
    ],
  },
  {
    id: "context7",
    category: "docs",
    name: "Context7",
    desc: "Up-to-date docs for libraries and frameworks",
    descKey: "mcp.entry.context7.desc",
    command: "npx",
    args: ["-y", "@upstash/context7-mcp"],
    env: { CONTEXT7_API_KEY: "" },
    note: "optional key raises rate limits",
    noteKey: "mcp.entry.context7.note",
    docs: "https://github.com/upstash/context7",
    setup: [
      {
        kind: "env",
        key: "CONTEXT7_API_KEY",
        label: "API key (optional)",
        labelKey: "mcp.field.apiKeyOptional",
        secret: true,
        placeholder: "ctx7sk_…",
      },
    ],
  },
  {
    id: "deepwiki",
    noSignIn: true,
    category: "docs",
    name: "DeepWiki",
    desc: "Ask about the code and docs of any public GitHub repository — no key needed",
    descKey: "mcp.entry.deepwiki.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://mcp.deepwiki.com/mcp"],
    env: {},
    docs: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
  },
  {
    id: "microsoft-learn",
    noSignIn: true,
    category: "docs",
    name: "Microsoft Learn",
    desc: "Microsoft and Azure documentation and code samples — no key needed",
    descKey: "mcp.entry.microsoftLearn.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://learn.microsoft.com/api/mcp"],
    env: {},
    docs: "https://learn.microsoft.com/en-us/training/support/mcp",
  },
  {
    id: "aws-docs",
    category: "docs",
    name: "AWS Documentation",
    desc: "Search and read the AWS documentation — no key needed",
    descKey: "mcp.entry.awsDocs.desc",
    command: "uvx",
    args: ["awslabs.aws-documentation-mcp-server@latest"],
    env: { FASTMCP_LOG_LEVEL: "ERROR", AWS_DOCUMENTATION_PARTITION: "aws" },
    note: "needs uv installed",
    noteKey: "mcp.note.needsUv",
    docs: "https://awslabs.github.io/mcp/servers/aws-documentation-mcp-server",
  },
  {
    id: "huggingface",
    category: "data",
    name: "Hugging Face",
    desc: "Search models, datasets, Spaces and papers — official remote, OAuth",
    descKey: "mcp.entry.huggingface.desc",
    command: "npx",
    args: ["-y", "mcp-remote", "https://huggingface.co/mcp?login"],
    env: {},
    docs: "https://huggingface.co/docs/hub/agents-mcp",
  },
  {
    id: "git",
    category: "code",
    name: "Git",
    desc: "Read and search repositories, history and diffs",
    descKey: "mcp.entry.git.desc",
    command: "uvx",
    args: ["mcp-server-git"],
    env: {},
    note: "needs uv installed",
    noteKey: "mcp.note.needsUv",
    docs: "https://github.com/modelcontextprotocol/servers",
  },
];

/** `{key}` setup placeholder in an arg — `${VAR}` is an env reference */
const PLACEHOLDER = /(?<!\$)\{(\w+)\}/g;
const hasPlaceholder = (a: string) => /(?<!\$)\{\w+\}/.test(a);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `args` starts with `pattern` → the `{key}` values it holds and the
 *  trailing args the user added; null = a different command line */
function matchArgs(
  pattern: string[],
  args: string[],
): { vals: Record<string, string>; rest: string[] } | null {
  if (args.length < pattern.length) return null;
  const vals: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i];
    const keys: string[] = [];
    let re = "";
    let last = 0;
    for (const m of p.matchAll(PLACEHOLDER)) {
      re += `${escapeRe(p.slice(last, m.index))}(.+)`;
      keys.push(m[1]);
      last = (m.index ?? 0) + m[0].length;
    }
    if (!keys.length) {
      if (args[i] !== p) return null;
      continue;
    }
    const hit = new RegExp(`^${re}${escapeRe(p.slice(last))}$`, "s").exec(args[i]);
    if (!hit) return null;
    keys.forEach((k, j) => (vals[k] = hit[j + 1]));
  }
  return { vals, rest: args.slice(pattern.length) };
}

/** which directory setup an install runs — today's or an older one */
function matchInstall(e: McpEntry, s: McpServer) {
  if (s.command === e.command) {
    const m = matchArgs(e.args, s.args);
    if (m) return { ...m, current: true };
  }
  for (const l of e.legacy ?? []) {
    if (s.command !== (l.command ?? e.command) || (l.blank && s.env[l.blank]?.trim())) continue;
    const m = matchArgs(l.args, s.args);
    if (m) return { ...m, current: false };
  }
  return null;
}

/** The update for an install made from an older directory entry, or null.
 *  Servers are linked to entries by name only, so anything that isn't a
 *  command line the directory itself wrote (a hand-made `github` server, a
 *  Playwright install with `--headless` added) is the user's own setup and
 *  is never offered a replacement. */
function planUpdate(e: McpEntry, s: McpServer): McpServer | null {
  const m = matchInstall(e, s);
  if (!m) return null;
  // today's command line: only a fixed value added later (e.g.
  // FRAMELINK_TELEMETRY=off) makes it outdated — a key the user removed
  // or left out on purpose doesn't
  if (m.current && !Object.entries(e.env).some(([k, v]) => v !== "" && !(k in s.env)))
    return null;
  const tpl = mcpToServer(e, m.vals);
  // a `{key}` the old setup didn't hold can't be filled in — leave it be
  if (tpl.args.some(hasPlaceholder)) return null;
  // every key the user entered stays (the promise in the Update tooltip);
  // only blank leftovers of the older setup are dropped
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.env)) if (v.trim() || k in tpl.env) env[k] = v;
  for (const [k, v] of Object.entries(tpl.env)) if (!env[k]?.trim()) env[k] = v;
  // the accounts it was limited to stay as they were
  return {
    name: s.name,
    command: tpl.command,
    // a flag today's line already holds isn't added a second time
    args: [...tpl.args, ...m.rest.filter((a) => !(a.startsWith("-") && tpl.args.includes(a)))],
    env,
    ...(s.profiles?.length ? { profiles: s.profiles } : {}),
    ...(s.off?.length ? { off: s.off } : {}),
  };
}

/** an install made from an older catalog entry (e.g. Stripe's pre-OAuth
 *  package, the archived Slack/Brave servers) — offer to update it */
export const mcpOutdated = (e: McpEntry, s: McpServer): boolean => planUpdate(e, s) !== null;

/** the current catalog setup, keeping the user's env keys, `{key}` values
 *  and extra trailing args */
export const mcpUpdated = (e: McpEntry, s: McpServer): McpServer => planUpdate(e, s) ?? s;

/** entries dropped from the directory (archived packages, Figma's client
 *  allowlist) → the command line they installed */
const RETIRED = new Map<string, Required<Pick<McpSignature, "command" | "args">>>([
  ["figma-dev-mode", { command: "npx", args: ["-y", "mcp-remote", "https://mcp.figma.com/mcp"] }],
  ["puppeteer", { command: "npx", args: ["-y", "@modelcontextprotocol/server-puppeteer"] }],
  ["postgres", { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "{dsn}"] }],
]);

/** an install of a dropped entry — gets a "no longer supported" hint. A
 *  user's own server that only shares the name (e.g. their `postgres`) is
 *  left alone. */
export const mcpRetired = (s: McpServer): boolean => {
  const r = RETIRED.get(s.name);
  return !!r && s.command === r.command && matchArgs(r.args, s.args) !== null;
};

/** localized catalog text — falls back to the English literals */
export const mcpDesc = (e: McpEntry, t: Tr): string =>
  e.descKey ? t(e.descKey) : e.desc;
export const mcpNote = (e: McpEntry, t: Tr): string | undefined =>
  e.noteKey ? t(e.noteKey) : e.note;
export const mcpFieldLabel = (f: McpSetup, t: Tr): string =>
  f.labelKey ? t(f.labelKey) : f.label;

/** Build the persisted McpServer — setup values substitute `{key}` arg
 *  placeholders and fill env vars (with optional valuePrefix like "Bearer ").
 *  `${VAR}` sequences in args are left untouched — `mcp-remote` expands them
 *  from its own env (the server's `env`) once it runs. The CLIs don't read
 *  the server's env for that: probed 2026-12-02 with an argv-logging stub,
 *  Claude Code, Codex and Grok all started it with the literal
 *  `${VAR}` (Claude Code fills one from its OWN env only), so the token
 *  stays off the server's command line. */
export const mcpToServer = (
  e: McpEntry,
  vals: Record<string, string> = {},
): McpServer => ({
  name: e.id,
  command: e.command,
  args: e.args.map((a) =>
    a.replace(PLACEHOLDER, (m, k) => vals[k]?.trim() || m)
  ),
  env: Object.fromEntries(
    Object.keys(e.env).map((k) => {
      const raw = vals[k]?.trim() ?? "";
      const prefix = raw
        ? e.setup?.find((f) => f.kind === "env" && f.key === k)
            ?.valuePrefix ?? ""
        : "";
      return [k, raw ? `${prefix}${raw}` : e.env[k]];
    })
  ),
});
