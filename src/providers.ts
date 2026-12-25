import { Provider } from "./api";
import type { I18nKey } from "./i18n";
import {
  BookOpen,
  FolderOpen,
  Hammer,
  Hand,
  MessageCircleQuestion,
  NotebookPen,
  PencilLine,
  Rocket,
  ShieldOff,
  Zap,
  type LucideIcon,
} from "lucide-react";

export interface PermOption {
  id: string;
  /** English fallback — render `labelKey` via t() when present */
  label: string;
  desc: string;
  labelKey?: I18nKey;
  descKey?: I18nKey;
  icon: LucideIcon;
  /** runs everything without asking: last in the list, in the warning colour */
  full?: true;
}

/** The levels as a menu lists them: the one that runs everything last. */
export const permOrder = (perm: readonly PermOption[]): PermOption[] => [...perm.filter((o) => !o.full), ...perm.filter((o) => o.full)];

export interface ProviderSpec {
  id: Provider;
  /** product name shown in chat/switch UI */
  name: string;
  /** CLI binary name */
  bin: string;
  /** sidebar group heading (company/org) */
  group: string;
  /** names and groups it had before: accounts named after them by an older
   *  build still count as auto-named (`isAutoLabel`) */
  formerly?: string[];
  /** permission modes the CLI supports headless; empty = no perm chip */
  perm: PermOption[];
  /** applied when settings has no entry — mirrors backend default_perm() */
  defaultPerm: string;
  /** whether the provider exposes a reasoning-effort flag */
  effort: boolean;
  /** the levels of the CLI's effort flag when no model's own levels are
   *  known: the CLI couldn't list its models, or the model that will run
   *  isn't in its list (saved from an older list, or typed). The backend
   *  sends any level for a model it doesn't know (engine::applied_effort),
   *  so these are what can be picked then. For the CLIs with a fixed flag
   *  set this is Provider::efforts in model.rs (a test compares them) */
  effortFallback?: string[];
  /** whether a per-session/default model flag is meaningful */
  model: boolean;
  /** CLI capabilities surfaced in the chat (mirrors engine::build_command) */
  caps?: {
    /** live web search toggle (codex `--search`; others search natively) */
    webSearch?: boolean;
    /** extra workspace folders (--add-dir / --include-directories) */
    addDir?: boolean;
    /** fork from the latest message reuses the provider session */
    nativeFork?: boolean;
    /** attachments go through a native flag (images / files), not only paths */
    nativeAttach?: boolean;
  };
}

/** capability table — keep in sync with engine::build_command */
export const PROVIDER_CAPS: Partial<Record<Provider, NonNullable<ProviderSpec["caps"]>>> = {
  codex: { webSearch: true, addDir: true, nativeAttach: true },
  claude: { addDir: true, nativeFork: true },
  copilot: { addDir: true, nativeAttach: true },
  opencode: { nativeFork: true, nativeAttach: true },
  // extra folders and images ride in its ACP requests (antigravity.rs)
  antigravity: { addDir: true, nativeAttach: true },
};
export const providerCaps = (p: Provider) => PROVIDER_CAPS[p] ?? {};

/** accounts that can review read-only (copilot/grok/antigravity have no such
 *  mode) — mirrors Provider::read_only_perm */
export const READ_ONLY_PROVIDERS: Provider[] = ["codex", "claude", "opencode", "cursor", "pi"];

/** the provider's read-only mode — mirrors `Provider::read_only_perm`
 *  (model.rs); null where it has none */
export function readOnlyPermOf(provider: Provider): string | null {
  switch (provider) {
    case "codex":
      return "read-only";
    case "claude":
    case "opencode":
    case "cursor":
      return "plan";
    case "pi":
      return "read";
    default:
      return null;
  }
}

/** Whether `perm` keeps the agent from changing anything — mirrors
 *  `Provider::is_read_only_perm` (model.rs): the provider's read-only mode,
 *  and Codex's "plan" and Cursor's "ask" too */
export function isReadOnlyPerm(provider: Provider, perm: string): boolean {
  switch (provider) {
    case "codex":
      return perm === "read-only" || perm === "plan";
    case "claude":
    case "opencode":
      return perm === "plan";
    case "cursor":
      return perm === "plan" || perm === "ask";
    case "pi":
      return perm === "read";
    default:
      return false;
  }
}

/** Whether an attended turn on this account gets Renviel's own tools
 *  (show_visual among them) in permission mode `perm` — mirrors
 *  `renviel_tools::reaches`: Cursor, Grok and Pi only from an account with
 *  its own folder (the entry goes into that folder's config file), Cursor
 *  and Pi not in their read-only modes. A Grok project whose own
 *  files name a server like `renviel` gets none either: Chat asks
 *  `api.grokProjectHoldsTools` for that (a session's folder, not an account's). */
export function agentToolsReach(provider: Provider, ownFolder: boolean, perm: string): boolean {
  switch (provider) {
    case "grok":
      return ownFolder;
    case "cursor":
      return ownFolder && perm !== "plan" && perm !== "ask";
    case "pi":
      return ownFolder && perm !== "read";
    default:
      return true;
  }
}

/** providers whose every account is for "personal interactive use only":
 *  none since Qwen went (2026-11-26); coding plans are found per account
 *  (`interactiveOnly`) */
export const INTERACTIVE_ONLY: Provider[] = [];

/** OpenCode (models.dev) provider ids of flat-rate coding plans:
 *  `zai-coding-plan`, `xiaomi-token-plan-cn`, `alibaba-coding-plan`,
 *  `kimi-code-plan-global`, `stepfun-ai-step-plan`… Mirror of model.rs
 *  `opencode_plan_id`, minus OpenCode's own `opencode-go` (its terms are the
 *  CLI vendor's, who allow headless use). The vendors' terms keep these keys to
 *  their supported coding tools and rule out automated scripts, so they need a
 *  person's turn. */
const OPENCODE_PLAN_ID = /(^|-)(coding|code|token|step)-plan(-|$)/;
export const opencodePlanId = (id: string): boolean => OPENCODE_PLAN_ID.test(id);

/** pi.rs coding_plan, by the names service_name gives them */
const PI_PLANS = ["Z.ai", "Z.AI Coding CN", "Kimi"];

/** Accounts for personal, interactive use only: an OpenCode or Pi account holding a
 *  coding-plan key (its `account_hint` lists the
 *  provider ids it is signed in to). Mirror of `main::interactive_only`. */
export function interactiveOnly(p: {
  provider: Provider;
  account_hint?: string | null;
  endpoint?: { plan?: boolean } | null;
}): boolean {
  // a flat-rate coding plan's key used through an endpoint (endpoint.rs PRESETS)
  if (p.endpoint?.plan) return true;
  if (INTERACTIVE_ONLY.includes(p.provider)) return true;
  if (p.provider !== "opencode" && p.provider !== "pi") return false;
  // (Pi's names: its own id where there is no better one, pi.rs service_name)
  return (p.account_hint ?? "").split(",").some((id) => opencodePlanId(id.trim()) || (p.provider === "pi" && PI_PLANS.includes(id.trim())));
}

/** Whose subscription an account really spends. Its own provider, but Cursor
 *  and Grok Build are products of one company and count as one (owner,
 *  2026-12-25). Cross-provider checks (the usage-limit switch list, compare,
 *  workflows) use this, so a limit never offers one-click switching to the
 *  same vendor's other subscription. To compare only: never shown as a name. */
export function vendorOf(p: { provider: Provider; account_hint?: string | null }): Provider {
  return p.provider === "grok" ? "cursor" : p.provider;
}

export const sameVendor = (
  a: { provider: Provider; account_hint?: string | null },
  b: { provider: Provider; account_hint?: string | null }
): boolean => vendorOf(a) === vendorOf(b);

const ASK: PermOption = {
  id: "default",
  label: "Ask",
  labelKey: "provider.perm.ask",
  desc: "Confirm each action before it runs",
  descKey: "provider.permDesc.ask",
  icon: MessageCircleQuestion,
};
const YOLO: PermOption = {
  id: "yolo",
  label: "YOLO",
  labelKey: "provider.perm.yolo",
  desc: "Auto-approve all actions",
  descKey: "provider.permDesc.yolo",
  icon: ShieldOff,
  full: true,
};
const PLAN: PermOption = {
  id: "plan",
  label: "Plan",
  labelKey: "provider.perm.plan",
  desc: "Plan changes without applying them",
  descKey: "provider.permDesc.plan",
  icon: NotebookPen,
};
const SANDBOX: PermOption = {
  id: "sandbox",
  label: "Sandbox",
  labelKey: "provider.perm.sandbox",
  desc: "Run the agent sandboxed",
  descKey: "provider.permDesc.sandbox",
  icon: BookOpen,
};
/** classifier / auto-approval mode ("auto") of claude. A headless `-p` turn
 *  in it never calls Renviel's approval tool: what the check won't approve is
 *  refused, never asked (main.rs `claude_asks`) */
const AUTO: PermOption = {
  id: "auto",
  label: "Auto",
  labelKey: "provider.perm.auto",
  desc: "Auto-approve routine actions; the rest is refused, nothing asks",
  descKey: "provider.permDesc.auto",
  icon: Zap,
};

/** Signed in only with an API key (their providers dropped subscription /
 *  free sign-in for these CLIs) — Add account lists them under their own
 *  heading so nobody expects a plan login. */
export const API_KEY_ONLY: Provider[] = [];

export const PROVIDERS: ProviderSpec[] = [
  {
    id: "codex",
    bin: "codex",
    name: "Codex",
    group: "OpenAI",
    defaultPerm: "workspace-write",
    effort: true,
    // `codex debug models` failed (older CLI, broken config.toml): the
    // levels every model in codex 0.155's bundled catalog accepts — not
    // the per-model extras (max, ultra)
    effortFallback: ["low", "medium", "high", "xhigh"],
    model: true,
    perm: [
      {
        id: "read-only",
        label: "Read only",
        labelKey: "provider.perm.readOnly",
        desc: "Agent can only read files",
        descKey: "provider.permDesc.codexReadOnly",
        icon: BookOpen,
      },
      {
        id: "workspace-write",
        label: "Workspace write",
        labelKey: "provider.perm.workspaceWrite",
        desc: "Edits allowed inside the working directory",
        descKey: "provider.permDesc.codexWorkspaceWrite",
        icon: PencilLine,
      },
      {
        ...PLAN,
        desc: "Read-only sandbox — the agent proposes a plan without touching files",
        descKey: "provider.permDesc.codexPlan",
      },
      {
        // codex app-server (src-tauri/src/codex_rpc.rs): the turn waits for
        // the person's answer in the chat
        id: "supervised",
        label: "Supervised",
        labelKey: "provider.perm.supervised",
        desc: "Workspace write — asks you before commands and edits; you answer in the chat",
        descKey: "provider.permDesc.codexSupervised",
        icon: Hand,
      },
      {
        id: "full-auto",
        label: "Full auto",
        labelKey: "provider.perm.fullAuto",
        desc: "Workspace write — codex's auto-reviewer approves escalations",
        descKey: "provider.permDesc.codexFullAuto",
        icon: Zap,
      },
      {
        id: "danger-full-access",
        label: "Bypass permissions",
        labelKey: "provider.perm.bypass",
        desc: "No sandbox — auto-approves all tool calls",
        descKey: "provider.permDesc.codexBypass",
        icon: ShieldOff,
        full: true,
      },
    ],
  },
  {
    id: "claude",
    bin: "claude",
    name: "Claude",
    group: "Anthropic",
    defaultPerm: "acceptEdits",
    effort: true,
    effortFallback: ["low", "medium", "high", "xhigh", "max"],
    model: true,
    perm: [
      ASK,
      {
        id: "acceptEdits",
        label: "Accept edits",
        labelKey: "provider.perm.acceptEdits",
        desc: "Auto-approve file edits in the workdir; asks before the rest",
        descKey: "provider.permDesc.claudeAcceptEdits",
        icon: PencilLine,
      },
      AUTO,
      PLAN,
      {
        id: "bypassPermissions",
        label: "Bypass permissions",
        labelKey: "provider.perm.bypass",
        desc: "Auto-approve all tool calls",
        descKey: "provider.permDesc.claudeBypass",
        icon: ShieldOff,
        full: true,
      },
    ],
  },
  {
    id: "opencode",
    bin: "opencode",
    name: "OpenCode",
    group: "OpenCode",
    defaultPerm: "default",
    effort: true,
    // `opencode models` listed nothing (listing failed, models.dev out of
    // reach): `--variant` stays settable. Variants differ per model (openai
    // none…xhigh, anthropic high/max, gemini low/high) and none is common
    // to all — but opencode looks the name up in the model's variants and
    // an unknown one simply adds nothing (1.18 session code), so the model
    // default applies. The levels its own --help names + the common middle.
    effortFallback: ["minimal", "low", "medium", "high", "max"],
    model: true,
    perm: [
      {
        ...ASK,
        desc: "Respect the CLI's permission prompts",
        descKey: "provider.permDesc.opencodeAsk",
      },
      {
        ...PLAN,
        desc: "Plan agent — analyzes without modifying files",
        descKey: "provider.permDesc.opencodePlan",
      },
      {
        id: "auto",
        label: "Auto-approve",
        labelKey: "provider.perm.autoApprove",
        desc: "Approve permissions that aren't explicitly denied",
        descKey: "provider.permDesc.opencodeAuto",
        icon: ShieldOff,
        full: true,
      },
    ],
  },
  {
    id: "copilot",
    bin: "copilot",
    name: "Copilot",
    group: "GitHub Copilot",
    defaultPerm: "default",
    effort: true,
    effortFallback: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    model: true,
    perm: [
      {
        id: "default",
        label: "Allow tools",
        labelKey: "provider.perm.allowTools",
        desc: "Required for non-interactive runs — auto-approves tools",
        descKey: "provider.permDesc.copilotDefault",
        icon: PencilLine,
      },
      {
        id: "paths",
        label: "Allow all paths",
        labelKey: "provider.perm.allowAllPaths",
        desc: "Tools auto-approved for any filesystem path",
        descKey: "provider.permDesc.copilotPaths",
        icon: FolderOpen,
      },
      {
        ...YOLO,
        desc: "All permissions incl. paths and URLs",
        descKey: "provider.permDesc.copilotYolo",
      },
    ],
  },
  {
    id: "cursor",
    bin: "cursor-agent",
    name: "Cursor",
    group: "Cursor",
    defaultPerm: "default",
    effort: false,
    model: true,
    perm: [
      {
        id: "default",
        label: "Agent",
        labelKey: "provider.perm.agent",
        desc: "Runs without asking: tools that need approval (shell, web) are declined. Use Force to allow them",
        descKey: "provider.permDesc.cursorAgent",
        icon: PencilLine,
      },
      PLAN,
      // its own id: ASK's "default" collided with Agent, so picking Ask ran
      // full Agent mode and `--mode ask` was never passed
      {
        ...ASK,
        id: "ask",
        desc: "Read-only Q&A — answers without editing files",
        descKey: "provider.permDesc.cursorAsk",
      },
      {
        id: "force",
        label: "Force",
        labelKey: "provider.perm.force",
        desc: "Auto-approve commands unless denied",
        descKey: "provider.permDesc.cursorForce",
        icon: ShieldOff,
        full: true,
      },
      SANDBOX,
    ],
  },
  {
    id: "grok",
    bin: "grok",
    name: "Grok Build",
    group: "SpaceXSI",
    formerly: ["xAI", "Grok"],
    defaultPerm: "default",
    effort: true,
    // a level the model doesn't list fails the turn: the three every one has had
    effortFallback: ["low", "medium", "high"],
    model: true,
    // grok's `default` mode can't ask in a headless turn: whatever needs an
    // approval is refused (only read-only tools, and the web and MCP tools
    // Renviel pre-approves in its config.toml, run), so it isn't called "Ask".
    // Same id: saved settings keep loading
    perm: [
      {
        ...ASK,
        label: "Default",
        labelKey: "provider.perm.grokDefault",
        desc: "Read-only tools run; edits and other commands are refused: YOLO runs them",
        descKey: "provider.permDesc.grokDefault",
      },
      YOLO,
    ],
  },
  {
    // Pi (src-tauri/src/pi.rs): `pi --mode json`. It asks nothing before a tool call, so
    // "all" runs every tool and "read" declares only the reading ones (no MCP). Models come
    // from `pi --list-models`: the services the account signed in to with /login
    id: "pi",
    bin: "pi",
    name: "Pi",
    group: "Pi",
    defaultPerm: "all",
    effort: true,
    effortFallback: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    model: true,
    perm: [
      {
        id: "all",
        label: "Allow all",
        labelKey: "provider.perm.piAll",
        desc: "Pi runs every tool without asking: it has no approvals",
        descKey: "provider.permDesc.piAll",
        icon: ShieldOff,
        full: true,
      },
      {
        id: "read",
        label: "Read only",
        labelKey: "provider.perm.piRead",
        desc: "Only reading tools (read, grep, find, ls), no MCP servers",
        descKey: "provider.permDesc.piRead",
        icon: BookOpen,
      },
    ],
  },
  {
    // Antigravity (src-tauri/src/antigravity.rs): Google's ACP agent, downloaded and
    // checked by Renviel. Its session modes are the permission modes; models and their
    // thinking levels are read live from the account
    id: "antigravity",
    bin: "agy_acp_server",
    name: "Antigravity",
    group: "Google",
    defaultPerm: "default",
    effort: true,
    effortFallback: ["low", "medium", "high"],
    model: true,
    perm: [
      { ...ASK, descKey: "provider.permDesc.agyDefault", desc: "Asks in the chat before commands and edits" },
      {
        id: "auto_edit",
        label: "Auto-edit",
        labelKey: "provider.perm.autoEdit",
        desc: "Edits run; other actions ask in the chat",
        descKey: "provider.permDesc.agyAutoEdit",
        icon: PencilLine,
      },
      { ...YOLO, descKey: "provider.permDesc.agyYolo", desc: "Runs everything without asking" },
    ],
  },
];

/** A provider this build doesn't have (a removed CLI's id on an old
 *  transcript row or switch divider): named by its id, nothing offered. */
const unknownSpec = (p: string): ProviderSpec => ({
  id: p as Provider,
  name: p ? p.charAt(0).toUpperCase() + p.slice(1) : "?",
  bin: p,
  group: p,
  perm: [],
  defaultPerm: "default",
  effort: false,
  model: false,
});

export const providerSpec = (p: Provider): ProviderSpec =>
  PROVIDERS.find((s) => s.id === p) ?? unknownSpec(p);

export const providerName = (p: Provider): string => providerSpec(p).name;

/** Auto label for a new profile: provider group + counter ("OpenAI", "OpenAI 2"…).
 *  The account_hint (email) replaces it visually once the user logs in; the
 *  label stays user-renameable via the profile context menu. */
export function autoProfileLabel(
  provider: Provider,
  profiles: { provider: Provider }[],
): string {
  const n = profiles.filter((p) => p.provider === provider).length;
  const base = providerSpec(provider).group;
  return n === 0 ? base : `${base} ${n + 1}`;
}

/** Profiles whose sign-in never finished and that no session uses — the
 *  rows Add account takes up again before it makes another. */
export function unfinishedProfiles<P extends { id: string; account_hint?: string | null }>(
  profiles: P[],
  sessions: { profile_id: string }[],
): P[] {
  const used = new Set(sessions.map((s) => s.profile_id));
  return profiles.filter((p) => !p.account_hint && !used.has(p.id));
}

/** The signed-out account a new sign-in to this provider is for: one that has
 *  sessions, when no other of the provider is signed in. A second account
 *  beside it left its chats with one that couldn't send. Of two such accounts
 *  neither: which one it is for only the person knows (Settings signs each in). */
export function signedOutProfile<P extends { id: string; provider: Provider; account_hint?: string | null; endpoint?: unknown }>(
  profiles: P[],
  sessions: { profile_id: string }[],
  provider: Provider,
): P | undefined {
  const of = profiles.filter((p) => p.provider === provider && !p.endpoint);
  if (of.some((p) => p.account_hint)) return undefined;
  const left = of.filter((p) => sessions.some((s) => s.profile_id === p.id));
  return left.length === 1 ? left[0] : undefined;
}

/** how to install each provider CLI — shown wherever one is missing */
const WIN = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** Providers Renviel can't sign in on this OS → why (mirrors
 *  model.rs `sign_in_supported`). None since Kiro went (2026-11-26). */
export const SIGN_IN_UNAVAILABLE: Partial<Record<Provider, I18nKey>> = {};

/** each CLI's documented install one-liner (per OS) and guide — every URL
 *  checked for a 200 (2026-09-23; docs.x.ai/build/cli had moved to a 404) */
export const INSTALL: Record<Provider, { cmd?: string; url: string }> = {
  codex: { cmd: "npm i -g @openai/codex", url: "https://github.com/openai/codex" },
  claude: {
    cmd: WIN ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash",
    url: "https://code.claude.com/docs/en/setup",
  },
  opencode: { cmd: "npm i -g opencode-ai", url: "https://opencode.ai/docs" },
  copilot: {
    cmd: "npm i -g @github/copilot",
    url: "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
  },
  cursor: {
    cmd: WIN ? "irm 'https://cursor.com/install?win32=true' | iex" : "curl https://cursor.com/install -fsS | bash",
    url: "https://cursor.com/docs/cli/installation",
  },
  grok: {
    cmd: WIN ? "irm https://x.ai/cli/unified/install.ps1 | iex" : "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
    url: "https://docs.grok.com/build/overview",
  },
  // checked for a 200 on 2026-11-26 (pi.dev/docs moved to docs.pi.dev)
  pi: { cmd: "npm i -g @earendil-works/pi-coding-agent", url: "https://pi.dev" },
  // no command: Renviel downloads Google's ACP agent itself (a pinned, hash-checked
  // archive: installer.rs); the guide is the ACP registry's entry for it
  antigravity: {
    url: "https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json",
  },
};

/** Providers an account can run through a custom model endpoint (the CLI is
 *  the vendor's own; only where it sends its requests changes). */
export const ENDPOINT_PROVIDERS: Provider[] = ["claude", "codex"];

export interface EndpointPreset {
  id: string;
  /** shown as the preset's name */
  name: string;
  /** Anthropic-compatible URL for Claude Code, from the vendor's own docs
   *  (checked 2026-10-11); "" = the person types theirs */
  claudeUrl: string;
  /** an OpenAI Responses-compatible URL for Codex; "" = typed */
  codexUrl: string;
  /** suggested model names (editable) */
  model?: string;
  fastModel?: string;
  /** the key is usually a flat-rate coding plan */
  plan: boolean;
  /** where a person gets a key */
  keyPage?: string;
}

/** Mirror of `endpoint::PRESETS` (the plan flag decides the terms). The URLs are
 *  the vendors' published Anthropic-compatible endpoints; Kimi's isn't here:
 *  its Claude Code page wasn't readable when this was written, so it goes in
 *  as a custom URL. */
export const ENDPOINT_PRESETS: EndpointPreset[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    claudeUrl: "https://openrouter.ai/api",
    codexUrl: "https://openrouter.ai/api/v1",
    model: "~anthropic/claude-sonnet-latest",
    fastModel: "~anthropic/claude-haiku-latest",
    plan: false,
    keyPage: "https://openrouter.ai/keys",
  },
  {
    id: "zai",
    name: "Z.ai (GLM)",
    claudeUrl: "https://api.z.ai/api/anthropic",
    codexUrl: "",
    model: "glm-5.3",
    fastModel: "glm-5.3-flash",
    plan: true,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    claudeUrl: "https://api.deepseek.com/anthropic",
    codexUrl: "",
    plan: false,
  },
  {
    id: "minimax",
    name: "MiniMax",
    claudeUrl: "https://api.minimax.io/anthropic",
    codexUrl: "",
    model: "MiniMax-M3",
    plan: true,
  },
  { id: "custom", name: "Custom", claudeUrl: "", codexUrl: "", plan: false },
];
