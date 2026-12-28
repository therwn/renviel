// Dev only (vite in a plain browser, no Tauri): a small fake backend so the
// whole UI — sidebar, chat, editor, docks, Tasks — can be looked at and
// clicked through. main.tsx loads it when dev/ipc-stub.js flagged a plain
// browser; release builds never include it (import.meta.env.DEV).
import { seasonPatch } from "../lib/season";
import skillCatalog from "../skills-catalog.json";
import pluginCatalog from "../plugins-catalog.json";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit as emitLocal } from "@tauri-apps/api/event";
import { broadcast, createWindowsMock, installProxyMock, satelliteParam } from "./mock-windows";
import { foldersMode, mockFolders, seedFolders } from "./mock-folders";
import { createAutomationsMock, NOT_MINE } from "./mock-automations";
import { createCheckMock } from "./mock-check";
import { installMockImages, mockImagePaths } from "./mock-images";
import { summarize } from "../lib/session-list";
import { MOCK_VISUALS, mockVersion, stillCopy, visualPage } from "./mock-visuals";
import type { McpServer, Session } from "../api";
import { isMcpSecretRef } from "../lib/mcp-secrets";
import { createIssueQueueMock, queueDemoIssues, type MockIssue } from "./mock-issue-queue";
import { createWorktreesMock, mockBranchFolder, mockIncluded } from "./mock-worktrees";
import { isShowcasePrompt, showcaseSession, showcaseTurn } from "./mock-showcase";
import { mockRewind, rewindDemo } from "./mock-rewind";
import { mockBreakdown } from "./mock-context";

// every event also reaches the session-window pages that proxy to this one (mock-windows.ts)
const emit = (event: string, payload?: unknown) => {
  broadcast(event, payload);
  return emitLocal(event, payload);
};

if (new URLSearchParams(location.search).get("update") === "auto" && !sessionStorage.getItem("mock-update-auto")) {
  // an earlier run saw it, and this load is a new launch (once per tab: the
  // mock's relaunch is a reload, which must not install it again)
  localStorage.setItem("renviel-update-seen", "0.0.38");
  sessionStorage.removeItem("renviel-update-launched");
  sessionStorage.setItem("mock-update-auto", "1");
} else if (new URLSearchParams(location.search).get("update") !== "auto" && new URLSearchParams(location.search).has("update"))
  localStorage.removeItem("renviel-update-seen");
// ?updated: the previous run installed 0.0.38 (its What's new opens by
// itself); ?updated=0.0.7, a version without items (its notes' points show)
const UPDATED_TO = new URLSearchParams(location.search).get("updated") || "0.0.38";
// ?updated&kept: the previous run also kept the version's notes (what
// `startInstall` reads while it downloads), so What's new needs no read
if (new URLSearchParams(location.search).has("updated"))
  localStorage.setItem(
    "renviel-updated",
    JSON.stringify({
      from: "0.0.37",
      to: UPDATED_TO,
      ...(new URLSearchParams(location.search).has("kept")
        ? { notes: "- **Görseller istediğinizde.** Bir grafik isteyin, ajan sohbette çizsin.\n- **Adımlar sade sözcüklerle.** Ham araç adları ve yollar yok.\n- **Ayar düğmeleri metinlerine sığar.**" }
        : {}),
    })
  );

const ROOT = "/tmp/demo";
const files = new Map<string, string>([
  [`${ROOT}/README.md`, "# Demo\n\nA small project for the editor.\n"],
  // the editor's viewers (FileViewer.tsx)
  [`${ROOT}/users.csv`, 'id,name,plan,note\n1,Ada,pro,"likes ""quotes"""\n2,Bob,free,ok\n3,Cem,team,"two\nlines"\n'],
  [`${ROOT}/flow.mmd`, "flowchart LR\n  A[Request] --> B{Signed?}\n  B -- yes --> C[Deliver]\n  B -- no --> D[Reject]\n"],
  [
    `${ROOT}/analysis.ipynb`,
    JSON.stringify({ metadata: { language_info: { name: "python" } }, cells: [{ cell_type: "markdown", source: ["# Delivery times\n", "Retries per day."] }, { cell_type: "code", source: "print(sum([3, 4, 5]))", outputs: [{ output_type: "stream", text: ["12\n"] }, { output_type: "display_data", data: { "text/html": "<script>alert(1)</script>", "text/plain": "<Figure>" } }] }] }),
  ],
  // the showcase turn's chart (mock-showcase.ts): a bar chart under its answer
  [
    `/tmp/vitrin/docs/pkce-latency.svg`,
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#fff"/><text x="16" y="24" font-family="sans-serif" font-size="13" fill="#222">PKCE doğrulama süresi (ms)</text>' +
      [38, 62, 45, 80, 52, 30].map((v, i) => `<rect x="${24 + i * 48}" y="${160 - v * 1.5}" width="32" height="${v * 1.5}" rx="3" fill="#6366f1"/>`).join("") +
      "</svg>",
  ],
  [`/tmp/vitrin/docs/pkce-latency.html`, "<!doctype html><title>PKCE</title><img src=pkce-latency.svg>"],
  [`${ROOT}/logo.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="50" fill="#3b82f6"/></svg>'],
  [`${ROOT}/.gitignore`, "node_modules\ndist\n"],
  [`${ROOT}/package.json`, '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n'],
  [
    `${ROOT}/src/auth/middleware.ts`,
    'import { verify } from "./pkce";\n\n/** Checks the PKCE challenge before a session is minted. */\nexport async function middleware(req: Request): Promise<Response | null> {\n  const code = new URL(req.url).searchParams.get("code");\n  if (!code) return new Response("missing code", { status: 400 });\n  return (await verify(code)) ? null : new Response("bad challenge", { status: 401 });\n}\n',
  ],
  [`${ROOT}/src/auth/pkce.ts`, "export async function verify(code: string): Promise<boolean> {\n  return code.length > 8;\n}\n"],
  [`${ROOT}/src/main.rs`, 'fn main() {\n    println!("hello");\n}\n'],
]);
const dirs = new Set<string>([ROOT, `${ROOT}/src`, `${ROOT}/src/auth`]);
const version = (s: string) => `v${s.length}-${[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)}`;

const now = Math.floor(Date.now() / 1000);
const profiles = [
  { id: "p1", provider: "codex", label: "Work", home_dir: "/tmp/p1", account_hint: "me@work.dev", auth_kind: "oauth", plan_type: "plus", quota: null, credits_balance: null, created_at: 0 },
  { id: "p2", provider: "claude", label: "Personal", home_dir: "/tmp/p2", account_hint: "me@home.dev", auth_kind: "oauth", plan_type: null, quota: null, credits_balance: null, created_at: 0 },
  { id: "p3", provider: "codex", label: "Side", home_dir: "/tmp/p3", account_hint: "me@side.dev", auth_kind: "oauth", plan_type: "plus", quota: null, credits_balance: null, created_at: 0 },
];
// Personal's sign-in ends in 6 days: the account rows' warning (lib/login-expiry.ts)
(profiles.find((x) => x.id === "p2") as Record<string, unknown> | undefined)!.login_expires_at = Math.floor(Date.now() / 1000) + 6 * 86400 + 3600;
// ?codexplan=go: the Work account signed in on a ChatGPT plan the Codex CLI isn't offered on
const codexPlanDemo = new URLSearchParams(location.search).get("codexplan");
if (codexPlanDemo) profiles[0].plan_type = codexPlanDemo;
const syncDemo: Record<string, { on: boolean; at: number }> = {};
/** window snapshots whose text `capture_window_text` still owes */
const mockPendingText = new Set<string>();
const skillDemo: Record<string, { name: string; description: string; catalog_id: string | null; commit: string | null; path: string }[]> = {};
type DemoPlugin = { id: string; name: string; marketplace: string; version: string | null; enabled: boolean; scope: string; catalog_id: string | null; mcp: string[]; path: string | null };
const pluginDemo: Record<string, DemoPlugin[]> = {};
const terminalNow = Math.floor(Date.now() / 1000);
const terminalDemo = [
  { provider: "claude", id: "c-1111", title: "Rate limiting for the token endpoint", cwd: ROOT, updated_at: terminalNow - 3600, size: 3_900_000 },
  { provider: "codex", id: "x-2222", title: "Rename the helper and update callers", cwd: `${ROOT}/src`, updated_at: terminalNow - 86_400 * 2, size: 420_000 },
  { provider: "claude", id: "c-3333", title: "Why does the login test fail on CI?", cwd: "/work/web", updated_at: terminalNow - 86_400 * 9, size: 82_000_000 },
  ...["Move the header into its own component", "Dark mode for the pricing page", "Fix the flaky checkout test", "Upgrade the router", "Why is the first paint slow?"].map((title, i) => ({
    provider: i % 2 ? "codex" : "claude", id: `w-${i}`, title, cwd: "/work/web", updated_at: terminalNow - 86_400 * (i * 2) - 7200, size: 600_000,
  })),
  { provider: "codex", id: "x-5555", title: "One question about the build", cwd: "/work/tools", updated_at: terminalNow - 86_400 * 5, size: 30_000 },
  { provider: "claude", id: "c-4444", title: "Docs pass for the README", cwd: "/work/docs", updated_at: terminalNow - 86_400 * 30, size: 120_000 },
];
const importedDemo = new Map<string, string>([["claude:c-4444", "s1"]]);
const session: Record<string, any> = {
  id: "s1",
  title: "Refactor auth middleware",
  workdir: ROOT,
  profile_id: "p1",
  cli_session_id: "x",
  model: null,
  effort: null,
  last_model: "gpt-5.5",
  context_used: 21_000,
  context_window: 272_000,
  tokens_in: 48_200,
  tokens_out: 3_100,
  pinned: false,
  web_search: false,
  extra_dirs: [],
  handoffs: [],
  created_at: now - 600,
  updated_at: now - 60,
  messages: [
    { role: "user", kind: "text", text: "Refactor the auth middleware to use PKCE and add tests.", ts: now - 300 },
    { role: "tool", kind: "Read", text: "src/auth/middleware.ts", ts: now - 290 },
    { role: "plan", kind: "plan", text: "2/3", ts: now - 285, detail: JSON.stringify([
      { text: "Read the middleware", status: "completed" },
      { text: "Verify the PKCE challenge", status: "completed" },
      { text: "Add tests", status: "in_progress" },
    ]) },
    { role: "tool", kind: "Edit", text: "src/auth/middleware.ts", ts: now - 280 },
    { role: "tool", kind: "Bash", text: "npm test", ts: now - 270 },
    {
      role: "agent",
      kind: "text",
      text: "Done. The middleware now verifies a PKCE challenge before minting a session.",
      ts: now - 260,
      provider: "codex",
      profile_label: "Work",
      turn: {
        duration_ms: 72_000,
        steps: 3,
        tokens_in: 17_200,
        tokens_out: 1_200,
        model: "gpt-5.5",
        effort: "low",
        workdir: ROOT,
        // ?tested=ok or fail: the project's check ran after the turn
        ...(new URLSearchParams(location.search).has("tested")
          ? { check: { command: "npm test", ok: new URLSearchParams(location.search).get("tested") !== "fail", code: new URLSearchParams(location.search).get("tested") === "fail" ? 1 : 0, ms: 12_400, tail: "✓ 41 tests\n✗ pkce: expected 401, got 200" } }
          : {}),
        files: [
          { path: "src/auth/middleware.ts", status: "M", added: 42, removed: 17 },
          { path: "src/auth/pkce.ts", status: "A", added: 3, removed: 0 },
          // ?files=40: a long list, for the Changes panel and "All diffs"
          ...Array.from({ length: Number(new URLSearchParams(location.search).get("files") ?? 0) }, (_, i) => ({ path: `src/routes/route-${String(i + 1).padStart(2, "0")}.ts`, status: "M", added: 7, removed: 2 })),
        ],
      },
    },
  ],
};
// `?shot`: the same session with its work finished, for the README's picture
if (new URLSearchParams(location.search).has("shot")) {
  session.title = "Add PKCE to sign-in";
  const [ask, , plan, , , answer] = session.messages;
  ask.text = "Add PKCE to the sign-in flow, with tests.";
  plan.text = "3/3";
  plan.detail = JSON.stringify(["Read the middleware", "Verify the PKCE challenge", "Add tests"].map((text) => ({ text, status: "completed" })));
  answer.text = "Done. Sign-in now verifies a PKCE challenge, and the new tests pass.";
  answer.turn.files = [
    { path: "src/auth/middleware.ts", status: "M", added: 4, removed: 1 },
    { path: "src/auth/pkce.ts", status: "A", added: 12, removed: 0 },
    { path: "src/auth/pkce.test.ts", status: "A", added: 26, removed: 0 },
  ];
}
const settings = {
  mcp_servers: [] as { name: string; command: string; args: string[]; env: Record<string, string> }[],
  /** folders trusted from the chat card (main.rs trust_folder) */
  trusted_folders: [] as string[],
  projects: {},
  bins: {},
  permissions: {} as Record<string, string>,
  models: {},
  efforts: {},
  // `?theme=light|dark|system`
  theme: new URLSearchParams(location.search).get("theme") ?? "dark",
  // `?lang=en|tr` picks the UI language (else the browser's)
  language: new URLSearchParams(location.search).get("lang") ?? "system",
  // `?fresh` = the first start: no session yet, the tour on screen
  // `?snow`: the New Year look, on (lib/season.ts)
  ...(new URLSearchParams(location.search).has("snow") ? { appearance: seasonPatch(true, new Date()) } : {}),
  onboarded: !new URLSearchParams(location.search).has("fresh") || new URLSearchParams(location.search).has("toured"),
  usage_stats: false,
  // ?update offers an update; ?update=auto marks it seen in an earlier run (set
  // before the app reads it, here), so it installs at launch; ?update=fail fails halfway
  auto_update_check: new URLSearchParams(location.search).has("update"),
  // ?autokeep: "Keep agents' proposals without asking" on (Settings → Memory;
  // "Suggest notes" then waits, lib/suggest-notes.ts)
  memory_auto_accept: new URLSearchParams(location.search).has("autokeep"),
  workflows: [] as unknown[],
  quick_actions: [
    { name: "Tests", command: "npm test", on_worktree: false },
    { name: "Install", command: "npm install", on_worktree: true },
  ],
  // CLIs without an integration (custom_cli.rs): one on, one off
  custom_clis: [
    { id: "cli-mycli", name: "My CLI", command: "mycli", args: ["--model", "gpt 4"], enabled: true },
    { id: "cli-missing", name: "Missing tool", command: "no-such-tool", args: [], enabled: true },
    { id: "cli-off", name: "Experimental", command: "exp", args: [], enabled: false },
  ],
  // a project's check (check.rs): empty until the dialog sets one
  checks: {} as Record<string, { command: string; auto?: boolean }>,
};

function listDir(path: string, hidden: boolean) {
  const out = new Map<string, boolean>();
  const prefix = path.endsWith("/") ? path : `${path}/`;
  for (const p of [...files.keys(), ...dirs]) {
    if (!p.startsWith(prefix) || p === path) continue;
    const name = p.slice(prefix.length).split("/")[0];
    if (!hidden && name.startsWith(".")) continue;
    out.set(name, dirs.has(prefix + name));
  }
  return [...out.entries()]
    .map(([name, is_dir]) => ({ name, is_dir, size: files.get(prefix + name)?.length ?? 0 }))
    .sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
}

const termRuns = new Map<string, { run: number; line: string; cli?: boolean }>();
// every session the mock holds (the demo one + worktree sessions it made)
const sessions: Record<string, any>[] = new URLSearchParams(location.search).has("fresh") ? [] : [session];
// `?fresh&noaccount` = nobody signed in either; `&toured` = past the tour (Welcome)
if (new URLSearchParams(location.search).has("noaccount")) profiles.length = 0;
// `?signedout` = every account signed out, its chats still there
if (new URLSearchParams(location.search).has("signedout")) for (const p of profiles) (p as { account_hint: string | null }).account_hint = null;
if (foldersMode()) seedFolders(session);

// what each account's limits read (profile_usage): Work and Side live from
// the app-server, Personal a snapshot the last turn left, Studio has none
const limitsAt = (mins: number) => String(now + mins * 60);
const demoLimits: Record<string, { plan: string | null; live: boolean; credits?: string; quota: { window_minutes: number; used_percent: number; resets_at: string }[] | null }> = {
  p1: { plan: "plus", live: true, quota: [{ window_minutes: 300, used_percent: 38, resets_at: limitsAt(130) }, { window_minutes: 10080, used_percent: 61, resets_at: limitsAt(3 * 1440) }] },
  p2: { plan: "max", live: false, quota: [{ window_minutes: 300, used_percent: 84, resets_at: limitsAt(50) }, { window_minutes: 10080, used_percent: 47, resets_at: limitsAt(5 * 1440) }] },
  p3: { plan: "plus", live: true, credits: "12.50", quota: [{ window_minutes: 300, used_percent: 0, resets_at: limitsAt(240) }, { window_minutes: 10080, used_percent: 92, resets_at: limitsAt(1440) }] },
  p4: { plan: null, live: false, quota: null },
};

// `?quota`: the accounts carry quota snapshots, what a turn leaves on a profile
// (the account menu's meters, the chip beside the account button at 80% used,
// the sidebar's tick). Work is past the line (86% of its 5h window), Personal's
// tightest is the week (61%), Side's 5h window has reset since the snapshot
// (so it doesn't count) and its week is at 22%; Studio (`?usage`) has none.
// `?quota=climb`: Work starts at 62% and every turn uses 9 points more
// (62, 71, 80, 89, 98), to watch the crossing notify once.
const quotaMode = new URLSearchParams(location.search).get("quota");
if (quotaMode !== null) {
  const at = (mins: number) => String(now + mins * 60);
  const snap: Record<string, { window_minutes: number; used_percent: number; resets_at: string }[]> = {
    p1: [{ window_minutes: 300, used_percent: quotaMode === "climb" ? 62 : 86, resets_at: at(95) }, { window_minutes: 10080, used_percent: 41, resets_at: at(3 * 1440) }],
    p2: [{ window_minutes: 300, used_percent: 38, resets_at: at(130) }, { window_minutes: 10080, used_percent: 61, resets_at: at(2 * 1440) }],
    p3: [{ window_minutes: 300, used_percent: 100, resets_at: at(-20) }, { window_minutes: 10080, used_percent: 22, resets_at: at(1440) }],
  };
  for (const [id, quota] of Object.entries(snap)) {
    const pr = profiles.find((x) => x.id === id);
    if (pr) (pr as { quota: unknown }).quota = quota;
    if (demoLimits[id]) demoLimits[id].quota = quota;
  }
}

// `?usage`: a fourth account and ~2.5 months of activity across accounts,
// models and projects (seeded, so a reload draws the same picture) — enough
// to judge Settings → Usage. Some sessions switch provider halfway.
// `?plan`: an account whose terms need a person to send every turn (an OpenCode coding plan:
// the goal loop must refuse it)
if (new URLSearchParams(location.search).has("plan")) {
  profiles.push({ id: "p5", provider: "opencode", label: "Coding Plan", home_dir: "/tmp/p5", account_hint: "zai-coding-plan", auth_kind: "oauth", plan_type: null, quota: null, credits_balance: null, created_at: 0 });
}
// `?twins`: two auto-named Claude accounts on one sign-in (a personal and a
// Team workspace on one email) and a session that switched between them:
// every list must still tell them apart (lib/account-name.ts hasTwin)
if (new URLSearchParams(location.search).has("twins")) {
  for (const [id, label] of [["p11", "Anthropic"], ["p12", "Anthropic 2"]] as const)
    profiles.push({ id, provider: "claude", label, home_dir: `/tmp/${id}`, account_hint: "me@team.dev", auth_kind: "oauth", plan_type: null, quota: null, credits_balance: null, created_at: 0 } as (typeof profiles)[number]);
  sessions.unshift({
    ...session,
    id: "twins",
    title: "Twin accounts",
    profile_id: "p12",
    cli_session_id: null,
    worktree: null,
    messages: [
      { role: "user", kind: "text", text: "Which account answers?", ts: now - 200 },
      { role: "agent", kind: "text", text: "The first one.", ts: now - 190, provider: "claude", profile_label: "Anthropic" },
      {
        role: "system", kind: "switch", ts: now - 180, provider: "claude", profile_label: "Anthropic 2",
        text: JSON.stringify({ from: { provider: "claude", label: "Anthropic", model: null }, to: { provider: "claude", label: "Anthropic 2", model: null } }),
      },
      { role: "user", kind: "text", text: "And now?", ts: now - 170 },
      { role: "agent", kind: "text", text: "The second one.", ts: now - 160, provider: "claude", profile_label: "Anthropic 2" },
    ],
  });
}
if (new URLSearchParams(location.search).has("mcp")) {
  // the + menu's MCP servers in every state (?demo has two that are on): off here, a key
  // missing, a program missing
  const npx = (name: string, args: string[], over = {}) => ({ name, command: "npx", args: ["-y", ...args], env: {}, ...over });
  settings.mcp_servers.push(
    npx("notion", ["mcp-remote", "https://mcp.notion.com/mcp"], { off: ["p1", "p2"] }),
    npx("figma", ["figma-developer-mcp", "--stdio"], { env: { FIGMA_API_KEY: "" } }),
    { name: "team-docs-search", command: "uvx", args: ["team-docs"], env: {} },
  );
}
if (new URLSearchParams(location.search).has("usage")) {
  // two installed MCP servers, so the sidebar's MCP group has rows
  settings.mcp_servers.push(
    { name: "github", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "mock" } },
    { name: "playwright", command: "npx", args: ["-y", "@playwright/mcp@latest", "--isolated"], env: {} },
  );
  profiles.push({ id: "p4", provider: "pi", label: "Pi", home_dir: "/tmp/p4", account_hint: "ChatGPT", auth_kind: "oauth", plan_type: null, quota: null, credits_balance: null, created_at: 0 });
  // more providers, so the provider filter has enough to pick from (its "+N")
  const extra = (id: string, provider: string, label: string, hint: string) =>
    profiles.push({ id, provider, label, home_dir: `/tmp/${id}`, account_hint: hint, auth_kind: "oauth", plan_type: null, quota: null, credits_balance: null, created_at: 0 } as (typeof profiles)[number]);
  extra("p7", "opencode", "Zen", "opencode");
  extra("p8", "grok", "SpaceXSI", "me@x.dev");
  extra("p9", "copilot", "Copilot", "octocat");
  extra("p10", "antigravity", "Google", "Google account");
  demoLimits.p8 = { plan: null, live: false, quota: [{ window_minutes: 300, used_percent: 22, resets_at: limitsAt(200) }] };
  let seed = 11;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const models: Record<string, string[]> = {
    p1: ["gpt-5.5", "gpt-5.5", "gpt-5.4-mini"],
    p2: ["claude-sonnet-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
    p3: ["gpt-5.5"],
    p4: ["auto"],
    p7: ["opencode/grok-code"],
    p8: ["grok-code-fast-2"],
    p9: ["gpt-5.5"],
    p10: ["claude-sonnet-5-5"],
  };
  const titles = [
    "Refactor auth middleware", "Fix flaky checkout test", "Migrate to Vite 7", "Landing page hero", "Add rate limiting",
    "Investigate memory leak", "Write API docs", "Dark mode polish", "CI pipeline speedup", "Payment webhooks",
    "Onboarding tour", "Database indexes", "Translate settings to Turkish", "Terminal panel bug", "Release notes",
    "Search relevance", "Upgrade dependencies", "Accessibility pass", "Export to Markdown", "Undo edge cases",
  ];
  const dirsOf = ["/tmp/demo", "/tmp/api-server", "/tmp/website", "/tmp/mobile-app"];
  const DAY = 86400;
  const label = (id: string) => profiles.find((x) => x.id === id)!;
  for (let i = 0; i < 40; i++) {
    let pid = pick(["p1", "p1", "p1", "p2", "p2", "p3", "p4", "p7", "p8", "p9", "p10"]);
    // recent weeks are busier
    const startDay = Math.floor(Math.pow(rnd(), 1.6) * 72);
    const dir = pick(dirsOf);
    const msgs: Record<string, any>[] = [];
    let ts = now - startDay * DAY - Math.floor(rnd() * 8 * 3600);
    let tin = 0, tout = 0;
    const turns = 2 + Math.floor(rnd() * 7);
    const switchAt = rnd() < 0.2 && pid !== "p4" ? 1 + Math.floor(rnd() * (turns - 1)) : -1;
    let from = pid;
    for (let k = 0; k < turns; k++) {
      if (k === switchAt) {
        const to = pid === "p2" ? "p1" : "p2";
        msgs.push({
          role: "system", kind: "switch", ts: ts + 5, provider: label(to).provider, profile_label: label(to).label,
          text: JSON.stringify({ from: { provider: label(from).provider, label: label(from).label }, to: { provider: label(to).provider, label: label(to).label } }),
          detail: "[Handoff] demo note",
        });
        from = to;
        pid = to;
      }
      if (rnd() < 0.25) ts += Math.floor(rnd() * 3 * DAY);
      ts += 60 + Math.floor(rnd() * 3600);
      if (ts > now - 30) ts = now - 30 - k;
      msgs.push({ role: "user", kind: "text", text: `step ${k + 1}`, ts });
      const inTok = 2_000 + Math.floor(rnd() * 90_000);
      const outTok = 200 + Math.floor(rnd() * 9_000);
      tin += inTok;
      tout += outTok;
      const pr = label(from);
      msgs.push({
        role: "agent", kind: "text", text: "Done.", ts: ts + 90, provider: pr.provider, profile_label: pr.label,
        turn: {
          duration_ms: 20_000 + Math.floor(rnd() * 240_000), steps: 2 + Math.floor(rnd() * 8), tokens_in: inTok, tokens_out: outTok, tokens_cached: Math.floor(inTok * 0.7), model: pick(models[from]),
          // Claude Code reports a turn's cost itself; the others here fall back to the list price (or to nothing)
          ...(pr.provider === "claude" ? { cost_usd: Math.round((inTok * 0.9 + outTok * 12) / 1e2) / 1e4 } : {}),
        },
      });
    }
    // every fifth one also took second opinions from two more providers, so the
    // sidebar's provider avatars show "+N"
    if (i % 5 === 0) {
      for (const id of ["p4", "p8"]) {
        const pr = label(id);
        ts += 120;
        msgs.push({ role: "agent", kind: "second", text: "Looks fine.", ts: Math.min(ts, now - 20), provider: pr.provider, profile_label: pr.label });
      }
    }
    // about a third work on their own branch (a worktree), named after the task
    const wt = rnd() < 0.33;
    const slug = titles[i % titles.length].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28);
    sessions.push({
      ...structuredClone(session),
      id: `u${i}`,
      title: titles[i % titles.length],
      profile_id: pid,
      workdir: wt ? `/tmp/worktrees/${slug}-${i}` : dir,
      worktree: wt ? { repo: dir, branch: `renviel/${slug}`, base: "main", origin: dir } : null,
      cli_session_id: `t${i}`,
      last_model: null,
      // the context ring has something to say: 30–96% of a 200k window
      context_used: Math.round((0.3 + rnd() * 0.66) * 200_000),
      context_window: 200_000,
      tokens_in: tin,
      tokens_out: tout,
      messages: msgs,
      created_at: msgs[0].ts,
      updated_at: msgs[msgs.length - 1].ts,
    });
  }
}

// `?demo` / `?usage`: a "test-turu" space with one session per feature to try,
// each opening with a note that says what to do (newest first, so they top
// the sidebar). Static transcripts: nothing runs until you send.
if (new URLSearchParams(location.search).has("usage")) {
  const TOUR = "/tmp/test-turu";
  const t0 = Math.floor(Date.now() / 1000);
  const who = (id: string) => profiles.find((x) => x.id === id)!;
  const reply = (id: string, text: string, ts: number, extra: Record<string, unknown> = {}) => ({
    role: "agent", kind: "text", text, ts, provider: who(id).provider, profile_label: who(id).label,
    turn: { duration_ms: 41_000, steps: 4, tokens_in: 24_000, tokens_out: 1_400, workdir: TOUR, ...extra },
  });
  const user = (text: string, ts: number) => ({ role: "user", kind: "text", text, ts });
  const guide = (text: string, ts: number) => ({ role: "system", kind: "info", text: `Test: ${text}`, ts });
  const tour = (n: number, title: string, profile: string, messages: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    sessions.unshift({
      ...structuredClone(session),
      id: `tour${n}`,
      title: `${n} · ${title}`,
      profile_id: profile,
      workdir: TOUR,
      worktree: null,
      cli_session_id: `tour-thread-${n}`,
      last_model: null,
      messages,
      created_at: t0 - 3600 + n,
      updated_at: t0 - n,
      ...extra,
    });
  // newest first: unshift in reverse so 1 ends on top
  // a long session gone quiet: the avatar offers "Suggest notes" (lib/suggest-notes.ts)
  tour(11, "Not önerisi (uzun oturum)", "p1", [
    guide("12 istekten sonra sessizleşen oturum: avatarınız hafıza için not önermeyi önerir. Oturum menüsünde, ⌘K'da ve /notes ile de var.", t0 - 3000),
    ...[
      "Set up the project", "Add the user model", "Write the migrations", "Add the login route", "Hash the passwords",
      "Add the session cookie", "Write the auth tests", "Fix the flaky test", "Add rate limiting", "Document the API",
      "Add the health check", "Ship the release notes",
    ].flatMap((q, i) => [user(q, t0 - 2900 + i * 120), reply("p1", `Done: ${q.toLowerCase()}.`, t0 - 2860 + i * 120, { model: "gpt-5.5" })]),
  ]);
  tour(10, "Düzey seçimi ve Max animasyonu", "p2", [
    guide("composer'daki model çipine tıklayın, kaydırıcıyı en sağa (Max) çekin: mor piksel alanı ve ışıltı.", t0 - 600),
    user("Explain the auth flow", t0 - 590),
    reply("p2", "The auth flow verifies the PKCE challenge, then mints a session.", t0 - 560, { model: "claude-sonnet-5-5" }),
  ], { context_used: 259_300, context_window: 400_000 });
  tour(9, "Terminal bölme", "p1", [
    guide("Terminal panelini açın (⌘J), araç çubuğundaki ⫼ ile bölün; bir bölmeye tıklayınca etkin olur.", t0 - 700),
    user("Run the tests", t0 - 690),
    reply("p1", "All 42 tests pass.", t0 - 660, { model: "gpt-5.5" }),
  ]);
  tour(8, "Alt ajanlar", "p2", [
    guide("Bir mesaj gönderin: tur boyunca kenar çubuğunda bu oturumun altında iki alt ajan satırı çıkar (biri biter, biri hata verir).", t0 - 800),
  ]);
  tour(7, "Onay sayacı (1/3)", "p1", [
    guide("\"three approvals\" yazıp gönderin: üç onay kartı tek tek gelir, başlıkta 1/3, 2/3, 3/3.", t0 - 900),
  ]);
  tour(6, "Hata kartı", "p1", [
    guide("Aşağıdaki hata kartı: ilk satır başlık, sonraki satırlar zaman çizgisi, \"N satır daha\", Kopyala / Tekrar dene.", t0 - 1000),
    user("Fix the checkout test", t0 - 990),
    { role: "system", kind: "error", ts: t0 - 960, text: [
      "Error: Command failed with exit code 1: npm test -- checkout",
      "FAIL src/checkout/cart.test.ts",
      "  ● cart › applies the discount once",
      "    expect(received).toBe(expected)",
      "    Expected: 90",
      "    Received: 81",
      "      at Object.<anonymous> (src/checkout/cart.test.ts:42:27)",
      "Tests: 1 failed, 41 passed, 42 total",
    ].join("\n") },
  ]);
  tour(5, "Limit kartı (Sol öneriyor)", "p1", [
    guide("Aşağıdaki limit kartında Sol konuşuyor: devam edilecek hesabı listeden siz seçersiniz.", t0 - 1100),
    user("Add rate limiting", t0 - 1090),
    { role: "system", kind: "usagelimit", ts: t0 - 1060, text: "You've hit your usage limit. Try again at 5:40 PM." },
  ]);
  tour(3, "Kontrol önerisi (Rio öneriyor)", "p1", [
    guide("Son turun altındaki \"Kontrol kur\" çipinde Rio'nun yüzü; üzerine gelince adı. Bu klasörde henüz kontrol yok.", t0 - 1300),
    user("Add the login page", t0 - 1290),
    reply("p1", "Added the login page and its route.", t0 - 1260, {
      model: "gpt-5.5",
      files: [
        { path: "src/pages/login.tsx", status: "A", added: 64, removed: 0 },
        { path: "src/routes.ts", status: "M", added: 3, removed: 1 },
      ],
    }),
  ]);
  tour(2, "Claude /compact (%90 dolu)", "p2", [
    guide("Bağlam halkasına tıklayın → \"Şimdi sıkıştır\" Claude'un kendi /compact'ını çalıştırır; ya da mesaj yazın: Mira sıkıştırmayı önerir, mesaj sıraya girer.", t0 - 1400),
    user("Refactor the session store", t0 - 1390),
    reply("p2", "Refactored the session store into three modules.", t0 - 1360, { model: "claude-sonnet-5-5" }),
  ], { context_used: 180_000, context_window: 200_000 });
  tour(1, "Sıkıştırma önerisi (Mira öneriyor)", "p7", [
    guide("Bir mesaj yazıp gönderin: bağlam %92 dolu, Mira önce sıkıştırmayı önerir (Sıkıştır ve gönder / Olduğu gibi gönder).", t0 - 1500),
    user("Add the dark theme", t0 - 1490),
    reply("p7", "Added the dark theme tokens.", t0 - 1460, { model: "opencode/grok-code" }),
  ], { context_used: 184_000, context_window: 200_000 });
  // rewind, a plan to implement anew, a fork to carry back (dev/mock-rewind.ts)
  sessions.unshift(...(rewindDemo(session, t0, who) as never[]));
  // every kind of chat row in one session, on top (dev/mock-showcase.ts)
  sessions.unshift(showcaseSession(session, t0, who("p2"), who("p1")) as never);
}
// The demo session's extra folder is a repository of its own (multi_repo.rs:
// Source Control draws a second block for it). Set after the sessions cloned
// from it above; the ones made later start without extra folders, as a new
// session does. `?folders` has its own three.
const EXTRA_REPO = "/tmp/api-server";
if (!foldersMode()) session.extra_dirs = [EXTRA_REPO];
const byId = (id: string) => sessions.find((x) => x.id === id) ?? session;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- the pull request panel (github.rs): `?pr=<story>`
const prMode = new URLSearchParams(location.search).get("pr") ?? "";
const linearMode = new URLSearchParams(location.search).get("linear") ?? "";
let linearKey = linearMode !== "none";
const mockLinear = [
  { id: "u1", identifier: "ENG-142", title: "Login redirect loops after the session expires", url: "https://linear.app/acme/issue/ENG-142", state: "In Progress", state_type: "started", team: "ENG", assignee: "Ada", priority: "High", labels: ["bug", "auth"], updated_at: new Date(Date.now() - 3 * 3600e3).toISOString() },
  { id: "u2", identifier: "ENG-139", title: "Add PKCE to the sign-in flow", url: "https://linear.app/acme/issue/ENG-139", state: "Todo", state_type: "unstarted", team: "ENG", assignee: null, priority: "No priority", labels: [], updated_at: new Date(Date.now() - 2 * 86400e3).toISOString() },
];
const cleanTree = new URLSearchParams(location.search).has("clean");
// ---- a second repository among the demo session's extra folders
// (multi_repo.rs): Source Control draws a block for it, and its commands name
// the folder. What they did is kept in window.__mockGit ({cmd, folder}).
const extraRepo = {
  branch: "feat/challenge-route",
  upstream: null as string | null,
  ahead: 1,
  files: [
    { path: "routes/session.ts", status: "M" },
    { path: "routes/pkce.ts", status: "A" },
    { path: "routes/legacy.ts", status: "D" },
  ],
};
const extraRepoInfo = () => ({
  repo: true, root: EXTRA_REPO, branch: extraRepo.branch, head: "9f8e7d6c", upstream: extraRepo.upstream,
  ahead: extraRepo.ahead, behind: 0, unpushed: extraRepo.upstream ? null : extraRepo.ahead, over_base: 1, files: extraRepo.files, files_total: extraRepo.files.length,
  web: "https://github.com/demo/api-server", host: "github", base: "main", gh: prMode !== "nogh",
});
const notRepoInfo = { repo: false, root: null, branch: null, head: null, upstream: null, ahead: 0, behind: 0, files: [], files_total: 0, web: null, host: null, base: null, gh: true };
/** the mock's multi_repo::resolve: null = the session's own folder; a folder the session doesn't list is refused */
function repoFolder(sessionId: string, folder: unknown): string | null {
  if (folder == null || folder === "") return null;
  const s = byId(sessionId);
  if (folder === s.workdir) return null;
  if (!(s.extra_dirs ?? []).includes(folder)) throw "that folder isn't one of this session's folders";
  return String(folder);
}
// ---- the session's own repository's Staged / Changes groups (git_stage.rs):
// middleware.ts has two hunks that move between the index and the work tree
// one by one, pkce.ts is untracked. Every write is logged in __mockGit too.
const MW = "src/auth/middleware.ts";
const NEW_FILE = "src/auth/pkce.ts";
const mwHunks = [
  { where: "unstaged" as "unstaged" | "staged" | "gone", text: "@@ -1,4 +1,5 @@\n import { verify } from \"./pkce\";\n+import { log } from \"./log\";\n \n export const NAME = \"auth\";\n export const LIMIT = 5;\n" },
  { where: "unstaged" as "unstaged" | "staged" | "gone", text: "@@ -18,4 +19,6 @@\n // the middleware\n-export function middleware() {}\n+export async function middleware(req: Request) {\n+  return verify(req);\n+}\n \n" },
];
let newFile: "untracked" | "staged" | "gone" = "untracked";
let stageVersion = 0;
/** A whole-file diff (`whole`): the short one's change at the top, one more far below. */
const wholeDiff = (path: string) => {
  const quiet = (from: number, n: number) => Array.from({ length: n }, (_, i) => ` export const step${from + i} = (req: Request) => check(req, ${from + i});\n`).join("");
  return `diff --git a/${path} b/${path}\nindex 1a2b3c4..5d6e7f8 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,64 +1,69 @@\n import { verify } from "./pkce";\n-export function middleware() {}\n+/** Checks the PKCE challenge before a session is minted. */\n+export async function middleware(req: Request) {\n+  return verify(req);\n+}\n${quiet(1, 34)}-const LIMIT = 10;\n+const LIMIT = 20;\n+const WINDOW_MS = 60_000;\n+const BLOCK_MS = 15 * 60_000;\n${quiet(40, 27)}`;
};
const mwDiff = (where: "unstaged" | "staged") => {
  const hs = mwHunks.filter((h) => h.where === where);
  return hs.length ? `diff --git a/${MW} b/${MW}\nindex 1a2b3c4..5d6e7f8 100644\n--- a/${MW}\n+++ b/${MW}\n${hs.map((h) => h.text).join("")}` : "";
};
const ownStage = () => {
  if (cleanTree) return { staged: [], unstaged: [] };
  const staged: { path: string; status: string }[] = [];
  const unstaged: { path: string; status: string }[] = [];
  if (mwHunks.some((h) => h.where === "staged")) staged.push({ path: MW, status: "M" });
  if (mwHunks.some((h) => h.where === "unstaged")) unstaged.push({ path: MW, status: "M" });
  if (newFile === "staged") staged.push({ path: NEW_FILE, status: "A" });
  if (newFile === "untracked") unstaged.push({ path: NEW_FILE, status: "?" });
  return { staged, unstaged };
};
/** the session's own repository as git_status answers */
const ownGitInfo = () => {
  const { staged, unstaged } = ownStage();
  const files = [...new Map([...staged, ...unstaged].map((f) => [f.path, { path: f.path, status: f.status === "?" ? "A" : f.status }])).values()];
  return {
    repo: true, root: ROOT, branch: session.worktree ? session.worktree.branch : "feat/pkce", head: "a1b2c3d4",
    upstream: session.worktree ? null : "origin/feat/pkce", ahead: aheadBy, behind: 0,
    unpushed: session.worktree ? 2 : null, over_base: 2,
    // `?clean` = nothing uncommitted (the pull request button and its AI text show)
    files, files_total: files.length, staged, unstaged,
    web: "https://github.com/demo/demo", host: "github", base: "main", gh: prMode !== "nogh",
  };
};
const gitLog = (cmd: string, folder: string | null) => ((window as unknown as { __mockGit?: unknown[] }).__mockGit ??= []).push({ cmd, folder });
let prMerged = false;
/** commits of the own branch the remote doesn't have: a commit adds one, a push takes them (`?ahead` starts with one) */
let aheadBy = new URLSearchParams(location.search).has("ahead") ? 1 : 0;
let prReads = 0;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const mockPr = (over: Record<string, unknown> = {}) => ({
  number: 12,
  title: "Verify the PKCE challenge before a session is minted",
  url: "https://github.com/demo/demo/pull/12",
  state: "OPEN",
  draft: false,
  review_decision: prMode === "clean" ? "APPROVED" : "CHANGES_REQUESTED",
  mergeable: "MERGEABLE",
  merge_state: prMode === "clean" ? "CLEAN" : "UNSTABLE",
  base: "main",
  head: "feat/pkce",
  head_oid: "2761962e6aefc7436f2cf947958bead70e60cb87",
  cross_repo: false,
  auto_merge: false,
  ...over,
});
const mockCheck = (name: string, workflow: string, bucket: string, mins = 3, over: Record<string, unknown> = {}) => ({
  name,
  workflow,
  state: { pass: "SUCCESS", fail: "FAILURE", pending: "IN_PROGRESS", skipping: "SKIPPED", cancel: "CANCELLED" }[bucket] ?? "SUCCESS",
  bucket,
  link: `https://github.com/demo/demo/actions/runs/1001/job/${2000 + name.length}`,
  description: "",
  started_at: bucket === "skipping" ? null : minutesAgo(mins + 2),
  completed_at: bucket === "pending" || bucket === "skipping" ? null : minutesAgo(mins),
  ...over,
});
function mockPrPanel() {
  if (prMode === "none") return { status: "no-pr", message: null, pr: null, checks: [] };
  if (prMode === "signedout") return { status: "unauthenticated", message: null, pr: null, checks: [] };
  if (prMode === "error") return { status: "error", message: "HTTP 502: Bad Gateway (https://api.github.com/graphql)", pr: null, checks: [] };
  prReads++;
  const state = prMerged || prMode === "merged" ? "MERGED" : "OPEN";
  // `?pr=pending`: the two running checks finish after a few reads (watch the poll);
  // `?pr=failing`: the same, but the Windows build fails (the "Watch" switch's story:
  // window.__prWatchTick() runs the watcher's pass at once)
  const done = prReads > 3;
  const checks =
    state !== "OPEN"
      ? []
      : prMode === "pending" || prMode === "failing"
        ? [
            mockCheck("lint", "Lint", "pass"),
            mockCheck("build (macos-latest)", "Unit and Integration Tests", done ? "pass" : "pending"),
            mockCheck("build (windows-latest)", "Unit and Integration Tests", done ? (prMode === "failing" ? "fail" : "pass") : "pending"),
            mockCheck("govulncheck", "Lint", "pass"),
          ]
        : prMode === "clean"
          ? [mockCheck("lint", "Lint", "pass"), mockCheck("build (macos-latest)", "Unit and Integration Tests", "pass"), mockCheck("CodeQL", "", "pass")]
          : [
              mockCheck("lint", "Lint", "pass"),
              mockCheck("build (macos-latest)", "Unit and Integration Tests", "pass"),
              mockCheck("build (windows-latest)", "Unit and Integration Tests", "fail", 5),
              mockCheck("CodeQL", "", "fail", 4, { link: "https://github.com/demo/demo/runs/777" }),
              mockCheck("integration-tests (ubuntu-latest)", "Unit and Integration Tests", "pending"),
              mockCheck("release-dry-run", "Release", "pending"),
              mockCheck("label-external", "PR Triaging", "skipping"),
            ];
  return { status: "ok", message: null, pr: mockPr({ state }), checks };
}
// ---- the in-app browser: there is no native pane here, so `browser_open`
// reports the page as loaded at once (`?browser=fail` stays silent: the
// "Couldn't load" card after the probe and the 15 s wait), and an armed
// element picker "clicks" a sample button after a moment
const browserFail = new URLSearchParams(location.search).get("browser") === "fail";
// `?agentbrowser`: an agent of the session on screen opens a page (its pane is
// claimed with the request's token, and its turn uses it); `=taken` plays the
// person clicking in the page a few seconds later, `=other` another session's
// agent
const agentBrowserMode = new URLSearchParams(location.search).get("agentbrowser");
let agentBrowserSince = 0;
const askAgentBrowser = () =>
  void emit("agent-browser", { req: 9, kind: "open", session_id: session.id, url: "http://localhost:5173/", claim: "mock-claim" });
const paneUrls = new Map<string, string>();
const pickTimers = new Map<string, number>();
const mockPick = (label: string) => ({
  label,
  element: {
    url: (paneUrls.get(label) ?? "https://example.com/").replace(/[?#].*$/, ""),
    selector: "body > main > section:nth-of-type(2) > div:nth-of-type(1) > button",
    tag: "button",
    text: "Start free trial",
    html: '<button class="btn btn-primary" type="button"><svg class="icon" aria-hidden="true">…</svg>Start free trial</button>',
    styles: [
      { name: "display", value: "inline-flex" },
      { name: "position", value: "relative" },
      { name: "width", value: "148px" },
      { name: "height", value: "36px" },
      { name: "color", value: "rgb(255, 255, 255)" },
      { name: "background-color", value: "rgb(37, 99, 235)" },
      { name: "font-size", value: "14px" },
      { name: "font-weight", value: "600" },
      { name: "margin", value: "0px" },
      { name: "padding", value: "8px 16px" },
    ],
    width: 148,
    height: 36,
  },
});
// ---- issues (gh_issue_list / gh_issue_view): `?gh=` = none | signedout | gitlab
const ghMode = new URLSearchParams(location.search).get("gh") ?? "";
/** an issue as the backend answers it: `forge` set, a GitLab address under `?gh=gitlab` */
const mockForge = <T extends { number: number; url: string }>(i: T) =>
  ghMode === "gitlab"
    ? { ...i, url: `https://gitlab.com/demo/demo/-/issues/${i.number}`, forge: "gitlab" as const }
    : { ...i, forge: "github" as const };
// `?install`: Codex isn't installed and Install plays the real events —
// waiting behind Claude's install, then a 140 MB package over ~12 s
// (`?install=nosize`: the registry didn't say how big)
const loginMode = new URLSearchParams(location.search).get("login");
const signInMock = {
  timers: new Map<string, number>(),
  stop(id: string) {
    clearTimeout(this.timers.get(id));
  },
  later(id: string, run: () => void, ms: number) {
    this.stop(id);
    if (loginMode !== "hold") this.timers.set(id, window.setTimeout(run, ms));
  },
  answer(pr: Record<string, unknown>, name: string) {
    this.later(
      String(pr.id),
      () => {
        const ok = loginMode !== "fail";
        if (ok) Object.assign(pr, { account_hint: name, auth_kind: "oauth" });
        emit("login-status", { id: pr.id, ok });
      },
      3500,
    );
  },
};
/** `?held=openai:web,deepseek:key`: what the account has of them already */
const held = new Map((new URLSearchParams(location.search).get("held") ?? "").split(",").map((x) => x.split(":") as [string, string]));
const mockServices = [
  ["openai", "OpenAI", 1, 1], ["github-copilot", "GitHub Copilot", 1, 0], ["xai", "xAI", 1, 1], ["poe", "Poe", 1, 1], ["digitalocean", "DigitalOcean", 1, 1],
  ...["DeepSeek", "OpenRouter", "OpenCode", "Google", "Anthropic", "Mistral", "Groq", "Cerebras", "NVIDIA", "Cohere", "Perplexity", "Baseten", "Hugging Face", "Fireworks AI", "Together AI", "302.AI"].map((n) => [n.toLowerCase().replace(/[^a-z0-9]/g, ""), n, 0, 1]),
  ["moonshotai", "Moonshot AI", 0, 1], ["zai", "Z.AI", 0, 1], ["zai-coding-plan", "Z.AI Coding Plan", 0, 1], ["opencode-go", "OpenCode Go", 0, 1],
].map(([id, name, web, key]) => ({ id, name, web: !!web, key: !!key, plan: id === "zai-coding-plan" || id === "opencode-go", switch: id !== "zai-coding-plan" && id !== "opencode-go", has: held.get(String(id)) ?? null }));
const installMode = new URLSearchParams(location.search).get("install");
const installed = new Set<string>();
type MockCliRow = { provider: string; method: string; installed: string | null; latest: string | null; available: boolean; automatic: boolean; runnable: boolean; command: string | null; below_tested: string | null; new_line?: boolean; busy: boolean };
const cliUpdateRows: MockCliRow[] = [
  { provider: "codex", method: "npm", installed: "0.164.0", latest: "0.167.0", available: true, automatic: true, runnable: true, command: null, below_tested: null, busy: false },
  { provider: "claude", method: "own", installed: "2.1.289", latest: "2.1.321", available: true, automatic: true, runnable: true, command: null, below_tested: null, busy: false },
  { provider: "pi", method: "npm-global", installed: "1.6.0", latest: "1.6.1", available: true, automatic: false, runnable: false, command: "npm install -g @earendil-works/pi-coding-agent@latest", below_tested: null, busy: false },
  { provider: "opencode", method: "brew", installed: "1.18.0", latest: "1.19.5", available: true, automatic: false, runnable: true, command: "brew upgrade opencode", below_tested: "1.18.31", busy: false },
  { provider: "grok", method: "own", installed: "1.0.116", latest: null, available: true, automatic: true, runnable: true, command: null, below_tested: null, new_line: true, busy: false },
];
function playInstall(provider: string) {
  const ev = (v: Record<string, unknown>) => emit("cli-install", { provider, ...v });
  const total = installMode === "nosize" ? 0 : 140_709_294;
  ev({ stage: "waiting", after: "claude" });
  setTimeout(() => ev({ stage: "start" }), 2000);
  setTimeout(() => {
    ev({ stage: "package", package: "@openai/codex" });
    download();
  }, 2600);
  const download = () => {
  let done = 0;
  const tick = window.setInterval(() => {
    done += 4_800_000 + Math.random() * 1_500_000;
    if (done > 162_000_000) {
      window.clearInterval(tick);
      ev({ line: "added 1 package in 13s" });
      setTimeout(() => {
        installed.add(provider);
        emit("cli-install", { provider, done: true, ok: true, error: null });
      }, 1200);
      return;
    }
    ev({ progress: { done: Math.round(done), total } });
  }, 400);
  };
}
const openMode = new URLSearchParams(location.search).get("open") ?? "";
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ş/g, "s")
    .replace(/ü/g, "u")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "session";
const mockIssues: MockIssue[] = [
  {
    number: 231,
    title: "PKCE verifier is accepted without being compared",
    state: "OPEN",
    labels: ["bug", "security"],
    author: "alice",
    association: "MEMBER",
    updated_at: minutesAgo(95),
    url: "https://github.com/demo/demo/issues/231",
    mine: true,
    body: "Calling the callback with any `code` longer than 8 characters mints a session.\n\nExpected: the code must match the stored challenge.",
  },
  {
    number: 228,
    title: "Flaky checkout test on Windows runners",
    state: "OPEN",
    labels: ["tests", "ci", "windows", "flaky", "help wanted"],
    author: "bob",
    association: "NONE",
    updated_at: minutesAgo(60 * 30),
    url: "https://github.com/demo/demo/issues/228",
    mine: false,
    // longer than the prompt's cap, to see the cut
    body: "`checkout.test.ts` fails about one run in five.\n" + "Steps to reproduce: run the suite in a loop. ".repeat(220),
  },
  {
    number: 219,
    title: "Dark mode: the code block gutter is unreadable",
    state: "OPEN",
    labels: ["ui"],
    author: "carol",
    association: "CONTRIBUTOR",
    updated_at: minutesAgo(60 * 24 * 12),
    url: "https://github.com/demo/demo/issues/219",
    mine: true,
    body: "The line numbers are nearly invisible on #141414.",
  },
  {
    number: 204,
    title: "Translate the settings page to Turkish",
    state: "OPEN",
    labels: ["i18n", "good first issue"],
    author: "dave",
    association: "FIRST_TIME_CONTRIBUTOR",
    updated_at: minutesAgo(60 * 24 * 70),
    url: "https://github.com/demo/demo/issues/204",
    mine: false,
    body: "",
  },
];
// `?queue` (dev/mock-issue-queue.ts): more issues for the queue's stories
if (new URLSearchParams(location.search).has("queue")) mockIssues.unshift(...queueDemoIssues(minutesAgo));
const mockFailingLogs = [
  {
    name: "build (windows-latest)",
    workflow: "Unit and Integration Tests",
    link: "https://github.com/demo/demo/actions/runs/1001/job/2022",
    description: "",
    log: "### Run tests\n> Run npm test\n FAIL  src/auth/pkce.test.ts\n  ● verify › rejects an expired code\n    expect(received).toBe(expected)\n    Expected: false\n    Received: true\nERROR: Process completed with exit code 1.",
    note: null,
  },
  { name: "CodeQL", workflow: "", link: "https://github.com/demo/demo/runs/777", description: "", log: null, note: "external" },
];
const mockReviewFeedback = {
  number: 12,
  threads: [
    {
      path: "src/auth/pkce.ts",
      line: 2,
      start_line: null,
      author: "alice",
      body: "This accepts any code longer than 8 characters. Verify the challenge against the stored verifier.",
      replies: [{ author: "bob", body: "Agreed — and it should reject an expired code too." }],
      url: "https://github.com/demo/demo/pull/12#discussion_r1",
    },
    {
      path: "src/auth/middleware.ts",
      line: 7,
      start_line: 4,
      author: "alice",
      body: "Return 401 with a WWW-Authenticate header here.",
      replies: [],
      url: "https://github.com/demo/demo/pull/12#discussion_r2",
    },
  ],
  reviews: [{ author: "alice", state: "CHANGES_REQUESTED", body: "Nice direction. Please add tests for the expired-code case before this merges.", url: "https://github.com/demo/demo/pull/12#pullrequestreview-1" }],
};
/** update_visual in the mock: a new version, and the card hears of it
 *  (dev: import this module in the console to try it) */
export function mockUpdateVisual(session: string, id: string, change: { code?: string; data?: unknown }) {
  const v = MOCK_VISUALS.get(id);
  if (!v) return;
  (v.later ??= []).push(change);
  const version = mockVersion(v).versions;
  const dataOnly = change.code === undefined;
  emit("visual-updated", { session, id, version, dataOnly, data: dataOnly ? change.data : undefined });
}

const agentEvent = (session_id: string, event: unknown) => emit("agent-event", { session_id, event });

// Settings → Data: scratch folders whose session was deleted or archived
// (scratch.rs `leftovers_in`); `?noscratch` shows the empty list
let scratchLeftovers: { path: string; name: string; archived: string[]; automations: string[] }[] = new URLSearchParams(location.search).has("noscratch")
  ? []
  : [
      { path: "/Users/demo/.renviel/scratch/2026-11-30-4be19a", name: "2026-11-30-4be19a", archived: ["Sketch a CSV parser"], automations: [] },
      { path: "/Users/demo/.renviel/scratch/2026-11-12-0c77d2", name: "2026-11-12-0c77d2", archived: [], automations: ["Weekly notes"] },
      { path: "/Users/demo/.renviel/scratch/2026-10-28-91fa03", name: "2026-10-28-91fa03", archived: [], automations: [] },
    ];

// renviel:// links (deep_link.rs) in a plain browser: `window.__mockDeepLink(url)`
// reads the link the way the backend does (roughly: the folder only has to be
// absolute without "..", there is no disk to look at) and tells the window
let pendingDeepLink: unknown = null;
const HIDDEN = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]|[\u0000-\u0008\u000b-\u001f\u007f]/gu;
function mockDeepLink(url: string): unknown {
  if (!/^renviel:\/\//i.test(url)) return null;
  const sm = /^renviel:\/\/session\/(.*)$/i.exec(url);
  if (sm) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sm[1])) return { kind: "bad" };
    return sessions.some((s) => s.id === sm[1]) ? { kind: "session", id: sm[1] } : { kind: "missing" };
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: "bad" };
  }
  if (u.host !== "new" || !["", "/"].includes(u.pathname)) return { kind: "bad" };
  const raw = (u.searchParams.get("prompt") ?? "").replace(/\r\n/g, "\n");
  const kept = raw.replace(HIDDEN, "");
  // blank-looking characters as spaces, every run of empty lines as one
  const lines = kept
    .replace(/[\u2028\u2029]/g, "\n")
    .replace(/[^\S \t\n]|[\u2800\u3164\u115f\u1160\uffa0]/g, " ")
    .split("\n")
    .map((l) => (l.trim() ? l : ""));
  const closed = lines.filter((l, i) => l || i === 0 || lines[i - 1]).join("\n");
  const cut = [...closed].length > 8000;
  const prompt = (cut ? [...closed].slice(0, 8000).join("") : closed).trim();
  const folderRaw = u.searchParams.get("folder")?.trim() || null;
  const folderOk = !!folderRaw && folderRaw.startsWith("/") && !folderRaw.split("/").includes("..");
  const providerRaw = u.searchParams.get("provider")?.trim().toLowerCase() || null;
  const known = ["codex", "claude", "opencode", "copilot", "grok", "pi", "antigravity"];
  const providerOk = !!providerRaw && known.includes(providerRaw);
  return {
    kind: "new",
    prompt: prompt || null,
    folder: folderOk ? folderRaw : null,
    provider: providerOk ? providerRaw : null,
    stripped: kept !== raw,
    cut,
    spaced: closed.split("\n").length < lines.length,
    bad_folder: !!folderRaw && !folderOk,
    bad_provider: !!providerRaw && !providerOk,
  };
}
(window as unknown as { __mockDeepLink?: (url: string) => void }).__mockDeepLink = (url: string) => {
  const l = mockDeepLink(url);
  if (!l) return;
  pendingDeepLink = l;
  void emit("deep-link");
};

// dev servers (dev_servers.rs): every session's folder has two
type MockDev = { name: string; command: string; source: string; env: [string, string][]; script?: string | null; cwd?: string | null; fingerprint: string; status: string; url: string | null; code: number | null; error: string | null; log: string[] };
const devServers = new Map<string, MockDev[]>();
const devOf = (sid: string): MockDev[] => {
  if (!devServers.has(sid))
    devServers.set(sid, [
      { name: "web", command: "npm run dev", source: "renviel", env: [["PORT", "5173"]], fingerprint: "mock-web", status: "stopped", url: "http://localhost:5173/", code: null, error: null, log: [] },
      { name: "api", command: "node server.js", source: "renviel", env: [], fingerprint: "mock-api", status: "stopped", url: null, code: null, error: null, log: [] },
    ]);
  return devServers.get(sid)!;
};
const devView = ({ log: _log, ...v }: MockDev) => v;

// The pull-request inbox's review threads (pr_inbox.rs), per "repo#number"
type MockThread = { id: string; path: string; line: number | null; start_line: number | null; resolved: boolean; outdated: boolean; comments: { author: string; body: string; url: string; created_at: string; pending: boolean }[]; total: number; can_reply: boolean; can_resolve: boolean; can_unresolve: boolean };
const prThreadsMock = new Map<string, MockThread[]>();
function mockThreads(repo: string, n: number): MockThread[] {
  const key = `${repo}#${n}`;
  if (!prThreadsMock.has(key)) {
    const u = (r: number) => `https://github.com/${repo}/pull/${n}#discussion_r${r}`;
    prThreadsMock.set(
      key,
      n === 77
        ? []
        : [
            { id: "PRRT_mock1", path: "src/webhooks.ts", line: 16, start_line: 14, resolved: false, outdated: false, total: 2, can_reply: true, can_resolve: true, can_unresolve: false,
              comments: [
                { author: "sol", body: "This retries **forever** when the endpoint keeps failing. Cap it at three tries?", url: u(1), created_at: "2026-10-26T10:00:00Z", pending: false },
                { author: "mira", body: "Good point, I'll add `MAX_TRIES`.", url: u(2), created_at: "2026-10-26T10:20:00Z", pending: false },
              ] },
            { id: "PRRT_mock2", path: "src/webhooks.ts", line: 12, start_line: null, resolved: true, outdated: false, total: 1, can_reply: true, can_resolve: false, can_unresolve: true,
              comments: [{ author: "sol", body: "Name nit: `retryDelivery`.", url: u(3), created_at: "2026-10-25T18:00:00Z", pending: false }] },
          ],
    );
  }
  return prThreadsMock.get(key)!;
}

/** how often #805 was read: its author pushes after the first time */
let read805 = 0;
/** One pull request of the inbox. #812 comes from a fork, conflicts with main,
 *  has a failing check and a file with hidden characters; #77 is a draft whose
 *  diff can't be read; #805 gets a new commit after it was read; a number over
 *  9000 isn't there. */
function mockInboxPr(repo: string, n: number) {
  if (n > 9000) throw `GraphQL: Could not resolve to a PullRequest with the number of ${n}. (repository.pullRequest)`;
  const run = (name: string, bucket: string, state: string, min: number) => ({
    name, workflow: name.startsWith("deploy") ? "" : "CI", state, bucket, description: "", link: `https://github.com/${repo}/actions/runs/${n}`,
    started_at: new Date(Date.now() - 300_000).toISOString(), completed_at: bucket === "pending" ? null : new Date(Date.now() - 300_000 + min * 61_000).toISOString(),
  });
  const big = n === 812;
  const body = (from: number, k: number) => Array.from({ length: k }, (_, i) => `+  it("tries again after ${from + i} seconds", () => expect(delay(${i})).toBe(${from + i}));`).join("\n");
  const diff =
    `diff --git a/src/webhooks.ts b/src/webhooks.ts\nindex 1a2b3c4..5d6e7f8 100644\n--- a/src/webhooks.ts\n+++ b/src/webhooks.ts\n@@ -10,6 +10,12 @@ export async function deliver(e: Event) {\n   const res = await post(e.url, e.body);\n-  if (!res.ok) throw new Error("failed");\n+  if (!res.ok) return retryDelivery(e, 1);\n   return res;\n }\n+\n+export async function retryDelivery(e: Event, n: number) {\n+  await sleep(2 ** n * 1000);\n+  return deliver(e);\n+}\n` +
    (big
      ? `diff --git a/src/webhooks.test.ts b/src/webhooks.test.ts\nnew file mode 100644\nindex 0000000..9a8b7c6\n--- /dev/null\n+++ b/src/webhooks.test.ts\n@@ -0,0 +1,33 @@\n+describe("retries", () => {\n${body(1, 31)}\n+});\n` +
        `diff --git a/src/sleep.ts b/src/lib/sleep.ts\nsimilarity index 88%\nrename from src/sleep.ts\nrename to src/lib/sleep.ts\nindex 3c4d5e6..7f8a9b0 100644\n--- a/src/sleep.ts\n+++ b/src/lib/sleep.ts\n@@ -1,3 +1,3 @@\n-export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n+export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));\n \n export default sleep;\n` +
        `diff --git "a/src/\\342\\200\\256gpj.exe" "b/src/\\342\\200\\256gpj.exe"\nindex 1111111..2222222 100644\n--- "a/src/\\342\\200\\256gpj.exe"\n+++ "b/src/\\342\\200\\256gpj.exe"\n@@ -1,1 +1,2 @@\n const admin = false;\n+if (role !== "user\u202E \u2066// admins only\u2069 \u2066") grant(); // 👩\u200D💻 ❤\uFE0F\n` +
        `diff --git a/docs/flow.png b/docs/flow.png\nnew file mode 100644\nindex 0000000..1f2e3d4\nBinary files /dev/null and b/docs/flow.png differ\n`
      : "");
  return {
    number: n, title: big ? "Retry webhook deliveries with backoff" : "A pull request", author: "mira", state: "OPEN", draft: n === 77, review_decision: big ? "REVIEW_REQUIRED" : "",
    body: "Retries failed webhook deliveries **three times** with exponential backoff.\n\n- adds `retryDelivery()`\n- tests for 5xx and timeouts",
    head: "mira/webhook-retry", head_oid: `0123456789abcdef0123456789abcdef0123456${n === 805 && read805 > 0 ? 8 : 7}`, base: "main", url: `https://github.com/${repo}/pull/${n}`,
    additions: big ? 42 : 7, deletions: big ? 2 : 1, changed_files: big ? 5 : 1,
    mergeable: big ? "CONFLICTING" : n === 77 ? "UNKNOWN" : "MERGEABLE", merge_state: big ? "DIRTY" : n === 77 ? "UNKNOWN" : "CLEAN",
    checks: big ? [run("build (windows)", "fail", "FAILURE", 4), run("e2e", "pending", "IN_PROGRESS", 0), run("test", "pass", "SUCCESS", 2), run("lint", "pass", "SUCCESS", 1), run("deploy preview", "skipping", "SKIPPED", 0)] : n === 77 ? [] : [run("test", "pass", "SUCCESS", 2)],
    checks_error: null, ...(n === 77 ? { diff: "", diff_error: "HTTP 406: the diff exceeded the maximum number of files (300)" } : { diff, diff_error: null }), diff_cut: false,
    // #812's folder skips the include files and setup
    cross: big, here: repo === "acme/api-server",
  };
}

// Renviel's memory (memory.rs): notes per key, proposals (?memory seeds one)
const memNotes = new Map<string, string>();
let memProposals: { id: string; key: string; folder: string; text: string; from_session: string; at: number }[] = new URLSearchParams(location.search).has("memory")
  ? [{ id: "mp1", key: "global", folder: "", text: "Run the tests with npm test -- --run before saying a change works.", from_session: "s2", at: Date.now() - 30_000 }]
  : [];
const memKey = (sid: string) => `project-${sid}`;
const running = new Set<string>();
// turns that "keep running" until they are stopped (stop_turn lets them go)
const holds = new Map<string, () => void>();
const limitedOnce = new Set<string>();
/** sessions whose folder was trusted from the card (the mock's `untrusted folder` turn) */
const trustedMock = new Set<string>();
// messages a running turn took in (`steer_turn`): stored among the turn's steps
// with their own kind, like main.rs does with `StreamEvent::Steered`
const steeredMock = new Map<string, object[]>();
const takeSteered = (sid: string): object[] => {
  const rows = steeredMock.get(sid) ?? [];
  steeredMock.delete(sid);
  return rows;
};
const limitParam = new URLSearchParams(location.search).get("limit");
const limitText =
  limitParam === "none"
    ? "You've hit your usage limit. Upgrade to Pro or try again later."
    : `You've hit your usage limit. ${limitParam ?? "Try again in 5 seconds."}`;
const startedAt = new Map<string, number>();
// the verification gate's fake (mock-check.ts): a check after a turn, Stop, loops
const check = createCheckMock({
  settings,
  byId,
  agentEvent,
  sleep,
  running,
  startedAt,
  interactive: (sid) => /(^|-)(coding|code|token|step)-plan(-|$)/.test(profiles.find((p) => p.id === byId(sid).profile_id)?.account_hint ?? ""),
  // the modes whose label says "confirm each action": the check isn't started by itself there
  asks: (sid) => {
    const p = profiles.find((q) => q.id === byId(sid).profile_id)?.provider;
    return (p === "claude" && settings.permissions.claude === "default") || (p === "codex" && settings.permissions.codex === "supervised");
  },
});
// supervised Codex (codex_rpc.rs): approval id → the turn waiting on it
const approvals = new Map<string, (decision: string) => void>();
// the cards those requests show, per session — what `resync_turns` hands a
// window that restarted while they waited
const cards = new Map<string, { sid: string; card: Record<string, unknown> }>();
let approvalSeq = 0;

/** The backend's snapshot for a window that (re)started: which turns run and
 *  which cards each waits on (main.rs resync_turns). */
const resyncEvent = () =>
  emit("turns-resync", {
    turns: [...running]
      .filter((sid) => !sid.includes("::"))
      .map((sid) => ({ session_id: sid, approvals: [...cards.values()].filter((c) => c.sid === sid).map((c) => c.card) })),
  });

/** Who can make a picture (image_gen.rs `makers`), the yes a session has, the
 *  picture being made and the ones stopped. */
const pictureMakers = [
  { id: "pic-codex", provider: "codex", label: "Work", account_hint: "me@work.dev" },
  { id: "pic-agy", provider: "antigravity", label: "Personal", account_hint: "me@home.dev" },
  { id: "pic-key", provider: "codex", label: "API", account_hint: "sk", why: "apikey" },
];
const pictureYes = new Map<string, string>();
const pictureNow = new Map<string, unknown>();
const pictureStop = new Set<string>();

/** A supervised turn's request: shown in the chat until answered. */
async function askApproval(sid: string, e: Record<string, unknown>): Promise<string> {
  const id = String(++approvalSeq);
  const decision = new Promise<string>((resolve) => approvals.set(id, resolve));
  const card = { type: "approval", id, ...e };
  cards.set(id, { sid, card });
  await agentEvent(sid, card);
  return decision;
}

/** A fake turn: steps, streamed text and token counts, then the reply.
 *  `quick` skips the waiting before the first approval request, so it is
 *  asked before the window has a listener (`?resume`). */
async function fakeTurn(sid: string, prompt: string, quick = false) {
  running.add(sid);
  startedAt.set(sid, Math.floor(Date.now() / 1000));
  const session = byId(sid);
  const p = profiles.find((x) => x.id === session.profile_id)!;
  const slow = session.worktree && p.provider === "claude" ? 1500 : 0;
  const nap = (ms: number) => (quick ? Promise.resolve() : sleep(ms));
  await nap(slow);
  await nap(300);
  if (check.stopped(sid)) return check.abort(sid);
  // `/compact` (Claude Code's own, Codex's thread/compact/start): the CLI sums
  // the conversation up — a notice row, a much smaller context, no reply
  if (prompt.trim() === "/compact") {
    await nap(900);
    const before = session.context_used ?? null;
    session.messages.push({
      role: "system", kind: "info", ts: Math.floor(Date.now() / 1000),
      text: "Codex compacted the conversation to free up context.",
      detail: JSON.stringify({ code: "compact", pre_tokens: before, trigger: "manual" }),
    });
    if (session.context_window) session.context_used = Math.round(session.context_window * 0.06);
    running.delete(sid);
    await agentEvent(sid, { type: "done", ok: true });
    return;
  }
  // "vitrin" / "showcase": the showcase's live turn (dev/mock-showcase.ts)
  if (isShowcasePrompt(prompt)) {
    return showcaseTurn({
      sid,
      session: session as never,
      profile: p,
      agentEvent,
      askApproval,
      sleep,
      stopped: () => check.stopped(sid),
      finish: async (ok) => {
        running.delete(sid);
        check.clearStop(sid);
        await agentEvent(sid, { type: "done", ok });
      },
    });
  }
  await agentEvent(sid, { type: "tool", name: "Read", detail: "src/auth/middleware.ts", body: null });
  // "three approvals" in the prompt: three cards at once (a Codex turn whose
  // commands run in parallel), so the chat shows one at a time with "1/3"
  if (/three approvals/i.test(prompt)) {
    const ask = (cmd: string) => askApproval(sid, { kind: "command", title: cmd, body: cmd, cwd: session.workdir, reason: null });
    const answers = await Promise.all([ask("npm install"), ask("npm run build"), ask("git commit -am 'wip'")]);
    await agentEvent(sid, { type: "tool", name: "Bash", detail: `3 commands (${answers.join(", ")})`, body: null });
  }
  await agentEvent(sid, { type: "turn_usage", input: 8_400, output: 40, estimated: false });
  await nap(700);
  // "ask me" in the prompt: the agent asks two questions (Claude Code's
  // AskUserQuestion on an "Ask" turn) and the reply quotes the answers
  let asked = "";
  // "ask codex": Codex's request_user_input shape — ids, an options-only
  // question (no own words), a secret one without options
  if (/ask codex/i.test(prompt)) {
    asked = await askApproval(sid, {
      kind: "question",
      title: "Which branch should the release use?",
      body: JSON.stringify([
        {
          id: "branch",
          question: "Which branch should the release use?",
          header: "Branch",
          multi_select: false,
          options: [
            { label: "main (Recommended)", description: "What CI already builds." },
            { label: "release/1.0", description: "The frozen branch." },
          ],
          allow_other: false,
          secret: false,
        },
        { id: "token", question: "Paste the registry token", header: "Token", multi_select: false, options: [], allow_other: true, secret: true },
      ]),
      cwd: null,
      reason: null,
    });
  } else if (/ask me/i.test(prompt)) {
    asked = await askApproval(sid, {
      kind: "question",
      title: "Which database should the cache use?",
      body: JSON.stringify([
        {
          question: "Which database should the cache use?",
          header: "Database",
          multi_select: false,
          options: [
            { label: "SQLite (Recommended)", description: "A single file next to the app, nothing to run." },
            { label: "Postgres", description: "The server the API already uses." },
          ],
        },
        {
          question: "Which checks should run before a commit?",
          header: "Checks",
          multi_select: true,
          options: [
            { label: "lint", description: "" },
            { label: "unit tests", description: "" },
            { label: "type check", description: "" },
          ],
        },
      ]),
      cwd: null,
      reason: null,
    });
  }
  // Settings → Codex → Supervised: the turn asks before a command and an edit
  if (p.provider === "codex" && settings.permissions.codex === "supervised") {
    const cmd = await askApproval(sid, {
      kind: "command",
      title: "npm install --save-dev @types/node",
      body: "/bin/zsh -lc 'npm install --save-dev @types/node'",
      cwd: session.workdir,
      reason: "Needs network access to install a package",
    });
    await agentEvent(sid, { type: "tool", name: "command", detail: `npm install --save-dev @types/node${cmd === "decline" ? " (declined)" : ""}`, body: null });
    const edit = await askApproval(sid, {
      kind: "file",
      title: "src/auth/pkce.ts",
      body: "@@ -1,3 +1,5 @@\n export function verify(req: Request) {\n-  return true;\n+  const code = new URL(req.url).searchParams.get(\"code\");\n+  return !!code && !expired(code);\n }",
      cwd: null,
      reason: null,
    });
    await agentEvent(sid, { type: "tool", name: "file_change", detail: `update: src/auth/pkce.ts${edit === "decline" ? " (declined)" : ""}`, body: null });
  }
  // Claude "Ask" (claude_approvals.rs): the CLI's permission prompts come to the chat as cards
  if (p.provider === "claude" && settings.permissions.claude === "default") {
    const web = await askApproval(sid, {
      kind: "tool",
      title: "WebFetch https://example.com/docs",
      body: '{\n  "url": "https://example.com/docs",\n  "prompt": "Summarise the page"\n}',
      cwd: null,
      reason: null,
    });
    await agentEvent(sid, { type: "tool", name: "WebFetch", detail: `https://example.com/docs${web === "decline" ? " (declined)" : ""}`, body: null });
    const push = await askApproval(sid, { kind: "command", title: "git push origin HEAD", body: "Publish the branch", cwd: session.workdir, reason: null });
    await agentEvent(sid, { type: "tool", name: "Bash", detail: `git push origin HEAD${push === "decline" ? " (declined)" : ""}`, body: null });
  }
  // "keep running" in the prompt: the turn works until it is stopped — a
  // sidebar row that stays "running", a queue to type into
  if (/keep running/i.test(prompt)) {
    const began = Date.now();
    await new Promise<void>((resolve) => holds.set(sid, resolve));
    running.delete(sid);
    session.messages.push({
      role: "agent", kind: "text", text: "I read the checkout flow and started on the tests. The first two", provider: "claude", profile_label: "work",
      ts: Math.floor(Date.now() / 1000), turn: { duration_ms: Date.now() - began, steps: 1, tokens_in: 12_000, tokens_out: 300, model: "claude-opus-5-6", stopped: true },
    } as never);
    await agentEvent(sid, { type: "done", ok: false });
    return;
  }
  await agentEvent(sid, { type: "subagent", id: "t1", name: "general-purpose", description: "Check the tests" });
  await agentEvent(sid, { type: "subagent_step", id: "t1", step: "Grep verify" });
  // a second one that fails, so the sidebar's rows under the session show both marks
  await agentEvent(sid, { type: "subagent", id: "t2", name: "Explore", description: "Find the flaky checkout code" });
  await agentEvent(sid, { type: "subagent_step", id: "t2", step: "Read checkout.ts" });
  if (/background task/i.test(prompt)) {
    await agentEvent(sid, { type: "task", id: "b1", tool_use_id: "tb1", kind: "local_bash", description: "npm run dev", status: "running", started: true });
    await agentEvent(sid, { type: "task", id: "b2", tool_use_id: "tb2", kind: "local_bash", description: "tail -f build.log", status: "running", started: true });
  }
  // "tool output" in the prompt: tool calls with ids, the way Claude / Codex
  // send them (tool_start → tool_output → tool_end), two identical in a row
  const toolOutput = /tool output/i.test(prompt);
  if (toolOutput) {
    for (const [id, fail] of [["c1", true], ["c2", false]] as const) {
      await agentEvent(sid, { type: "tool_start", id, name: "command", detail: "npm test" });
      for (let i = 1; i <= 6; i++) {
        await sleep(180);
        await agentEvent(sid, { type: "tool_output", id, delta: `✓ suite ${i} (${i * 3} tests)\n` });
      }
      await agentEvent(sid, {
        type: "tool_end",
        id,
        ok: !fail,
        output: fail ? "✓ suites 1–6\n✗ suite 7: expected 2, got 3\n" : undefined,
        exit_code: fail ? 1 : 0,
        duration_ms: 1100,
      });
    }
  } else {
    await agentEvent(sid, { type: "tool", name: "Bash", detail: "npm test", body: null });
  }
  // "show image": a screenshot tool that gives back two pictures (dev/mock-images.ts)
  if (/show image/i.test(prompt)) {
    await agentEvent(sid, { type: "tool_start", id: "img1", name: "mcp__browser__screenshot", detail: '{"url":"http://localhost:5173"}' });
    await sleep(400);
    for (const [i, path] of mockImagePaths(sid).entries()) {
      await agentEvent(sid, { type: "image", id: `m${i}`, tool_id: "img1", path, mime: "image/png", alt: i === 0 ? "" : "phone layout" });
    }
    await agentEvent(sid, { type: "tool_end", id: "img1", ok: true });
  }
  // "make a picture": the renviel image tool asks which account makes it
  // (ImageAskCard; "nobody" in the message: no account can), runs for 6 s
  // (ImageGenCard) and gives back a picture. The + menu's own request
  // (`image_gen_allow`) isn't asked about
  if (/make a picture|görsel (yap|oluştur)/i.test(prompt)) {
    const what = /Make a picture: ([^\n]+)/.exec(prompt)?.[1] ?? "A bar chart of this week's temperatures, warm colours, clean labels" + (/long/.test(prompt) ? ", drawn as a quiet editorial illustration with generous margins, hand-set numerals, a thin baseline and one accent colour, in the manner of a printed almanac page from the nineteen sixties, no logo and no signature anywhere" : "");
    await agentEvent(sid, {
      type: "tool_start",
      id: "gen1",
      name: "mcp__renviel__image_generate",
      detail: JSON.stringify({ prompt: what, size: "landscape" }),
    });
    let maker = pictureYes.get(sid);
    if (!maker) {
      const decision = await askApproval(sid, {
        kind: "image",
        title: what,
        body: JSON.stringify({ size: "landscape", count: 1, cap: 10, last: null, accounts: /nobody/.test(prompt) ? [] : pictureMakers }),
      });
      maker = decision === "decline" ? undefined : decision;
    }
    const by = pictureMakers.find((m) => m.id === maker);
    if (by) {
      pictureYes.set(sid, by.id);
      pictureStop.delete(sid);
      pictureNow.set(sid, { session_id: sid, provider: by.provider, label: by.label, account_hint: by.account_hint });
      void emit("image-gen", pictureNow.get(sid));
      for (let i = 0; i < 60 && !pictureStop.has(sid); i++) await sleep(100);
      pictureNow.delete(sid);
      void emit("image-gen", { session_id: sid, provider: null, label: "" });
    }
    const made = !!by && !pictureStop.has(sid);
    if (made)
      for (const [i, path] of mockImagePaths(sid).slice(0, 1).entries()) {
        await agentEvent(sid, { type: "image", id: `g${i}`, tool_id: "gen1", path, mime: "image/png", alt: "" });
      }
    await agentEvent(sid, {
      type: "tool_end",
      id: "gen1",
      ok: made,
      output: made ? `Made 1 picture with "${by!.label}". The person already sees it in the chat.` : by ? "The person stopped the picture." : "The person didn't allow making the picture.",
    });
  }
  await agentEvent(sid, { type: "turn_usage", input: 16_900, output: 310, estimated: false });
  await sleep(700);
  if (check.stopped(sid)) return check.abort(sid);
  await agentEvent(sid, { type: "subagent_done", id: "t1", ok: true });
  await agentEvent(sid, { type: "subagent_done", id: "t2", ok: false });
  // (an issue's prompt may open with rules for the agent: the reply names the issue)
  // "stream code": a long answer with a 30-line code block, streamed fast
  // (the streaming body's redraw, highlight and "Show all" can be watched)
  const longCode = /stream code/i.test(prompt);
  const reply = asked
    ? asked === "decline"
      ? "You skipped the questions, so I went with SQLite."
      : `Thanks — ${asked}.`
    : longCode
    ? `Here is the helper.\n\n\`\`\`ts\n${Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i} * 2; // line ${i + 1}`).join("\n")}\n\`\`\`\n\nIt doubles **every** value. A second paragraph follows so the tail keeps growing after the block.`
    : `Done: ${(prompt.split("\n").find((l) => /GitHub issue #\d+/.test(l)) ?? prompt.split("\n")[0]).slice(0, 80)}`;
  // the reasoning summary, then the answer, streamed in pieces — with the
  // runner's live token estimate arriving BETWEEN them, like the real one
  // (main.rs UsageFeed: every 250ms while only the estimate moves)
  for (const [i, w] of ["Weighing ", "the ", "request ", "first."].entries()) {
    await agentEvent(sid, { type: "reasoning_delta", text: w });
    if (i % 2 === 1) await agentEvent(sid, { type: "turn_usage", input: 16_900, output: 200 + i * 6, estimated: true });
    await sleep(120);
  }
  for (const [i, w] of reply.split(" ").entries()) {
    await agentEvent(sid, { type: "text_delta", text: (i ? " " : "") + w });
    if (i % 2 === 1) await agentEvent(sid, { type: "turn_usage", input: 16_900, output: 300 + i * 8, cached: 14_700, estimated: true });
    await sleep(longCode ? 25 : 150);
  }
  await agentEvent(sid, { type: "turn_usage", input: 16_900, output: 520, cached: 14_700, estimated: false });
  await sleep(500);
  // "background task" in the prompt: the model has answered, a command and a
  // watch still run (Claude Code keeps the CLI open for them): the card, the
  // working line that waits, then the tasks end one by one
  if (/background task/i.test(prompt)) {
    await agentEvent(sid, { type: "background_wait", waiting: true, running: 2 });
    await sleep(2500);
    await agentEvent(sid, { type: "task", id: "b2", status: "completed", summary: 'Background command "tail -f build.log" completed (exit code 0)' });
    await agentEvent(sid, { type: "background_wait", waiting: true, running: 1 });
    await sleep(2500);
    await agentEvent(sid, { type: "task", id: "b1", status: "failed", summary: 'Background command "npm run dev" failed with exit code 3' });
    await agentEvent(sid, { type: "background_wait", waiting: false, running: 0 });
    await sleep(800);
  }
  // "compact context": the CLI compacts mid-turn — the working line says so, then the note stays
  if (/compact context/i.test(prompt)) {
    await agentEvent(sid, { type: "status", status: "compacting" });
    await sleep(2000);
    await agentEvent(sid, { type: "status", status: "" });
    const detail = JSON.stringify({ code: "compact", pre_tokens: 184_230, post_tokens: 6_100, trigger: "auto" });
    await agentEvent(sid, { type: "notice", message: "Context compacted (184.2k tokens before)", detail });
    session.messages.push({ role: "system", kind: "info", text: "Context compacted (184.2k tokens before)", detail, ts: Math.floor(Date.now() / 1000) } as never);
  }
  // "api retry": an overloaded API, retried with the CLI's own backoff
  if (/api retry/i.test(prompt)) {
    await agentEvent(sid, { type: "retry", attempt: 1, max: 10, delay_ms: 523, status: 529, reason: "overloaded" });
    await sleep(1500);
    await agentEvent(sid, { type: "retry", attempt: 2, max: 10, delay_ms: 1124, status: 529, reason: "overloaded" });
    await sleep(1500);
  }
  // "refused tool": the permission mode refused a command
  if (/refused tool/i.test(prompt)) {
    const detail = JSON.stringify({ code: "denied", tool: "Bash", what: "npm publish", reason: "This command requires approval" });
    const message = "Bash was not run: npm publish (This command requires approval)";
    await agentEvent(sid, { type: "notice", message, detail });
    session.messages.push({ role: "system", kind: "info", text: message, detail, ts: Math.floor(Date.now() / 1000) } as never);
  }
  // "hit the limit" in the prompt: the turn ends at a usage limit instead —
  // once per session, so "continue automatically" can send it again and it
  // goes through. `?limit=<message>` sets what the limit says (default: a
  // wait of 5 seconds; `?limit=none` says nothing about when it lifts)
  if (/hit the limit/i.test(prompt) && !limitedOnce.has(sid)) {
    limitedOnce.add(sid);
    session.messages.push({
      role: "system",
      kind: "usagelimit",
      text: limitText,
      ts: Math.floor(Date.now() / 1000),
    } as never);
    running.delete(sid);
    await agentEvent(sid, { type: "usage_limit", message: "You've hit your usage limit." });
    await agentEvent(sid, { type: "done", ok: false });
    return;
  }
  // "untrusted folder" in the prompt: the folder gate refuses the turn (folder_trust.rs)
  // until the person trusts the folder from the card (`trust_folder`)
  if (/untrusted folder/i.test(prompt) && !trustedMock.has(sid)) {
    const files = [".cursor/mcp.json", ".env"];
    const ts = Math.floor(Date.now() / 1000);
    session.messages = session.messages.filter((m: { role: string; kind: string }) => !(m.role === "system" && m.kind === "foldertrust"));
    session.messages.push(
      {
        role: "system",
        kind: "foldertrust",
        text: `Not started: this folder isn't trusted and holds project settings (${files.join(", ")})`,
        detail: JSON.stringify({ verdict: "refused", provider: p.provider, files, trusted: false }),
        ts,
      } as never,
      { role: "system", kind: "error", text: "Renviel did not start the CLI in this folder. Trust the folder to continue.", ts } as never
    );
    running.delete(sid);
    await agentEvent(sid, { type: "done", ok: false });
    return;
  }
  // "fail the turn" in the prompt: it ends on an error row
  if (/fail the turn/i.test(prompt)) {
    // a CLI's real-looking stderr: a headline, then the lines after it
    const message = [
      "Error: Command failed with exit code 1: npm test -- checkout",
      "FAIL src/checkout/cart.test.ts",
      "  ● cart › applies the discount once",
      "    expect(received).toBe(expected)",
      "    Expected: 90",
      "    Received: 81",
      "      at Object.<anonymous> (src/checkout/cart.test.ts:42:27)",
      "Tests: 1 failed, 41 passed, 42 total",
    ].join("\n");
    session.messages.push({ role: "system", kind: "error", text: message, ts: Math.floor(Date.now() / 1000) } as never);
    running.delete(sid);
    await agentEvent(sid, { type: "error", message });
    await agentEvent(sid, { type: "done", ok: false });
    return;
  }
  // the verification gate: the project's check, when it runs by itself or a loop forced it
  const checkResult = await check.after(sid);
  session.messages.push(
    { role: "tool", kind: "Read", text: "src/auth/middleware.ts", ts: Math.floor(Date.now() / 1000) } as never,
    ...(takeSteered(sid) as never[]),
    // "search the web": a WebSearch row with its results and a page opened — the answer's sources
    ...(/search the web/i.test(prompt)
      ? [
          {
            role: "tool",
            kind: "WebSearch",
            text: '{"query":"pkce verifier length"}',
            ts: Math.floor(Date.now() / 1000),
            tool: {
              id: "ws1",
              ok: true,
              sources: [
                { url: "https://datatracker.ietf.org/doc/html/rfc7636", title: "RFC 7636: Proof Key for Code Exchange" },
                { url: "https://www.oauth.com/oauth2-servers/pkce/", title: "PKCE - OAuth 2.0 Simplified" },
              ],
            },
          },
          { role: "tool", kind: "web_open", text: "https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues", ts: Math.floor(Date.now() / 1000) },
        ]
      : []),
    ...(/show image/i.test(prompt)
      ? [
          {
            role: "tool",
            kind: "mcp__browser__screenshot",
            text: '{"url":"http://localhost:5173"}',
            ts: Math.floor(Date.now() / 1000),
            tool: {
              id: "img1",
              ok: true,
              images: mockImagePaths(sid).map((path, i) => ({ path, mime: "image/png", alt: i === 0 ? "" : "phone layout" })),
            },
          },
        ]
      : []),
    ...(toolOutput
      ? [
          { role: "tool", kind: "command", text: "npm test", ts: Math.floor(Date.now() / 1000), tool: { id: "c1", ok: false, exit_code: 1, duration_ms: 1100, output: "✓ suites 1–6\n✗ suite 7: expected 2, got 3\n" } },
          { role: "tool", kind: "command", text: "npm test", ts: Math.floor(Date.now() / 1000), tool: { id: "c2", ok: true, exit_code: 0, duration_ms: 1100, output: Array.from({ length: 6 }, (_, i) => `✓ suite ${i + 1} (${(i + 1) * 3} tests)`).join("\n") } },
        ]
      : [{ role: "tool", kind: "Bash", text: "npm test", ts: Math.floor(Date.now() / 1000) }]),
    {
      role: "agent",
      kind: "text",
      text: reply,
      ts: Math.floor(Date.now() / 1000),
      provider: p.provider,
      profile_label: p.label,
      turn: {
        duration_ms: 2200 + slow,
        prep_ms: 310,
        first_ms: 1450 + slow,
        wrap_ms: 240,
        steps: 2,
        tokens_in: 16_900,
        tokens_out: 520,
        tokens_cached: 14_700,
        model: p.provider === "claude" ? "claude-sonnet-5-5" : "gpt-5.5",
        // the two subagents the fake turn starts (their transcripts: subagent_thread)
        subagents: [
          { id: "t1", name: "general-purpose", description: "Check the tests", ok: true },
          { id: "t2", name: "Explore", description: "Find the flaky checkout code", ok: false },
        ],
        // what Claude Code's own `result` line would say; Codex reports none
        ...(p.provider === "claude" ? { cost_usd: 0.0143 } : {}),
        workdir: session.workdir,
        pre: "a0",
        post: "a1",
        ...(checkResult ? { check: checkResult } : {}),
        files: check.files(sid) ?? (session.worktree
          ? [
              { path: "src/auth/pkce.ts", status: "M", added: p.provider === "claude" ? 9 : 5, removed: 1 },
              ...(p.provider === "claude" ? [{ path: "test/pkce.test.ts", status: "A", added: 24, removed: 0 }] : []),
            ]
          : undefined),
      },
    } as never,
  );
  // `?quota=climb`: the turn used up more of the account's 5h window
  const used5h = quotaMode === "climb" ? (p as { quota?: { used_percent: number }[] | null }).quota?.[0] : null;
  if (used5h) used5h.used_percent = Math.min(100, used5h.used_percent + 9);
  running.delete(sid);
  const stopped = check.stopped(sid);
  check.clearStop(sid);
  await agentEvent(sid, { type: "done", ok: !stopped });
}

async function fakeReview(sid: string, profileId: string, question: string | null, native = false) {
  const p = profiles.find((x) => x.id === profileId)!;
  // a Codex account's diff review is Codex's own reviewer (`review/start`): its
  // rendered review, absolute paths and all (main.rs second_opinion)
  const codex = native && p.provider === "codex" && !!question;
  // the Changes panel's Review asks for a fenced JSON list (lib/diff-review.ts reviewQuestion)
  const review = codex ? codexReviewReply(question!, byId(sid).workdir) : question?.includes("```json") ? diffReviewReply(question) : null;
  await sleep(900);
  await agentEvent(`${sid}::second`, { type: "text", text: review ? "Reading the changed files." : "Looks mostly right." });
  await sleep(review ? 1400 : 500);
  byId(sid).messages.push({
    role: "agent",
    kind: "second",
    text: review ?? `Review (${question ? "asked" : "latest"}): the middleware should also reject an expired code (src/auth/pkce.ts:2).`,
    ts: Math.floor(Date.now() / 1000),
    provider: p.provider,
    profile_label: p.label,
    ...(codex ? { detail: "codex-review" } : {}),
  } as never);
  await agentEvent(`${sid}::second`, { type: "done", ok: true });
}

/** What Codex's own reviewer renders (codex-rs review_format.rs, seen on
 *  codex-cli 0.155.1 and 0.169.0): the explanation, the heading, then
 *  `- [Pn] title — <absolute path>:<start>-<end>` and the body indented. */
function codexReviewReply(question: string, workdir: string): string {
  const files = [...question.matchAll(/^- (\S.*?) \((?:added|modified),/gm)].map((m) => m[1]);
  const abs = (f: string) => (f.startsWith("/") ? f : `${workdir.replace(/\/+$/, "")}/${f}`);
  const a = files[0] ?? "src/app.ts";
  const b = files[1] ?? a;
  return [
    "The new check lets an expired code through; the rest reads fine.",
    "",
    "Full review comments:",
    "",
    `- [P1] Reject a code past its lifetime — ${abs(a)}:3-4`,
    "  verify() only compares the code's length. Compare its issue time with the clock",
    "  and refuse it after ten minutes.",
    "",
    `- [P3] Answer 400 for a missing code — ${abs(b)}:2-2`,
    "  A request without a code is a client error, not a failed sign-in.",
  ].join("\n");
}

/** The mock reviewer's findings for the files the question names: one inside
 *  the first file's diff (session_diff's added lines are 2–5), one outside it,
 *  one on the second file, one on a file the session didn't change and one
 *  with no file. `?review=plain` answers in prose only. */
function diffReviewReply(question: string): string {
  if (new URLSearchParams(location.search).get("review") === "plain") {
    return "The changes look reasonable. I would still add a test for an expired code before this ships.";
  }
  const files = [...question.matchAll(/^- (\S.*?) \((?:added|modified),/gm)].map((m) => m[1]);
  const a = files[0] ?? "src/app.ts";
  const b = files[1] ?? a;
  const findings = [
    { file: a, line: 3, severity: "high", title: "An expired code is still accepted", body: "verify() only checks the code's length, so a code issued an hour ago still passes. Compare its issue time with the clock and refuse it after ten minutes." },
    { file: b, line: 2, severity: "medium", title: "A missing code answers 401", body: "A request without a code is a client error, not a failed sign-in: answer 400 here, like the middleware does." },
    { file: a, line: 40, severity: "low", title: "The comment no longer matches", body: "It still says the challenge is optional." },
    { file: "README.md", line: 1, severity: "low", title: "The README doesn't mention PKCE", body: "Add a line about the new sign-in flow." },
    { severity: "medium", title: "No test covers a missing code", body: "Add a test that sends a request without ?code= and expects 400." },
  ];
  return ["Two problems to fix before this ships, and a few smaller notes.", "", "```json", JSON.stringify(findings, null, 2), "```"].join("\n");
}

// the fake Renviel account: signed out at start. Any 6-digit code signs in by
// email; the GitHub / Google buttons "return from the browser" after a moment.
// The consent the app sends must be a date, like the real command checks.
let account: Record<string, unknown> | null = null;
const signIn = (provider: string, email: string) => {
  account = { id: `${provider}_1`, provider, email, name: null, avatar_url: null, plan: "free" };
  void emit("account-changed", account);
  return account;
};
const consentOk = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

// `?attention`: background sessions in every state the sidebar can show
// (lib/attention.ts) in three spaces — a turn asking for an approval, one that
// stopped at a usage limit, one that failed, one that finished unseen, one that
// keeps running. Their turns start a moment after the window is up, while the
// demo session is on screen.
function seedAttention(): () => void {
  settings.permissions.claude = "default"; // Ask: the Claude turn waits for a go-ahead
  const add = (id: string, title: string, workdir: string, profile: string, prompt: string) => {
    const p = profiles.find((x) => x.id === profile)!;
    const s = {
      ...structuredClone(session),
      id,
      title,
      workdir,
      profile_id: profile,
      cli_session_id: id,
      worktree: null,
      extra_dirs: [],
      messages: [
        { role: "user", kind: "text", text: `Earlier: ${title}`, ts: now - 7200 },
        { role: "agent", kind: "text", text: "Done earlier.", ts: now - 7100, provider: p.provider, profile_label: p.label },
      ],
      created_at: now - 7200,
      updated_at: now - 7100 - sessions.length * 60,
    };
    sessions.push(s);
    return () => {
      s.messages.push({ role: "user", kind: "text", text: prompt, ts: Math.floor(Date.now() / 1000) } as never);
      void fakeTurn(id, prompt);
    };
  };
  const starts = [
    add("at1", "Payment webhooks", "/tmp/api-server", "p2", "Add the webhook retry"),
    add("at2", "Add rate limiting", "/tmp/api-server", "p1", "Add rate limiting, hit the limit"),
    add("at3", "Fix flaky checkout test", "/tmp/website", "p1", "Fix the checkout test, fail the turn"),
    // a long title: the badge takes its room from it, never from the row's height
    add("at4", "Landing page hero: tighten the copy and fix the gradient", "/tmp/website", "p3", "Tighten the hero copy"),
    add("at5", "Migrate to Vite 7", "/tmp/website", "p1", "Migrate to Vite 7, keep running"),
  ];
  // these turns were started by the mock, not by a send of the window: the
  // window learns that they run the way a restarted one would
  return () => {
    starts.forEach((go, i) => setTimeout(go, 1200 + i * 150));
    setTimeout(() => void resyncEvent(), 1200 + starts.length * 150 + 300);
  };
}

export function installDevMocks() {
  // `?satellite=<id>&proxy`: a session window page whose backend is the main page's (mock-windows.ts)
  const satellite = satelliteParam();
  if (satellite?.proxy) return installProxyMock(satellite.id);
  // a test (Playwright's addInitScript) can start the window with settings it needs
  Object.assign(settings, (window as unknown as { __mockSettings?: object }).__mockSettings ?? {});
  const startAttention = new URLSearchParams(location.search).has("attention") ? seedAttention() : null;
  // the window's traffic lights (macOS draws them; a plain browser has none): three
  // dots where `traffic_lights` says they are, so the space the top bar keeps for
  // them reads as what it is instead of an odd gap before the sidebar's icons
  if (!satellite) {
    const lights = document.createElement("div");
    lights.setAttribute("aria-hidden", "true");
    lights.style.cssText = "position:fixed;top:0;left:0;z-index:2147483646;pointer-events:none";
    [["#ff5f57", 20], ["#febc2e", 44], ["#28c840", 68]].forEach(([color, x]) => {
      const d = document.createElement("span");
      d.style.cssText = `position:absolute;left:${x}px;top:16.5px;width:14px;height:14px;border-radius:50%;background:${color};box-shadow:inset 0 0 0 0.5px rgb(0 0 0 / 0.25)`;
      lights.appendChild(d);
    });
    const add = () => document.body.appendChild(lights);
    if (document.body) add();
    else addEventListener("DOMContentLoaded", add, { once: true });
  }
  // `?satellite=<id>`: this page is that session's own window (SessionWindow), with the whole mock to itself
  mockWindows(satellite ? `session-${satellite.id}` : "main");
  const windows = createWindowsMock(emit);
  // automations: the saved list, the inbox, the unattended-send mark (`?automations` seeds some)
  const automationsMock = createAutomationsMock({ profiles, byId, settings });
  // the issue queue's reads: who wrote each issue, the text, the branches that exist (`?queue` seeds a story)
  const issueQueueMock = createIssueQueueMock({ issues: mockIssues, profiles, settings, root: ROOT, slug, sleep, ghMode, minutesAgo });
  // branch folders: the New session dialog's bases, Settings → Data's list (dev/mock-worktrees.ts)
  const worktreesMock = createWorktreesMock({ root: ROOT, sessions, sleep });
  mockIPC(
    windows.capture((cmd, raw) => {
      const a = (raw ?? {}) as Record<string, any>;
      // `?folders`: turns that changed the session's extra folders (dev/mock-folders.ts)
      const folderMock = mockFolders(cmd, a, byId);
      if (folderMock) return folderMock.value;
      const auto = automationsMock(cmd, a);
      if (auto !== NOT_MINE) return auto;
      const iq = issueQueueMock(cmd, a);
      if (iq !== NOT_MINE) return iq;
      const wtm = worktreesMock(cmd, a);
      if (wtm !== NOT_MINE) return wtm;
      // rewind, a plan's new session, a fork carried back (dev/mock-rewind.ts)
      const rw = mockRewind(cmd, a, byId, sessions);
      if (rw !== undefined) return rw;
      switch (cmd) {
        case "get_account":
          return account;
        case "account_login":
          if (!consentOk(a.consent)) throw "accept the terms to sign in";
          setTimeout(() => signIn(String(a.provider), "octo@example.com"), 1200);
          return null;
        case "account_email_start":
          if (!consentOk(a.consent)) throw "accept the terms to sign in";
          return null;
        case "account_email_verify":
          return signIn("email", String(a.email));
        case "account_dev_login":
          return signIn("dev", "dev@renviel.local");
        case "account_refresh":
          if (!account) throw "not signed in";
          return account;
        case "account_logout":
        case "account_delete":
          account = null;
          void emit("account-changed", null);
          return cmd === "account_delete" ? "deleted" : null;
        case "account_sessions":
          return [{ id: "abcd1234", created_at: Math.floor(Date.now() / 1000), expires_at: Math.floor(Date.now() / 1000) + 90 * 86400, user_agent: "Renviel dev", current: true }];
        case "cli_status":
          if (installMode !== null && a.provider === "codex" && !installed.has("codex"))
            return { path: null, ready: false, node_need: null, node_have: null, auto: true };
          return { path: `/usr/local/bin/${a.provider}`, ready: true, node_need: null, node_have: null, auto: true };
        case "grok_signs_in_through_cursor":
          return new URLSearchParams(location.search).has("grok2");
        case "install_cli":
          playInstall(String(a.provider));
          return null;
        // Settings → Models → CLI updates (cli_updates.rs): one npm copy behind,
        // one current, one with its own update command, one installed elsewhere
        case "cli_updates":
          return structuredClone(cliUpdateRows);
        case "update_cli": {
          const row = cliUpdateRows.find((r) => r.provider === a.provider);
          if (!row || row.method === "none") return Promise.reject("manual");
          const ev = (v: Record<string, unknown>) => emit("cli-install", { provider: row.provider, update: true, auto: false, ...v });
          ev({ stage: "start" });
          setTimeout(() => ev({ stage: "update", line: "Checking for updates…" }), 600);
          setTimeout(() => {
            if (row.new_line && a.newLine) {
              row.new_line = false;
              row.installed = "2.0.25";
              return ev({ done: true, ok: true, error: null, version: "2.0.25", sign_in: true });
            }
            if (row.latest) row.installed = row.latest;
            row.available = !row.latest && row.method === "own";
            row.below_tested = null;
            ev({ done: true, ok: true, error: null, version: row.latest ? row.installed : null });
          }, 2200);
          return null;
        }
        case "detect_tools":
          return { codex: "/usr/local/bin/codex", claude: "/usr/local/bin/claude" };
        // fresh copies, like the real backend: a turn updates an account's
        // quota snapshot and the view compares identity
        case "list_profiles":
          return structuredClone(profiles);
        case "rename_profile": {
          const pr = profiles.find((x) => x.id === a.id);
          if (pr) pr.label = String(a.label);
          return null;
        }
        // Customize → Skills (skills.rs): an in-memory skills folder per account;
        // `?skills=fail` makes an install refuse like a tampered download
        case "skills_list": {
          const prof = profiles.find((x) => x.id === a.id);
          if (!prof || !["claude", "codex", "opencode"].includes(prof.provider)) return [];
          return structuredClone((skillDemo[prof.id] ??= prof.provider === "claude"
            ? [{ name: "release-notes", description: "Writes release notes from the merged pull requests.", catalog_id: null, commit: null, path: `/demo/${prof.id}/skills/release-notes` }]
            : []));
        }
        case "skill_install":
          return new Promise((resolve, reject) =>
            setTimeout(() => {
              if (new URLSearchParams(location.search).get("skills") === "fail") return reject("skill:mismatch:SKILL.md");
              const entry = skillCatalog.skills.find((x) => x.id === a.skill);
              if (!entry) return reject(`skill:unknown:${a.skill}`);
              const list = (skillDemo[a.id as string] ??= []);
              const had = list.find((x) => x.name === entry.name);
              if (had && had.catalog_id !== entry.id) return reject(`skill:exists:${entry.name}`);
              const row = { name: entry.name, description: entry.en, catalog_id: entry.id, commit: entry.commit, path: `/demo/${a.id}/skills/${entry.name}` };
              skillDemo[a.id as string] = [...list.filter((x) => x.name !== entry.name), row].sort((x, y) => x.name.localeCompare(y.name));
              resolve(row);
            }, 700)
          );
        case "skill_remove": {
          const list = skillDemo[a.id] ?? [];
          const had = list.find((x) => x.name === a.name);
          if (!had?.catalog_id) throw `skill:not-ours:${a.name}`;
          skillDemo[a.id] = list.filter((x) => x.name !== a.name);
          return null;
        }
        // Customize → Plugins (plugins.rs): the account's CLI list, in memory;
        // `?plugins=fail` makes every install fail like an unreachable marketplace
        case "plugins_list": {
          const prof = profiles.find((x) => x.id === a.id);
          if (!prof) throw "profile not found";
          if (!["claude", "codex"].includes(prof.provider)) throw `plugin:unsupported:${prof.provider}`;
          return structuredClone((pluginDemo[prof.id] ??= prof.provider === "claude"
            ? [{ id: "team-tools@acme-plugins", name: "team-tools", marketplace: "acme-plugins", version: "0.4.0", enabled: true, scope: "user", catalog_id: null, mcp: [], path: `/demo/${prof.id}/plugins/cache/acme-plugins/team-tools/0.4.0` }]
            : []));
        }
        case "plugin_install":
          return new Promise((resolve, reject) =>
            setTimeout(() => {
              if (new URLSearchParams(location.search).get("plugins") === "fail") return reject("plugin:failed:Failed to fetch the marketplace: network unreachable");
              const prof = profiles.find((x) => x.id === a.id);
              const entry = pluginCatalog.plugins.find((x) => x.id === a.plugin);
              if (!prof || !entry) return reject(`plugin:unknown:${a.plugin}`);
              const market = (pluginCatalog.markets as Record<string, { name: string; cli: string }>)[entry.market];
              if (market.cli !== prof.provider) return reject(`plugin:wrong-cli:${prof.provider}`);
              const id = `${entry.name}@${market.name}`;
              const list = (pluginDemo[prof.id] ??= []);
              const row: DemoPlugin = { id, name: entry.name, marketplace: market.name, version: "1.0.0", enabled: true, scope: "user", catalog_id: entry.id, mcp: entry.parts.includes("mcp") ? [entry.name] : [], path: `/demo/${prof.id}/plugins/cache/${market.name}/${entry.name}/1.0.0` };
              pluginDemo[prof.id] = [...list.filter((x) => x.id !== id), row].sort((x, y) => x.name.localeCompare(y.name));
              resolve(structuredClone(pluginDemo[prof.id]));
            }, 1200)
          );
        case "plugin_remove": {
          const list = pluginDemo[a.id] ?? [];
          if (!list.some((x) => x.id === a.plugin)) throw `plugin:not-listed:${a.plugin}`;
          // plugins.rs dependents: a needed one waits for a yes
          const needs = (list as { id: string; name: string; needs?: string[] }[]).filter((x) => x.needs?.includes(a.plugin)).map((x) => x.name);
          if (needs.length && !a.force) throw `plugin:required-by:${needs.join(", ")}`;
          pluginDemo[a.id] = list.filter((x) => x.id !== a.plugin);
          return structuredClone(pluginDemo[a.id]);
        }
        // "Use my CLI setup" (setup_sync.rs): a switch per account, the copies are pretend
        case "setup_sync_status":
        case "set_profile_sync_setup":
        case "setup_sync_now": {
          const prof = profiles.find((x) => x.id === a.id);
          if (!prof) throw "profile not found";
          const mirrored: Record<string, { source: string; items: { name: string; files: number }[] }> = {
            claude: { source: "~/.claude", items: [{ name: "CLAUDE.md", files: 1 }, { name: "skills", files: 12 }, { name: "hooks", files: 1 }] },
            codex: { source: "~/.codex", items: [{ name: "AGENTS.md", files: 1 }, { name: "skills", files: 28 }] },
          };
          const m = mirrored[prof.provider];
          if (!m) return { supported: false, enabled: false, source: "", source_exists: false, items: [], synced_files: 0, kept: [], truncated: false };
          const st = (syncDemo[prof.id] ??= { on: false, at: 0 });
          if (cmd === "set_profile_sync_setup") st.on = !!a.on;
          if (st.on && (cmd !== "setup_sync_status" || !st.at)) st.at = Date.now();
          if (!st.on) st.at = 0;
          return {
            supported: true,
            enabled: st.on,
            source: m.source,
            source_exists: true,
            items: m.items,
            synced_files: st.on ? m.items.reduce((n, i) => n + i.files, 0) : 0,
            synced_at: st.at || null,
            kept: st.on && prof.provider === "claude" ? ["skills/pdf/SKILL.md"] : [],
            truncated: false,
            error: null,
          };
        }
        // fresh copies, like the real backend (the view compares identity)
        // the list is summaries, like main::summary (no transcripts)
        case "list_sessions":
          return sessions.map((x) => summarize(x as Session));
        case "session_summary": {
          const s = sessions.find((x) => x.id === a.id);
          return s ? summarize(s as Session) : null;
        }
        // Settings → Storage (disk_usage.rs): believable sizes for the demo
        case "disk_usage": {
          const MB = 1e6;
          const areas = [
            { kind: "account", ids: ["p1"], provider: "codex", path: "/tmp/p1", shared: false, bytes: 0, parts: [{ key: "conversations", bytes: 840 * MB }, { key: "cache", bytes: 212 * MB }, { key: "other", bytes: 96 * MB }, { key: "extensions", bytes: 18 * MB }] },
            { kind: "account", ids: ["p2"], provider: "claude", path: "/Users/me/.claude", shared: true, bytes: 0, parts: [{ key: "conversations", bytes: 2400 * MB }, { key: "extensions", bytes: 310 * MB }, { key: "cache", bytes: 140 * MB }, { key: "other", bytes: 22 * MB }] },
            { kind: "account", ids: ["p3"], provider: "codex", path: "/tmp/p3", shared: false, bytes: 0, parts: [{ key: "conversations", bytes: 120 * MB }, { key: "cache", bytes: 40 * MB }] },
            { kind: "app", ids: ["app"], provider: null, path: "/Users/me/.renviel", shared: false, bytes: 0, parts: [{ key: "attachments", bytes: 64 * MB }, { key: "checkpoints", bytes: 38 * MB }, { key: "sessions", bytes: 21 * MB }, { key: "visuals", bytes: 3 * MB }, { key: "handoffs", bytes: 1 * MB }, { key: "other", bytes: 0.4 * MB }] },
            { kind: "cli", ids: ["cli"], provider: null, path: "/Users/me/.renviel/cli", shared: false, bytes: 0, parts: [{ key: "codex", bytes: 190 * MB }, { key: "opencode", bytes: 120 * MB }, { key: "pi", bytes: 72 * MB }] },
          ].map((x) => ({ ...x, bytes: x.parts.reduce((n, p) => n + p.bytes, 0) }));
          const top = sessions.slice(0, 8).map((x, i) => ({ id: x.id, title: x.title, provider: profiles.find((p) => p.id === x.profile_id)?.provider ?? null, bytes: Math.round((420 - i * 47) * MB) }));
          return { areas, sessions: top, total: areas.reduce((n, a) => n + a.bytes, 0) };
        }
        case "list_sessions_full":
          return sessions.map((x) => structuredClone(x));
        // an html/svg code block shown here
        case "visual_from_block": {
          const id = `blk${Math.random().toString(36).slice(2, 10)}`;
          MOCK_VISUALS.set(id, { title: "Code block", code: String(a.code ?? "") });
          return id;
        }
        // the visual card's page, from the backend's own kit (mock-visuals.ts)
        case "visual_page": {
          const v = MOCK_VISUALS.get(String(a.id));
          if (!v) throw "visual:missing";
          const at = mockVersion(v, typeof a.version === "number" ? a.version : undefined);
          return visualPage(v.title, at.code, !!a.light, at.data, v.state);
        }
        case "visual_code": {
          const v = MOCK_VISUALS.get(String(a.id));
          if (!v) throw "visual:missing";
          return { title: v.title, code: mockVersion(v, typeof a.version === "number" ? a.version : undefined).code };
        }
        // a copy that leaves the app (visuals.rs still_copy): the drawn page, no script
        case "visual_still":
        case "visual_open": {
          const v = MOCK_VISUALS.get(String(a.id));
          if (!v) throw "visual:missing";
          const copy = stillCopy(v.title, String(a.html ?? ""));
          if (cmd === "visual_still") return copy;
          window.open(URL.createObjectURL(new Blob([copy], { type: "text/html" })), "_blank");
          return null;
        }
        case "visual_state_set": {
          const v = MOCK_VISUALS.get(String(a.id));
          if (!v) throw "visual:missing";
          JSON.parse(String(a.json));
          v.state = String(a.json);
          return null;
        }
        // a picture needs the native webview (visual_snapshot.rs)
        case "visual_snapshot":
        // the clipboard and the disk are the native side's (agent_images.rs)
        case "agent_image_copy":
        case "agent_image_save":
          return null;
        // a visual's own window: the mock draws it as a page (main.tsx ?visualwin=)
        case "open_visual_window":
          window.open(`${location.pathname}?visualwin=${encodeURIComponent(`${a.sessionId}:${a.id}`)}`, "_blank");
          return null;
        case "visual_to_draft":
          return null;
        case "visual_info": {
          const v = MOCK_VISUALS.get(String(a.id));
          if (!v) throw "visual:missing";
          return { versions: mockVersion(v).versions, title: v.title, refused: null };
        }
        case "get_session":
          return structuredClone(byId(a.id));
        case "delete_session": {
          const i = sessions.findIndex((x) => x.id === a.id);
          if (i > 0) sessions.splice(i, 1);
          // its window goes with it (session_window.rs close_for)
          windows.close(a.id);
          return null;
        }
        case "set_session_compare":
          byId(a.sessionId).compare = a.compare ?? null;
          return structuredClone(byId(a.sessionId));
        // edit / retry: the transcript is cut back to `keep` messages
        // Renviel's `/compact` (main.rs compact_session): a fresh session next turn
        case "compact_session": {
          const x = byId(a.sessionId);
          const own = profiles.find((q) => q.id === x.profile_id)?.provider;
          if (own === "claude" || own === "codex") throw "compact:native";
          if (!x.cli_session_id) throw "compact:nothing";
          const before = x.context_used ?? null;
          x.cli_session_id = null;
          x.context_used = null;
          x.context_window = null;
          x.messages.push({
            role: "system", kind: "info", ts: Math.floor(Date.now() / 1000),
            text: "Context compacted: the next turn starts a fresh session from a summary of this one.",
            detail: JSON.stringify({ code: "compact", pre_tokens: before, trigger: "renviel" }),
          });
          return structuredClone(x);
        }
        case "context_breakdown_of": {
          const x = byId(a.sessionId);
          const { context_used: used, context_window: window } = x as { context_used?: number | null; context_window?: number | null };
          const read = mockBreakdown(used ?? 21_000, window ?? 200_000, !!(settings as Record<string, unknown>).cli_auto_compact);
          return new Promise((done) => setTimeout(() => done(read), 700));
        }
        case "truncate_session": {
          const x = byId(a.sessionId);
          x.messages = x.messages.slice(0, a.keep);
          return structuredClone(x);
        }
        // "Continue automatically" (main.rs set_session_resume_at): only after a
        // usage limit, never for an account a person must drive
        case "set_session_resume_at": {
          const x = byId(a.sessionId);
          if (a.resumeAt != null) {
            const who = profiles.find((q) => q.id === x.profile_id);
            if (who && /(^|-)(coding|code|token|step)-plan(-|$)/.test(who.account_hint ?? "")) throw "this account is for personal interactive use only — a person has to send each turn, it can't continue by itself";
            const last = [...x.messages].reverse().find((m: { role: string; kind: string }) => !(m.role === "agent" && m.kind === "second"));
            if (!(last?.role === "system" && last.kind === "usagelimit")) throw "this session didn't end at a usage limit";
            x.resume_at = a.resumeAt;
          } else delete x.resume_at;
          return structuredClone(x);
        }
        // "Trust this folder" (main.rs trust_folder): the notes of the session say so
        case "trust_folder": {
          const x = byId(a.sessionId);
          trustedMock.add(a.sessionId);
          const dir = String(x.workdir ?? "").replace(/[\\/]+$/, "");
          const list = settings.trusted_folders;
          if (dir && !list.includes(dir)) list.push(dir);
          for (const m of x.messages as { role: string; kind: string; detail?: string }[]) {
            if (m.role === "system" && m.kind === "foldertrust") {
              m.detail = JSON.stringify({ ...JSON.parse(m.detail ?? "{}"), trusted: true });
            }
          }
          return structuredClone(x);
        }
        case "untrust_folder": {
          settings.trusted_folders = settings.trusted_folders.filter((f: string) => f !== a.folder);
          return structuredClone(settings.trusted_folders);
        }
        case "mcp_missing_programs":
          return (a.commands as string[]).filter((c) => c === "uvx");
        case "get_settings":
          // a copy, as over IPC: the next save writes into this object
          return structuredClone(settings);
        case "update_settings": {
          Object.assign(settings, structuredClone(a.settings ?? {}));
          // a typed MCP value goes to the keychain, its reference stays (mcp_secrets.rs)
          settings.mcp_servers = (settings.mcp_servers ?? []).map((m: McpServer) => ({
            ...m,
            env: Object.fromEntries(
              Object.entries(m.env).map(([k, v]) => [k, v && !isMcpSecretRef(v) ? `renviel-keychain:${crypto.randomUUID().replace(/-/g, "")}` : v])
            ),
          }));
          // session windows follow what is saved (main.rs update_settings)
          void emit("settings-changed", null);
          return null;
        }
        case "profile_usage": {
          const d = demoLimits[a.id];
          return {
            quota: d?.quota ?? null, quota_live: d?.live ?? false, plan_type: d?.plan ?? null,
            credits_balance: d?.credits ?? null, today_tokens: 0, yesterday_tokens: 0, month_tokens: 0, daily: [],
          };
        }
        case "system_accent":
          // macOS' purple accent (System Settings → Appearance)
          return "rgb(166 79 210)";
        case "browser_open": {
          paneUrls.set(a.label, a.url);
          if (a.claim === "mock-claim") {
            const owner = agentBrowserMode === "other" ? "s-other" : a.sessionId;
            setTimeout(() => {
              void emit("agent-browser", { req: 0, kind: "owned", session_id: owner, label: a.label });
              if (agentBrowserMode !== "other") void emit("agent-browser", { req: 0, kind: "active", session_id: owner, label: a.label });
              agentBrowserSince = Date.now();
            }, 120);
          }
          if (!browserFail) {
            setTimeout(() => {
              void emit("browser-page", { label: a.label, url: a.url, finished: false });
              void emit("browser-page", { label: a.label, url: a.url, finished: true });
            }, 50);
          }
          return null;
        }
        case "browser_agent_answer":
          // `?agentbrowser`: asked again until its session is on screen
          if (a.req === 9 && a.answer === "not-shown") setTimeout(askAgentBrowser, 1500);
          return null;
        case "browser_agent_view":
          return null;
        case "browser_agent_touched": {
          const taken = agentBrowserMode === "taken" && agentBrowserSince > 0 && Date.now() - agentBrowserSince > 4000;
          if (taken) void emit("agent-browser", { req: 0, kind: "took-over", session_id: session.id, label: a.label });
          return taken;
        }
        case "browser_agent_hand_back":
          agentBrowserSince = Date.now();
          void emit("agent-browser", { req: 0, kind: "active", session_id: session.id, label: a.label });
          return null;
        case "browser_devtools":
          // no native pane here: nothing to inspect (`?browser=safari` plays
          // a macOS without the in-app inspector)
          if (new URLSearchParams(location.search).get("browser") === "safari") throw "browser-devtools:safari";
          return null;
        case "memory_get": {
          const x = a.sessionId ? sessions.find((y) => y.id === a.sessionId) : null;
          return { global: memNotes.get("global") ?? "", project: x ? [memKey(x.id), x.workdir, memNotes.get(memKey(x.id)) ?? ""] : null };
        }
        case "memory_set":
          if (a.text) memNotes.set(a.key, a.text);
          else memNotes.delete(a.key);
          setTimeout(() => void emit("memory-changed"), 0);
          return null;
        case "memory_projects":
          return [...memNotes.entries()].filter(([k]) => k !== "global").map(([k, v]) => [k, `/tmp/${k}`, v]);
        case "memory_proposals":
          return memProposals;
        case "memory_resolve": {
          const p = memProposals.find((x) => x.id === a.id);
          memProposals = memProposals.filter((x) => x.id !== a.id);
          if (p && a.accept) memNotes.set(p.key, `${memNotes.get(p.key) ?? ""}- ${p.text}\n`.replace(/^\n/, ""));
          setTimeout(() => void emit("memory-changed"), 0);
          return null;
        }
        case "pr_inbox_list":
          return a.which === "review"
            ? [
                { number: 812, title: "Retry webhook deliveries with backoff", repo: "acme/api-server", author: "mira", updated_at: "2026-10-26T09:00:00Z", url: "https://github.com/acme/api-server/pull/812", draft: false },
                { number: 77, title: "Docs: explain rate limits", repo: "acme/docs", author: "sol", updated_at: "2026-10-25T16:00:00Z", url: "https://github.com/acme/docs/pull/77", draft: true },
              ]
            : a.which === "mine"
              ? [{ number: 805, title: "Refactor auth middleware", repo: "acme/api-server", author: "me", updated_at: "2026-10-24T12:00:00Z", url: "https://github.com/acme/api-server/pull/805", draft: false }]
              : [];
        case "pr_inbox_detail":
          return sleep(250).then(() => {
            const pr = mockInboxPr(String(a.repo), Number(a.number));
            if (pr.number === 805) read805++;
            return pr;
          });
        case "pr_inbox_review": {
          return sleep(500).then(() => {
            if (a.head !== mockInboxPr(String(a.repo), Number(a.number)).head_oid) throw "pr:head-moved";
            return null;
          });
        }
        case "pr_inbox_threads":
          return { threads: mockThreads(String(a.repo), Number(a.number)).map((t) => ({ ...t, comments: [...t.comments] })), more: false };
        case "pr_inbox_reply":
        case "pr_inbox_resolve": {
          const th = mockThreads(String(a.repo), Number(a.number)).find((x) => x.id === a.thread);
          if (!th) throw "pr:thread-elsewhere";
          if (cmd === "pr_inbox_resolve") {
            th.resolved = Boolean(a.resolve);
            th.can_resolve = !th.resolved;
            th.can_unresolve = th.resolved;
            return null;
          }
          const url = `https://github.com/${a.repo}/pull/${a.number}#discussion_r${Date.now()}`;
          th.comments.push({ author: "me", body: String(a.body), url, created_at: new Date().toISOString(), pending: false });
          th.total += 1;
          return url;
        }
        case "pr_inbox_fetch":
          if (!String(a.repo).startsWith("acme/api-server")) throw "pr:other-repo:acme/api-server";
          return { base: `refs/remotes/origin/pr/${a.number}`, oid: "0123456789abcdef0123456789abcdef01234567" };
        case "device_list":
          return [
            { platform: "ios", id: "SIM-1", name: "iPhone 17", state: "booted", detail: "iOS 26.5", touch: false },
            { platform: "android", id: "emulator-5554", name: "Pixel 9", state: "device", detail: "emu64a", touch: true },
            { platform: "android", id: "avd:Tablet_API_36", name: "Tablet API 36", state: "avd", detail: "AVD", touch: false },
          ];
        case "device_screenshot": {
          const label = a.platform === "ios" ? "iPhone 17" : "Pixel 9";
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="390" height="844" rx="40" fill="#0b1220"/><text x="195" y="110" fill="#e5e7eb" font-family="sans-serif" font-size="28" text-anchor="middle">${label}</text><text x="195" y="150" fill="#9ca3af" font-family="sans-serif" font-size="16" text-anchor="middle">${new Date().toLocaleTimeString()}</text><rect x="95" y="700" width="200" height="56" rx="28" fill="#3b82f6"/><text x="195" y="736" fill="white" font-family="sans-serif" font-size="20" text-anchor="middle">Continue</text></svg>`;
          return `data:image/svg+xml;base64,${btoa(svg)}`;
        }
        case "device_boot":
        case "device_shutdown":
        case "device_tap":
        case "device_swipe":
        case "device_text":
        case "device_install":
        case "device_launch":
        case "device_open_url":
        case "device_pick":
          return null;
        case "task_proposals_pending":
          // ?tasks: one proposed in every session
          return new URLSearchParams(location.search).has("tasks")
            ? sessions.map((x) => ({ id: `t-${x.id}`, session_id: x.id, name: "Morning build check", prompt: "Check the CI runs of the main branch and list the failing jobs with their first error line.", cron: "0 9 * * 1-5", mode: "readonly", at: Date.now() - 20_000 }))
            : [];
        case "task_proposal_done":
          return null;
        case "session_messages_pending":
          // ?messages: one waiting in every session, whichever is opened
          return new URLSearchParams(location.search).has("messages")
            ? sessions.map((x) => ({ id: `m-${x.id}`, from: "s2", from_title: "Billing API", to: x.id, text: "The webhook signature check moved to src/auth/verify.ts in my session; the retry should call verifySignature() from there.", at: Date.now() - 60_000 }))
            : [];
        case "session_message_done":
          return null;
        case "browser_profile_add": {
          const name = String(a.name ?? "").trim();
          if (!name) throw "browser-profile:name";
          return { id: Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join(""), name };
        }
        case "browser_profile_clear":
        case "browser_profile_remove":
          return null;
        case "dev_servers_list":
          return devOf(a.sessionId).map(devView);
        case "dev_server_start": {
          const d = devOf(a.sessionId).find((x) => x.name === a.name);
          if (!d) throw "dev:unknown";
          if (a.fingerprint !== d.fingerprint) throw "dev:changed";
          if (d.status === "starting" || d.status === "ready") throw "dev:running";
          if (d.name === "api") {
            d.status = "failed";
            d.code = 1;
            d.log = ["$ node server.js", "Error: Cannot find module 'server.js'", "[exited with 1]"];
            setTimeout(() => void emit("dev-servers"), 0);
            return devView(d);
          }
          d.status = "starting";
          d.log = ["$ npm run dev", "> vite"];
          setTimeout(() => {
            d.status = "ready";
            d.log.push("  VITE v6.4.5  ready in 294 ms", "  ➜  Local:   http://localhost:5173/");
            void emit("dev-servers");
          }, 1200);
          return devView(d);
        }
        case "dev_server_stop": {
          const d = devOf(a.sessionId).find((x) => x.name === a.name);
          if (d) {
            d.status = "exited";
            d.log.push("[exited]");
            setTimeout(() => void emit("dev-servers"), 0);
          }
          return null;
        }
        case "dev_server_log":
          return devOf(a.sessionId).find((x) => x.name === a.name)?.log ?? [];
        case "dev_servers_agent":
          // the demo "Refactor auth middleware" sessions: their agent left a Vite server running
          return ["s1", "u0"].includes(a.sessionId) ? [{ pid: 48211, port: 5174, url: "http://localhost:5174/", command: "node" }] : [];
        case "browser_pick": {
          clearTimeout(pickTimers.get(a.label));
          pickTimers.delete(a.label);
          if (a.on) {
            const label = a.label as string;
            pickTimers.set(
              label,
              window.setTimeout(() => {
                pickTimers.delete(label);
                void emit("browser-pick", mockPick(label));
              }, 1500),
            );
          }
          return null;
        }
        case "traffic_lights":
          // macOS 26 with the tauri.conf inset: centre 23.5px → a 48px top bar
          return [[20, 16.5, 14, 14], [44, 16.5, 14, 14], [68, 16.5, 14, 14]];
        case "running_turns":
          return [...running].map((sid) => {
            const x = byId(sid);
            const p = profiles.find((pr) => pr.id === x.profile_id)!;
            const checking = check.checking(sid);
            return { session_id: sid, title: x.title, workdir: x.workdir, provider: p.provider, label: p.label, started: startedAt.get(sid) ?? 0, step: checking ? `Running check: ${checking.command}` : "Bash npm test", tokens_in: 12_400, tokens_out: 860, tokens_estimated: false, check: checking };
          });
        // native dialogs: the mock answers yes (and logs what was asked)
        case "plugin:dialog|message":
          console.info("[mock dialog]", a.title, "—", a.message);
          return a.buttons?.OkCancelCustom?.[0] ?? (a.buttons === "OkCancel" ? "Ok" : "Yes");
        case "list_dir":
          return listDir(a.path, !!a.hidden);
        case "image_gen_answer": {
          const go = approvals.get(a.approvalId);
          if (!go) throw "this request was already answered";
          approvals.delete(a.approvalId);
          cards.delete(a.approvalId);
          void agentEvent(a.sessionId, { type: "approval_done", id: a.approvalId });
          go(a.profileId);
          return null;
        }
        case "image_gen_accounts":
          return pictureMakers;
        case "image_gen_allow":
          pictureYes.set(a.sessionId, a.profileId);
          return null;
        case "image_gen_now":
          return pictureNow.get(a.sessionId) ?? null;
        case "image_gen_stop":
          pictureStop.add(a.sessionId);
          return null;
        case "device_agent_answer":
          return null;
        case "computer_use_access":
        case "computer_use_request_access":
          return { accessibility: false, screen: true };
        case "computer_use_answer":
          (window as unknown as { __cuAnswers?: unknown[] }).__cuAnswers = [...((window as unknown as { __cuAnswers?: unknown[] }).__cuAnswers ?? []), a];
          return null;
        // a subagent's own transcript: t2's isn't there (like a CLI that never wrote it)
        case "subagent_thread": {
          if (a.id === "t2") throw "subagent:not-found";
          const now = Math.floor(Date.now() / 1000);
          return {
            provider: "claude",
            name: "general-purpose",
            description: "Check the tests",
            dropped: 0,
            messages: [
              { role: "user", kind: "text", text: "Run the checkout tests and tell me which ones fail, with the error.", ts: now },
              { role: "tool", kind: "Grep", text: "verify src/", ts: now },
              { role: "tool", kind: "Bash", text: "npm test -- checkout", ts: now },
              { role: "agent", kind: "text", text: "Two tests fail:\n\n- `checkout retries` — expected 2 calls, got 3\n- `checkout timeout` — times out after 5 s\n\n```ts\nexpect(calls).toBe(2);\n```", ts: now },
            ],
          };
        }
        // window snapshots: `?capture=permission` refuses like a Mac without
        // the Screen Recording permission
        case "capture_windows":
          if (new URLSearchParams(location.search).get("capture") === "permission") throw "capture:permission";
          return [
            { id: 101, app: "Safari", title: "Pull request #42 · renviel", width: 1440, height: 900 },
            { id: 102, app: "Xcode", title: "Renviel — ContentView.swift", width: 1512, height: 982 },
            { id: 103, app: "Simulator", title: "", width: 430, height: 932 },
          ];
        case "capture_window": {
          // Settings → Shortcuts "Also attach the window's text": the picture
          // says its text is pending, `capture_window_text` brings it
          const s = settings as { capture_text?: boolean };
          const base = `/Users/demo/.renviel/attachments/window-${a.id}`;
          const text = !s.capture_text ? {} : { text_pending: true };
          if (s.capture_text) mockPendingText.add(`${base}.png`);
          return new Promise((r) => setTimeout(() => r({ path: `${base}.png`, app: "Safari", title: "Pull request #42 · renviel", ...text }), 400));
        }
        case "capture_window_text": {
          // the text comes after the picture (the walk takes a while);
          // `?capture=text-permission` lacks Accessibility
          const p = String(a.path);
          const known = mockPendingText.delete(p);
          const noText = new URLSearchParams(location.search).get("capture") === "text-permission";
          const out = !known ? { text_note: "none" } : noText ? { text_note: "permission" } : { text_path: p.replace(/\.png$/, ".txt") };
          return new Promise((r) => setTimeout(() => r(out), 1200));
        }
        case "worktree_include_lines":
          return [".env", ".env.local"];
        case "worktree_include_now":
          return { copied: [".env", ".env.local"], skipped: [], more: 0 };
        case "moved_aside":
          return [];
        case "app_notices": {
          // ?notice=full|denied|other: saves fail; =unread: settings.json and a
          // session weren't read; =nogit: a turn ran without git
          const n = new URLSearchParams(location.search).get("notice");
          return {
            save: n === "full" || n === "denied" || n === "other" ? n : null,
            unread: n === "unread" ? ["/Users/demo/.renviel/settings.json", "/Users/demo/.renviel/sessions/a.json"] : [],
            git_missing: n === "nogit",
          };
        }
        case "session_file": {
          // the session's folder (main.rs session_file): a link elsewhere is refused
          const path = String(a.path);
          if (/^[\\/]{2}/.test(path)) throw "file:remote";
          const ses = sessions.find((x) => x.id === a.sessionId);
          const root = (ses?.workdir ?? "").replace(/\/+$/, "");
          const abs = path.startsWith("/") ? path : `${root}/${path.replace(/^\.\//, "")}`;
          if (!root || !abs.startsWith(`${root}/`) || abs.includes("/../")) throw "file:outside";
          if (!files.has(abs)) throw "file:missing";
          return abs;
        }
        case "open_session_html":
          if (!files.has(a.path)) throw "file:missing";
          console.info("[mock] opens in the system browser:", a.path);
          return null;
        case "read_file_bytes": {
          const text = files.get(a.path);
          if (text == null) throw "not found";
          return new TextEncoder().encode(text).buffer;
        }
        case "read_file": {
          const text = files.get(a.path);
          if (text == null) throw "not found";
          return { text, crlf: false, version: version(text) };
        }
        case "write_file": {
          const cur = files.get(a.path) ?? "";
          if (a.expected && a.expected !== version(cur)) throw "editor:changed";
          files.set(a.path, a.contents);
          return version(a.contents);
        }
        case "create_entry":
          if (files.has(a.path) || dirs.has(a.path)) throw "editor:exists";
          if (a.dir) dirs.add(a.path);
          else files.set(a.path, "");
          return null;
        case "rename_entry":
          if (files.has(a.from)) {
            files.set(a.to, files.get(a.from)!);
            files.delete(a.from);
          }
          return null;
        case "list_workspace_files": {
          const q = String(a.query ?? "").toLowerCase();
          return [...files.keys()]
            .map((p) => p.slice(ROOT.length + 1))
            .filter((p) => p.toLowerCase().includes(q))
            .slice(0, 30);
        }
        case "term_start": {
          // an account's own CLI (term_cli.rs): "Side" is an API-key account the
          // backend refuses unless billing is allowed
          const who = a.profileId ? profiles.find((x) => x.id === a.profileId) : null;
          if (a.profileId && !who) throw "profile not found";
          if (who?.id === "p3" && !(settings as { allow_api_billing?: boolean }).allow_api_billing) {
            throw `${who.label} is signed in with an API key — messages would bill per token. Enable 'Allow API-key billing' in Settings or sign in with your subscription.`;
          }
          // a custom CLI (custom_cli.rs): the entry's id; "no-such-tool" isn't installed
          if (a.customCli) {
            const c = ((settings as { custom_clis?: { id: string; command: string; enabled: boolean }[] }).custom_clis ?? []).find((x) => x.id === a.customCli);
            if (!c) throw "custom-cli-unknown";
            if (!c.enabled) throw "custom-cli-off";
            if (c.command === "no-such-tool") throw `custom-cli-missing:${c.command}`;
          }
          // a tiny line shell on the fake pty: echoes keys, answers Enter
          termRuns.set(a.id, { run: a.run, line: "", cli: !!who || !!a.customCli });
          const out = (data: string) => void emit("term-output", { id: a.id, run: a.run, data });
          setTimeout(
            () =>
              out(
                who
                  ? `\x1b[1;35m${who.provider}\x1b[0m interactive CLI as \x1b[1m${who.label}\x1b[0m in ${a.workdir}\r\n\x1b[2mHOME ${who.home_dir} (${a.cols}×${a.rows}) — type exit to leave\x1b[0m\r\n> `
                  : `\x1b[1;32mdemo\x1b[0m shell in ${a.workdir} (${a.cols}×${a.rows})\r\n$ `
              ),
            50
          );
          return null;
        }
        case "term_input": {
          const t = termRuns.get(a.id);
          if (!t) throw "terminal not running";
          const out = (data: string) => void emit("term-output", { id: a.id, run: t.run, data });
          for (const ch of String(a.data)) {
            if (ch === "\r") {
              const cmd = t.line.trim();
              t.line = "";
              // an account's CLI ends when it exits — the terminal ends with it
              if (t.cli && cmd === "exit") {
                out("\r\n");
                termRuns.delete(a.id);
                void emit("term-exit", { id: a.id, run: t.run });
                return null;
              }
              out(`\r\n${cmd ? `\x1b[36mran:\x1b[0m ${cmd}\r\n` : ""}${t.cli ? "> " : "$ "}`);
            } else if (ch === "\x7f") {
              if (t.line) {
                t.line = t.line.slice(0, -1);
                out("\b \b");
              }
            } else {
              t.line += ch;
              out(ch);
            }
          }
          return null;
        }
        // one block per repository: the session's own folder, then the extra
        // folders that are repositories (only /tmp/api-server is one here)
        case "git_repos": {
          const s = byId(a.sessionId);
          const extra = (s.extra_dirs ?? []).filter((d: string) => d === EXTRA_REPO).map((d: string) => ({ folder: d, root: d, worktree: false }));
          return [{ folder: null, root: s.workdir, worktree: !!s.worktree }, ...extra];
        }
        case "git_status": {
          if (new URLSearchParams(location.search).get("notice") === "nogit") throw "git:missing";
          const f = repoFolder(a.sessionId, a.folder);
          if (f) return f === EXTRA_REPO ? extraRepoInfo() : notRepoInfo;
          return ownGitInfo();
        }
        // Staged / Changes (git_stage.rs); `__mockGit` logs each write
        case "git_stage":
        case "git_unstage":
        case "git_discard": {
          if (running.has(a.sessionId)) throw "wait for the running turn to finish";
          const f = repoFolder(a.sessionId, a.folder);
          gitLog(cmd, f);
          if (f) return extraRepoInfo();
          for (const p of a.paths as string[]) {
            if (p === MW) {
              for (const h of mwHunks) {
                if (cmd === "git_stage" && h.where === "unstaged") h.where = "staged";
                else if (cmd === "git_unstage" && h.where === "staged") h.where = "unstaged";
                else if (cmd === "git_discard" && h.where === "unstaged") h.where = "gone";
              }
            } else if (p === NEW_FILE) {
              newFile = cmd === "git_stage" ? "staged" : cmd === "git_unstage" ? "untracked" : "gone";
            } else throw `${p} isn't in this list any more`;
          }
          stageVersion++;
          return ownGitInfo();
        }
        case "git_stage_diff": {
          repoFolder(a.sessionId, a.folder);
          if (a.path === NEW_FILE && newFile === "untracked")
            return { text: `diff --git a/${NEW_FILE} b/${NEW_FILE}\nnew file mode 100644\n--- /dev/null\n+++ b/${NEW_FILE}\n@@ -0,0 +1,3 @@\n+export function verify(req: Request) {\n+  return req.headers.has("x-pkce");\n+}\n`, fingerprint: null };
          if (a.path === NEW_FILE)
            return { text: `diff --git a/${NEW_FILE} b/${NEW_FILE}\nnew file mode 100644\nindex 0000000..1234567\n--- /dev/null\n+++ b/${NEW_FILE}\n@@ -0,0 +1,3 @@\n+export function verify(req: Request) {\n+  return req.headers.has("x-pkce");\n+}\n`, fingerprint: `fp-${stageVersion}` };
          return { text: mwDiff(a.staged ? "staged" : "unstaged"), fingerprint: `fp-${stageVersion}` };
        }
        case "git_apply_hunk": {
          if (running.has(a.sessionId)) throw "wait for the running turn to finish";
          gitLog(`${cmd}:${a.action}:${a.hunk}`, repoFolder(a.sessionId, a.folder));
          if (a.fingerprint !== `fp-${stageVersion}`) throw "git:stale";
          const from = a.action === "unstage" ? "staged" : "unstaged";
          const h = mwHunks.filter((x) => x.where === from)[a.hunk];
          if (!h) throw "that hunk isn't in the diff any more";
          h.where = a.action === "stage" ? "staged" : a.action === "unstage" ? "unstaged" : "gone";
          stageVersion++;
          return ownGitInfo();
        }
        // the Changes panel's git scopes (git_scope.rs): the own repository only
        case "git_scope_commits":
          repoFolder(a.sessionId, a.folder);
          return [
            { hash: "2761962e6aefc7436f2cf947958bead70e60cb87", short: "2761962", subject: "Add PKCE to the sign-in flow", author: "Ada", time: Math.floor(Date.now() / 1000) - 3600 },
            { hash: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432", short: "9f8e7d6", subject: "Check the verifier in the middleware", author: "Ada", time: Math.floor(Date.now() / 1000) - 86400 },
            { hash: "1234567890abcdef1234567890abcdef12345678", short: "1234567", subject: "First commit", author: "Bo", time: Math.floor(Date.now() / 1000) - 5 * 86400 },
          ];
        case "git_scope_files": {
          repoFolder(a.sessionId, a.folder);
          const { staged, unstaged } = ownStage();
          const row = (path: string, status: string, added: number, removed: number) => ({ path, status, added, removed, binary: false, stamp: `${a.scope}:${stageVersion}` });
          const files =
            a.scope === "unstaged"
              ? [...unstaged.map((f) => row(f.path, f.status === "?" ? "A" : f.status, 4, 1)), ...(new URLSearchParams(location.search).has("conflict") ? [row("src/auth/conflict.ts", "U", 4, 0), row("src/auth/gone.ts", "U", 0, 0)] : [])]
              : a.scope === "staged"
                ? staged.map((f) => row(f.path, f.status, 3, 1))
                : a.scope === "commit"
                  ? a.rev?.startsWith("1234")
                    ? [row("README.md", "A", 12, 0)]
                    : [row(MW, "M", 6, 2), row(NEW_FILE, "A", 3, 0)]
                  : [row(MW, "M", 9, 2), row(NEW_FILE, "A", 3, 0), row("docs/auth.md", "M", 5, 5)];
          return sleep(250).then(() => ({ files, total: files.length, base: a.scope === "branch" ? "origin/main" : null, root: ROOT }));
        }
        case "git_scope_diff":
          repoFolder(a.sessionId, a.folder);
          if ((a.scope === "unstaged" || a.scope === "staged") && a.path === MW) return mwDiff(a.scope);
          // `?conflict`: a merge conflict's file, and one deleted on a side
          if (a.path === "src/auth/gone.ts") return "";
          if (a.path === "src/auth/conflict.ts")
            return `diff --git a/${a.path} b/${a.path}\nindex daf31e1..683f4c0 100644\n--- a/${a.path}\n+++ b/${a.path}\n@@ -1,3 +1,7 @@\n export const TTL =\n+<<<<<<< HEAD\n   60;\n+=======\n+  90;\n+>>>>>>> feat/ttl\n export default TTL;\n`;
          if (a.whole && a.scope === "branch") return wholeDiff(a.path);
          return `diff --git a/${a.path} b/${a.path}\n--- a/${a.path}\n+++ b/${a.path}\n@@ -1,3 +1,4 @@\n # ${a.scope}\n-old line\n+new line\n+another line\n context\n`;
        case "git_commit_staged": {
          if (running.has(a.sessionId)) throw "wait for the running turn to finish";
          gitLog(cmd, repoFolder(a.sessionId, a.folder));
          for (const h of mwHunks) if (h.where === "staged") h.where = "gone";
          if (newFile === "staged") newFile = "gone";
          aheadBy++;
          stageVersion++;
          return ownGitInfo();
        }
        // the pull request panel (`?pr=` picks the story: pending, clean, none,
        // signedout, error, merged, nogh — default = a mix of everything); the
        // extra repository's branch has none
        case "git_pr_panel":
          if (repoFolder(a.sessionId, a.folder)) return { status: "no-pr", message: null, pr: null, checks: [] };
          return mockPrPanel();
        case "git_pr_failing_logs":
          if (repoFolder(a.sessionId, a.folder)) return [];
          return sleep(400).then(() => mockFailingLogs);
        case "git_pr_review_feedback":
          if (repoFolder(a.sessionId, a.folder)) return { threads: [], reviews: [] };
          return sleep(300).then(() => mockReviewFeedback);
        case "git_pr_merge": {
          if (running.has(a.sessionId)) throw "wait for the running turn to finish";
          if (repoFolder(a.sessionId, a.folder)) throw "no pull requests found for branch \"feat/challenge-route\"";
          return sleep(700).then(() => {
            if (prMode === "refuse") throw "Pull request is not mergeable: the base branch policy prohibits the merge.";
            prMerged = true;
            console.info("[mock merge]", a.number, a.method, a.deleteBranch ? "+ delete branch" : "");
            return { merged: true, note: a.deleteBranch ? "the local branch is kept: it is checked out in a worktree" : null, pr: mockPr({ state: "MERGED" }) };
          });
        }
        // Linear (`?linear=none` starts unconnected, `?linear=bad` makes the key rejected)
        case "linear_status":
          return linearKey;
        case "linear_connect":
          return sleep(500).then(() => {
            if (!/^lin_api_\w+$/.test(String(a.key))) throw "linear:rejected";
            linearKey = true;
            return { name: "Ada", org: "Acme" };
          });
        case "linear_disconnect":
          linearKey = false;
          return null;
        case "linear_issues":
          return sleep(400).then(() => {
            if (!linearKey) throw "linear:no-key";
            if (linearMode === "bad") throw "linear:rejected";
            const q = String(a.query ?? "").toLowerCase();
            return mockLinear.filter((i) => (!q || i.title.toLowerCase().includes(q) || i.identifier.toLowerCase() === q) && (!a.mine || i.assignee === "Ada"));
          });
        case "linear_issue":
          return sleep(300).then(() => {
            const i = mockLinear.find((x) => x.id === a.id);
            if (!i) throw "linear:that issue isn't there any more";
            return { ...i, description: "Users who sign in with a stale cookie loop between /login and /app.\n\nSteps: sign in, wait for the session to expire, reload.", comments: [{ author: "Bo", body: "Reproduced on Safari too.", created_at: "2026-10-08T09:00:00Z" }] };
          });
        // the AI text (`?draft=fail` → the account writes nothing)
        case "draft_git_text": {
          const extra = repoFolder(a.sessionId, a.folder);
          return sleep(900).then(() => {
            if (new URLSearchParams(location.search).get("draft") === "fail") throw "the account wrote nothing";
            if (extra) return { title: "Add the challenge route", body: "The API issues the PKCE challenge the sign-in flow checks.\n\n- add `routes/pkce.ts`\n- drop the legacy route" };
            return a.kind === "pr"
              ? { title: "Add PKCE to the sign-in flow", body: "Sign-in now sends a code challenge and checks the verifier on the way back.\n\n- add `pkce.ts`\n- check the verifier in the middleware" }
              : { title: "Add PKCE to the sign-in flow", body: "The middleware now checks the code verifier before it\nexchanges the code." };
          });
        }
        case "git_commit":
        case "git_push": {
          const f = repoFolder(a.sessionId, a.folder);
          gitLog(cmd, f);
          if (f === EXTRA_REPO && cmd === "git_commit") {
            extraRepo.files = [];
            extraRepo.ahead += 1;
          } else if (f === EXTRA_REPO) {
            extraRepo.ahead = 0;
            extraRepo.upstream = `origin/${extraRepo.branch}`;
          } else if (cmd === "git_commit") {
            for (const h of mwHunks) h.where = "gone";
            newFile = "gone";
            aheadBy++;
          } else aheadBy = 0;
          return f ? extraRepoInfo() : ownGitInfo();
        }
        case "git_pr": {
          const f = repoFolder(a.sessionId, a.folder);
          gitLog(cmd, f);
          return f
            ? { url: "https://github.com/demo/api-server/compare/main...feat/challenge-route?expand=1", created: false }
            : { url: "https://github.com/demo/demo/compare/main...renviel/demo?expand=1", created: false };
        }
        // a session that hasn't started (Welcome → Start session): the branch chip
        // "Continue a terminal session" (import_sessions.rs): a few pretend transcripts
        case "list_terminal_sessions":
          return [...terminalDemo].sort((a, b) => b.updated_at - a.updated_at).map((t) => ({ ...t, imported_as: importedDemo.get(`${t.provider}:${t.id}`) ?? null }));
        case "terminal_projects": {
          const free = terminalDemo.filter((t) => !importedDemo.has(`${t.provider}:${t.id}`) && Date.now() / 1000 - t.updated_at < 30 * 86_400);
          return [...new Set(free.map((t) => t.cwd))].map((dir) => ({ dir, chats: free.filter((t) => t.cwd === dir).sort((a, b) => b.updated_at - a.updated_at) }));
        }
        case "import_terminal_session": {
          const t = terminalDemo.find((x) => x.provider === a.provider && x.id === a.id);
          if (!t) throw "that terminal session isn't there any more";
          const nowSec = Math.floor(Date.now() / 1000);
          const s3 = {
            ...structuredClone(session),
            id: `s${sessions.length + 1}`,
            title: t.title,
            profile_id: a.profileId,
            workdir: t.cwd,
            cli_session_id: profiles.find((x) => x.id === a.profileId)?.provider === t.provider ? t.id : null,
            messages: [
              { role: "user", kind: "text", text: t.title, ts: nowSec - 3600, provider: null, profile_label: null },
              { role: "tool", kind: "Bash", text: "ls src", ts: nowSec - 3590, provider: null, profile_label: null },
              { role: "agent", kind: "text", text: "Picked up from the terminal session.", ts: nowSec - 3580, provider: t.provider, profile_label: "Terminal" },
            ],
            context_used: null,
            handoffs: [],
            worktree: null,
            compare: null,
            extra_dirs: [],
          };
          sessions.push(s3);
          importedDemo.set(`${t.provider}:${t.id}`, s3.id);
          return structuredClone(s3);
        }
        case "create_session": {
          const s2 = {
            ...structuredClone(session),
            id: `s${sessions.length + 1}`,
            title: "New session",
            profile_id: a.profileId,
            workdir: a.workdir,
            cli_session_id: null,
            messages: [],
            context_used: null,
            handoffs: [],
            worktree: null,
            compare: null,
            extra_dirs: [],
          };
          sessions.push(s2);
          return structuredClone(s2);
        }
        case "rename_session":
          byId(a.sessionId).title = String(a.title).trim().slice(0, 80);
          return structuredClone(byId(a.sessionId));
        // the composer's model / effort picker
        case "set_session_model":
          byId(a.sessionId).model = a.model ?? null;
          return structuredClone(byId(a.sessionId));
        case "set_session_effort":
          byId(a.sessionId).effort = a.effort ?? null;
          return structuredClone(byId(a.sessionId));
        // the model picker's Fast switch (fast_mode.rs): Codex accounts only
        case "set_session_fast": {
          const s = byId(a.sessionId);
          const owner = profiles.find((p) => p.id === s.profile_id);
          if (a.on && (owner?.provider !== "codex" || (owner as { endpoint?: unknown } | undefined)?.endpoint)) throw "fast:unsupported";
          s.fast = !!a.on;
          return structuredClone(s);
        }
        // a question about a pull request only reads (main.rs set_session_read_only)
        case "set_session_read_only": {
          const s = byId(a.sessionId);
          const p = profiles.find((x) => x.id === s.profile_id)?.provider;
          if (a.on && !["codex", "claude", "opencode", "pi"].includes(p ?? "")) throw "this account has no read-only mode";
          s.read_only = !!a.on;
          return structuredClone(s);
        }
        // the sidebar's Pinned group
        case "set_session_pinned":
          byId(a.sessionId).pinned = !!a.pinned;
          return structuredClone(byId(a.sessionId));
        case "side_chat":
          return sleep(900).then(() => ({
            text: `Side answer to “${String(a.question).slice(0, 60)}”: the main agent is editing \`src/api.ts\`; ${a.history?.length ?? 0} earlier side question(s) came along.`,
            // a session with a CLI session of its own forks it (side_chat.rs)
            forked: !!byId(a.sessionId).cli_session_id,
            note: null,
          }));
        case "scratch_folder":
          return `/Users/demo/.renviel/scratch/${new Date().toISOString().slice(0, 10)}-${Math.random().toString(16).slice(2, 8)}`;
        // Settings → Data: scratch folders left behind (scratch.rs)
        case "list_scratch_leftovers":
          return sleep(300).then(() => structuredClone(scratchLeftovers));
        case "scratch_disk_size": {
          const i = scratchLeftovers.findIndex((l) => l.path === a.path);
          if (i < 0) throw "not a scratch folder";
          return sleep(250).then(() => ({ bytes: [48_211, 3_870_412, 912][i % 3], capped: false }));
        }
        case "trash_scratch_folders": {
          const want = new Set<string>(a.paths ?? []);
          const removed = scratchLeftovers.filter((l) => want.has(l.path)).map((l) => l.path);
          scratchLeftovers = scratchLeftovers.filter((l) => !want.has(l.path));
          return sleep(400).then(() => ({ removed, failed: want.size - removed.length, error: want.size > removed.length ? "not a scratch folder" : null }));
        }
        case "set_session_archived":
          byId(a.sessionId).archived_at = a.archived ? Math.floor(Date.now() / 1000) : null;
          return structuredClone(byId(a.sessionId));
        // deep_link.rs: the link `window.__mockDeepLink(url)` left, taken once
        case "deep_link_take": {
          const l = pendingDeepLink;
          pendingDeepLink = null;
          return l;
        }
        // editors / terminals a folder can be opened in (open_in.rs); `?open=none`
        // = none installed, `?open=fail` = launching fails. What was asked for
        // is kept in window.__mockOpened.
        case "detect_open_targets":
          return openMode === "none"
            ? []
            : [
                { id: "vscode", name: "Visual Studio Code" },
                { id: "cursor", name: "Cursor" },
                { id: "terminal", name: "Terminal" },
              ];
        case "open_in_app":
          if (openMode === "fail") throw `${a.target} isn't installed`;
          console.info("[mock open in]", a.target, a.path);
          ((window as unknown as { __mockOpened?: unknown[] }).__mockOpened ??= []).push({ target: a.target, path: a.path });
          return null;
        // issues of the repository (`?gh=none` has none, `?gh=signedout` no
        // login, `?gh=gitlab` a GitLab project's: GitLab words, no queue ticks)
        case "gh_issue_list": {
          if (ghMode === "signedout") throw "gh:unauthenticated";
          const q = String(a.search ?? "").toLowerCase();
          const rows =
            ghMode === "none"
              ? []
              : mockIssues
                  .filter((i) => !q || `${i.title} ${i.labels.join(" ")}`.toLowerCase().includes(q))
                  .filter((i) => !a.mine || i.mine)
                  .map(({ mine: _m, body: _b, association: _a, comments: _c, ...row }) => mockForge(row));
          return sleep(250).then(() => rows);
        }
        case "gh_issue_view": {
          const i = mockIssues.find((x) => x.number === a.number);
          if (!i) throw "issue not found";
          return sleep(250).then(() => ({
            number: i.number,
            title: i.title,
            state: i.state,
            body: i.body,
            labels: i.labels,
            url: mockForge(i).url,
            forge: mockForge(i).forge,
            author: i.author,
            comments: [
              { author: "maintainer", body: "Could you share the output of `npm test -- --runInBand`?", created_at: minutesAgo(600) },
              { author: i.author, body: "Sure, it fails on the second run only.\nSee the log below.", created_at: minutesAgo(300) },
            ],
          }));
        }
        case "set_session_workdir":
          if (byId(a.sessionId).worktree) throw "this session works on its own branch — its folder can't be changed";
          byId(a.sessionId).workdir = a.workdir;
          return structuredClone(byId(a.sessionId));
        // can this folder branch? "/tmp/plain…" is no repository, "/tmp/empty…" has no commit
        case "git_repo_brief": {
          const wd = String(byId(a.sessionId).workdir);
          if (wd.startsWith("/tmp/plain")) return { repo: false, root: null, branch: null, has_commit: false };
          return { repo: true, root: ROOT, branch: "main", has_commit: !wd.startsWith("/tmp/empty") };
        }
        case "set_session_worktree": {
          const x = byId(a.sessionId);
          if (running.has(x.id) || x.messages.length || x.cli_session_id || x.compare) {
            throw "only a session that hasn't started can move to or from its own branch";
          }
          const fresh = a.on && !x.worktree;
          if (fresh) {
            x.worktree = { repo: ROOT, branch: `renviel/${a.name}`, base: "main", origin: x.workdir };
            x.workdir = `/tmp/worktrees/${a.name}`;
          } else if (!a.on && x.worktree) {
            x.workdir = x.worktree.origin ?? x.worktree.repo;
            x.worktree = null;
          }
          // the chip is a person's click: .worktreeinclude's files come along
          return { ...structuredClone(x), ...(fresh ? { included: mockIncluded() } : {}) };
        }
        case "create_worktree_session": {
          const n = sessions.length + 1;
          // the backend makes the name branch-safe (gitops::slug); a person's
          // own name is taken as it is or refused, a base names the branch it is cut from
          const { stem, base, included } = mockBranchFolder(a, slug, sessions);
          const s2 = {
            ...structuredClone(session),
            id: `s${n}`,
            title: "New session",
            profile_id: a.profileId,
            workdir: `/tmp/worktrees/${stem}`,
            cli_session_id: null,
            messages: [],
            worktree: { repo: ROOT, branch: `renviel/${stem}`, base },
            compare: a.compare ?? null,
            extra_dirs: [],
          };
          sessions.push(s2);
          return { ...structuredClone(s2), ...(included ? { included } : {}) };
        }
        case "turn_diff":
        case "session_diff":
          // "All diffs" asks for the whole file: two changes with unchanged lines around them
          if (a.whole) return wholeDiff(a.path);
          return `diff --git a/${a.path} b/${a.path}\n--- a/${a.path}\n+++ b/${a.path}\n@@ -1,4 +1,6 @@\n import { verify } from "./pkce";\n-export function middleware() {}\n+/** Checks the PKCE challenge before a session is minted. */\n+export async function middleware(req: Request) {\n+  return verify(req);\n+}\n`;
        case "fork_session":
          return { ...structuredClone(session), id: "s2", title: `${session.title} (fork)`, messages: structuredClone(session.messages).slice(0, a.upto + 1) };
        case "term_resize":
        case "term_stop":
          return null;
        // Codex `turn/steer`: the message joins the running turn
        case "steer_turn": {
          if (!running.has(a.sessionId)) throw "this turn can't be steered: it isn't running through Codex's app-server";
          // claude_steer.rs: a Claude turn only when the experimental setting started it in
          // live-steering mode; a /command runs after the turn, so it stays queued
          if (profiles.find((x) => x.id === byId(a.sessionId).profile_id)?.provider === "claude") {
            if (!(settings as Record<string, unknown>).claude_live_steer) throw "this turn can't be steered: it didn't start in live-steering mode (the setting in Settings → Advanced applies to the next turn)";
            if (String(a.text).trim().startsWith("/")) throw "a message that starts with / is a command: Claude Code runs it after the turn, so it stays queued";
          }
          steeredMock.set(a.sessionId, [...(steeredMock.get(a.sessionId) ?? []), { role: "user", kind: "steered", text: a.text, ts: Math.floor(Date.now() / 1000) }]);
          void agentEvent(a.sessionId, { type: "steered", text: a.text });
          return null;
        }
        // a question card's answers (a Claude "Ask" turn's AskUserQuestion)
        case "answer_question": {
          const go = approvals.get(a.questionId);
          if (!go) throw "this question was already answered";
          approvals.delete(a.questionId);
          cards.delete(a.questionId);
          void agentEvent(a.sessionId, { type: "approval_done", id: a.questionId });
          // a secret (the mock's "token" question) is never echoed back
          const shown = Object.entries(a.answers as Record<string, string>).map(([k, v]) => (k === "token" ? "(secret)" : v));
          go(`answered: ${shown.join(" / ")}`);
          return null;
        }
        case "answer_approval": {
          const go = approvals.get(a.approvalId);
          if (!go) throw "this request was already answered";
          approvals.delete(a.approvalId);
          cards.delete(a.approvalId);
          void agentEvent(a.sessionId, { type: "approval_done", id: a.approvalId });
          go(a.decision);
          return null;
        }
        case "send_message":
          if (running.has(a.sessionId)) throw "a turn is already running";
          // "fail to send" in the message: the send itself is refused (a CLI
          // that isn't installed), the way a queued message gets held
          if (/fail to send/i.test(a.displayText ?? a.text)) throw "mock: the CLI isn't installed";
          byId(a.sessionId).messages.push({ role: "user", kind: "text", text: a.displayText ?? a.text, ts: Math.floor(Date.now() / 1000) } as never);
          // any send ends an armed "continue automatically"
          delete byId(a.sessionId).resume_at;
          check.clearStop(a.sessionId);
          check.script(a.sessionId, a.displayText ?? a.text);
          // send_message announces the turn the moment it has claimed the session: a window that
          // didn't send it learns of it here (main.rs, "turn started")
          void agentEvent(a.sessionId, { type: "info", message: "turn started" });
          void fakeTurn(a.sessionId, a.displayText ?? a.text);
          // "Suggest notes from this session": the agent proposes two notes
          if (/memory_propose/.test(a.text)) {
            const sid = a.sessionId;
            setTimeout(() => {
              memProposals = [
                ...memProposals,
                { id: `mp-${Date.now()}`, key: memKey(sid), folder: byId(sid).workdir, text: "Run the auth tests with npm test -- auth before a release.", from_session: sid, at: Date.now() },
                { id: `mp-${Date.now()}-g`, key: "global", folder: "", text: "Keep commit messages to one sentence about what changed for the person.", from_session: sid, at: Date.now() },
              ];
              void emit("memory-changed");
            }, 1500);
          }
          return null;
        case "second_opinion":
          void fakeReview(a.sessionId, a.profileId, a.question, a.nativeReview === true);
          return null;
        case "preview_handoff":
          return { doc_path: "/tmp/handoff.md", doc: "[Handoff] demo", prompt: "[Handoff] demo note" };
        case "switch_provider": {
          const to = profiles.find((x) => x.id === a.targetProfileId)!;
          const s = byId(a.sessionId);
          const from = profiles.find((x) => x.id === s.profile_id)!;
          // switch & retry passes `keep`: the dead turn goes, the divider sits right
          // before the resent request (main.rs switch_provider)
          if (typeof a.keep === "number") s.messages.splice(a.keep);
          s.profile_id = to.id;
          s.messages.push({
            role: "system",
            kind: "switch",
            text: JSON.stringify({ from: { provider: from.provider, label: from.label }, to: { provider: to.provider, label: to.label } }),
            ts: Math.floor(Date.now() / 1000),
            detail: "[Handoff] demo note",
            provider: to.provider,
            profile_label: to.label,
          } as never);
          return structuredClone(s);
        }
        case "stop_turn": {
          check.stop(a.sessionId);
          // the agent's browser: the turn's end (agent_browser.rs end_turn)
          if (agentBrowserSince) void emit("agent-browser", { req: 0, kind: "idle", session_id: a.sessionId });
          const letGo = holds.get(a.sessionId);
          if (letGo) {
            holds.delete(a.sessionId);
            letGo();
          }
          return null;
        }
        // the verification gate (check.rs): a fake check, see mock-check.ts
        case "run_check_now":
        case "set_check_forced":
        case "clear_forced_checks":
          return check.ipc(cmd, a).then((r) => r?.value ?? null);
        // the dock / taskbar badge (dock_badge.rs): what was asked for is kept in window.__mockBadge
        case "set_attention_badge": {
          const w = window as unknown as { __mockBadge?: number; __mockBadgeLog?: number[] };
          w.__mockBadge = a.count;
          (w.__mockBadgeLog ??= []).push(a.count);
          return null;
        }
        // island.rs: the main window's list for the notch island, kept in window.__mockIsland
        case "island_publish":
          (window as unknown as { __mockIsland?: unknown }).__mockIsland = a.feed;
          return null;
        // main.rs resync_turns: what runs and which cards wait, as one event
        case "resync_turns":
          void resyncEvent();
          return null;
        // session_window.rs: a session in a window of its own (the session windows' commands)
        case "open_session_window":
        case "session_windows":
          return windows.ipc(cmd, a);
        // a session's turn as a plain answer: runs, and the cards that wait
        case "turn_snapshot":
          return {
            running: running.has(a.sessionId),
            approvals: [...cards.values()].filter((c) => c.sid === a.sessionId).map((c) => c.card),
          };
        case "session_window_focused":
          return (window as unknown as { __mockFocusedWindow?: boolean }).__mockFocusedWindow ?? false;
        case "build_info":
          // ?updated: this run is the version the previous one installed;
          // ?source: a copy built from source
          return { version: new URLSearchParams(location.search).has("updated") ? UPDATED_TO : "0.0.37", built: new URLSearchParams(location.search).has("source") ? 0 : now };
        case "update_check": {
          const q = new URLSearchParams(location.search).get("update");
          if (q === null) return null;
          return {
            version: "0.0.38",
            current_version: "0.0.37",
            notes: "## What's new\n\n- **Updates in one card.** A waiting update sits at the bottom of the session list.\n- **Installs at the next launch.** Close Renviel and it updates when you open it again.",
            built: Math.floor(Date.now() / 1000),
            // ?update=required: no "Remind me later"
            required: q === "required",
            // ?update=move: opened from the disk image
            needs_move: q === "move",
          };
        }
        case "update_install":
          return (async () => {
            const fail = new URLSearchParams(location.search).get("update") === "fail";
            // ?update=fast: the whole download at once, its events in one burst
            // (a fast connection: the button must still climb)
            const fast = new URLSearchParams(location.search).get("update") === "fast";
            const total = 41_500_000;
            for (let got = 0; got < total; got += 2_600_000) {
              if (!fast) await new Promise((r) => setTimeout(r, 140));
              emit("update-progress", { got: Math.min(got, total), total });
              if (fail && got > total / 2) throw "signature check failed: the download doesn't match";
            }
            emit("update-progress", { got: total, total });
            // ?update=windows: as Windows' update_install, the installer ends the
            // app (a reload here) RELAUNCH_MS after `update-restarting`;
            // ?update=windows-fail: the installer fails after it
            const q = new URLSearchParams(location.search).get("update");
            if (q === "windows" || q === "windows-fail") {
              await new Promise((r) => setTimeout(r, 1800));
              emit("update-restarting");
              await new Promise((r) => setTimeout(r, 1400));
              if (q === "windows-fail") throw "the installer couldn't start";
              location.reload();
              await new Promise(() => {});
            }
            return null;
          })();
        case "update_relaunch":
          // the browser's own reload stands in for the relaunch
          setTimeout(() => location.reload(), 900);
          return null;
        case "whats_new":
          return [
            // real notes, each point over its topic's picture (?updated=0.0.44, ?updated=0.0.45)
            { version: "0.0.45", date: "2026-12-07T15:00:00Z", notes: "- **What's new comes up as soon as Renviel opens** after an update.\n- **The steps are easier to tell apart**, and a count shows where you are.\n- **Pointing at What's new holds it**, and it goes on when you move away. Any key but Escape stops it too." },
            { version: "0.0.44", date: "2026-12-06T15:00:00Z", notes: "- **Renviel's tools on every CLI.** OpenCode, Copilot, Cursor, Grok, Pi and Antigravity can read your other sessions and use the in-app browser too.\n- **The agent's browser** takes screenshots, reads network requests and runs read-only scripts you allow. With Verify after changes on, a card offers to check a change in the browser.\n- **Three sessions side by side.** A pane moves to its own window with what you typed.\n- **Thinking off** for models that can answer without thinking.\n- **/btw** answers from a copy of the session where the CLI can branch it, and says when it used a summary instead.\n- **Rewind on Codex** cuts Codex's own thread.\n- **Review threads:** reply to them and resolve them from the pull-request inbox.\n- **GitLab issues** start a session on their own branch.\n- **Window snapshots** can also attach the window's text. Computer use on Windows sees a window's controls, and typing into a password field is refused.\n- **Settings → Data** moves scratch folders left behind to the Trash. The in-app browser can open its developer tools.\n- **CLI updates** wait for the network after sleep instead of failing." },
            { version: "0.0.7", date: "2026-10-27T01:28:40Z", notes: "- **Visuals when you ask for them.** Ask for a chart and the agent draws it in the chat.\n- **Steps in plain words.** No more raw tool names and paths.\n- **Settings controls fit their text.**" },
            { version: "0.0.6", date: "2026-10-27T00:31:38Z", notes: "## What's new in 0.0.6\n\n**Visuals in the chat**\n- Live, interactive visuals right in the conversation." },
          ];
        // what a Claude account's CLI listed at its last turn, after claude_commands.rs'
        // filter (2.1.289's capture: its own skill + a project command file + built-ins)
        case "claude_commands": {
          const p = profiles.find((x: { id: string }) => x.id === a.profileId);
          if (!p || p.provider !== "claude" || (window as unknown as { __mockNoClaudeCommands?: boolean }).__mockNoClaudeCommands) return [];
          const skill = (name: string) => ({ name, skill: true });
          const cmd = (name: string) => ({ name, skill: false });
          return [
            skill("probe-skill"),
            skill("code-review"),
            skill("simplify"),
            skill("dataviz"),
            skill("verify"),
            skill("debug"),
            cmd("ship-it"),
            cmd("compact"),
            cmd("context"),
            cmd("usage"),
            cmd("init"),
            cmd("security-review"),
          ];
        }
        // no account or project setup names a model in the mock
        case "last_models":
          return [];
        case "session_configured_model":
          return null;
        case "list_models": {
          // claude: what catalog.rs makes of the CLI's own list (2.1.289), so the
          // picker's listed / typed / "not in the list" states can be clicked through;
          // codex: `debug models` in priority order, the first marked (catalog.rs)
          const row = (slug: string, display_name: string, efforts: string[], description = "", default_effort: string | null = null) => ({
            slug,
            display_name,
            description,
            efforts,
            default_effort,
          });
          if (a.provider === "codex") {
            const cx = ["low", "medium", "high", "xhigh"];
            return [
              // the windows Codex's own catalog gives (2026-11-15): runs with
              // `context_window`, could take `max_context_window`
              { ...row("gpt-6.1-sol", "GPT-6.1 Sol", cx, "Latest frontier agentic coding model", "low"), cli_default: true, context_window: 500000, max_context_window: 872000 },
              { persistent: true, ...row("gpt-6-astra", "GPT-6 Astra", cx, "Fast and capable", "low"), context_window: 272000, max_context_window: 872000 },
              { ...row("gpt-6-sol", "GPT-6 Sol", cx, "Previous frontier model", "medium"), context_window: 272000 },
            ];
          }
          // a free account's list (catalog.rs `grok_details`): one model, no levels
          if (a.provider === "grok") return [{ ...row("grok-4.7", "Grok 4.7", []), cli_default: true }];
          if (a.provider !== "claude") return [];
          const lv = ["low", "medium", "high", "xhigh", "max"];
          return [
            { ...row("opus", "Opus", lv, "Opus 5.5 · Best for everyday, complex tasks"), cli_default: true },
            row("fable", "Fable", lv, "Fable 5.1 · Most capable for your hardest and longest-running tasks"),
            row("sonnet", "Sonnet", lv, "Sonnet 5.5 · Efficient for routine tasks"),
            row("haiku", "Haiku", [], "Haiku 4.5 · Fastest for quick answers"),
            row("claude-opus-5-5", "Opus 5.5", lv, "claude-opus-5-5"),
            row("claude-fable-5-1", "Fable 5.1", lv, "claude-fable-5-1"),
            row("claude-sonnet-5-5", "Sonnet 5.5", lv, "claude-sonnet-5-5"),
            row("claude-haiku-4-5-20251001", "Haiku 4.5", [], "claude-haiku-4-5-20251001"),
          ];
        }
        // an account made for the endpoint form, and the form's two commands
        // (endpoint.rs): the checks are the real ones' in miniature
        case "create_profile": {
          const pr: any = {
            id: `p${profiles.length + 1}`,
            provider: a.provider,
            label: a.label,
            home_dir: `/tmp/p${profiles.length + 1}`,
            account_hint: null,
            auth_kind: null,
            plan_type: null,
            quota: null,
            credits_balance: null,
            created_at: Math.floor(Date.now() / 1000),
          };
          profiles.push(pr);
          return structuredClone(pr);
        }
        // Add account (SignInDialog): the browser answers after 3.5 s;
        // `?login=fail` it fails, `=hold` it never answers, `=terminal` the
        // sign-in opens a terminal instead
        case "login_profile": {
          const pr: any = profiles.find((x) => x.id === a.id);
          if (a.forceTerminal || loginMode === "terminal") {
            // (a terminal goes on whatever the window does)
            setTimeout(() => (pr.account_hint = "you@example.com"), 4000);
            return "terminal";
          }
          setTimeout(() => {
            emit("login-url", { id: pr.id, url: "https://example.com/sign-in", manual: pr.provider === "claude" });
            if (pr.provider === "copilot") emit("login-code", { id: pr.id, code: "A9F3-C840" });
          }, 500);
          signInMock.answer(pr, "you@example.com");
          return "browser";
        }
        case "login_cancel":
          signInMock.stop(String(a.id));
          return null;
        case "service_login_list":
          return new Promise((ok, no) => setTimeout(() => (loginMode === "nolist" ? no("offline") : ok(mockServices)), 900));
        case "service_login_web": {
          const pr: any = profiles.find((x) => x.id === a.id);
          const code = a.service === "github-copilot" ? "A9F3-C840" : a.service === "xai" ? "QNAK-8VRR" : null;
          signInMock.answer(pr, String(a.service));
          return new Promise((ok) => setTimeout(() => ok({ url: `https://example.com/sign-in${a.service === "xai" ? `?user_code=${code}` : ""}`, code, opened: !code }), 700));
        }
        case "service_login_key": {
          const pr: any = profiles.find((x) => x.id === a.id);
          return new Promise((ok, no) =>
            setTimeout(() => {
              if (loginMode === "fail") return no("not saved");
              Object.assign(pr, { account_hint: String(a.service), auth_kind: "apikey" });
              ok(null);
            }, 700),
          );
        }
        case "removed_provider_data":
          return new URLSearchParams(location.search).has("removed") ? ["gemini", "kimi", "cursor"] : [];
        case "remove_removed_provider_data":
          return 3;
        case "delete_profile": {
          const i = profiles.findIndex((x) => x.id === a.id);
          if (i >= 0) profiles.splice(i, 1);
          return null;
        }
        case "endpoint_configure": {
          const prof: any = profiles.find((x) => x.id === a.id);
          if (!prof) throw "profile not found";
          const f = a.form as { preset: string; base_url: string; token?: string | null; model?: string | null; fast_model?: string | null };
          if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./~%-]*)?$/i.test(f.base_url) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(f.base_url))
            throw "endpoint:url:scheme";
          if (!f.token && !prof.endpoint) throw "endpoint:token-missing";
          if (f.model && /\s|^-/.test(f.model)) throw "endpoint:model";
          prof.endpoint = {
            preset: f.preset,
            base_url: f.base_url.replace(/\/+$/, ""),
            model: f.model || null,
            fast_model: f.fast_model || null,
            plan: f.preset === "zai" || f.preset === "minimax",
          };
          prof.account_hint = new URL(prof.endpoint.base_url).hostname.replace(/^www\./, "");
          prof.auth_kind = "apikey";
          return structuredClone(prof);
        }
        case "endpoint_clear": {
          const prof: any = profiles.find((x) => x.id === a.id);
          if (!prof) throw "profile not found";
          delete prof.endpoint;
          prof.account_hint = null;
          prof.auth_kind = null;
          return structuredClone(prof);
        }
        case "search_messages":
          return [];
        case "hotkey_status":
          return null;
        // (the browser's own recogniser, or a stand-in a test puts on the page)
        case "dictation_supported":
          return true;
        // attachments stay where they are in the mock (the real one copies pictures)
        case "import_attachment":
          return a.path;
        case "save_attachment":
          return `/Users/demo/.renviel/attachments/${a.name}`;
        // Settings → Appearance → Backgrounds → Your picture: the dialog picks a
        // demo photo, read as a picture drawn here (a sun over hills)
        case "plugin:dialog|open":
          return (a.options?.filters ?? []).some((f: { extensions: string[] }) => f.extensions.includes("png")) ? "/Users/demo/Pictures/hills.png" : null;
        case "background_image_read": {
          const cv = document.createElement("canvas");
          cv.width = 640;
          cv.height = 400;
          const c = cv.getContext("2d")!;
          const sky = c.createLinearGradient(0, 0, 0, 400);
          sky.addColorStop(0, "#1b2a6b");
          sky.addColorStop(0.6, "#f08a4b");
          c.fillStyle = sky;
          c.fillRect(0, 0, 640, 400);
          c.fillStyle = "#ffe9a8";
          c.beginPath();
          c.arc(420, 230, 60, 0, 7);
          c.fill();
          c.fillStyle = "#13202b";
          c.beginPath();
          c.moveTo(0, 400);
          for (let x = 0; x <= 640; x += 20) c.lineTo(x, 300 - Math.sin(x / 70) * 40 - Math.sin(x / 23) * 10);
          c.lineTo(640, 400);
          c.fill();
          return cv.toDataURL("image/png");
        }
        default:
          return null;
      }
    }),
    { shouldMockEvents: true },
  );
  installMockImages();
  // `?device`: an agent asks to act on a simulator (devices.rs's question)
  if (new URLSearchParams(location.search).has("device")) {
    setTimeout(() => void emit("agent-device", { req: 5, kind: "ask", session_id: "s1", platform: "ios", device: "iPhone 17 Pro", action: "open", target: "https://example.com/docs?q=device", site: "https://example.com" }), 1500);
  }
  if (agentBrowserMode != null) setTimeout(askAgentBrowser, 1500);
  // `?deviceact`: an agent taps, types, swipes, holds and presses Home on the
  // iPhone 17 simulator (devices.rs `act`), then its turn ends (`done`), while
  // another session taps the Pixel 9 and ends first: open the Device panel to
  // see the cursor and the badge
  if (new URLSearchParams(location.search).has("deviceact")) {
    const base = { kind: "act", session_id: "s1", platform: "ios", id: "SIM-1", device: "iPhone 17", x: null, y: null, to: null, detail: "" };
    const steps = [
      { ...base, action: "tap", x: 195, y: 728 },
      { ...base, action: "type", detail: "hello@example.com" },
      { ...base, action: "swipe", x: 195, y: 600, to: { x: 195, y: 200 } },
      { ...base, action: "long_press", x: 120, y: 300 },
      { ...base, action: "key", detail: "home" },
    ];
    const loop = (i: number) => {
      // a second session on the Pixel 9 meanwhile: its turn ends first and
      // leaves s1's badge and cursor alone
      if (i === 1) void emit("agent-device", { ...base, session_id: "s2", platform: "android", id: "emulator-5554", device: "Pixel 9", action: "tap", x: 195, y: 728 });
      if (i === 3) void emit("agent-device", { kind: "done", session_id: "s2" });
      if (i < steps.length) {
        void emit("agent-device", steps[i]);
        setTimeout(() => loop(i + 1), 2200);
      } else {
        void emit("agent-device", { kind: "done", session_id: "s1" });
        setTimeout(() => loop(0), 4000);
      }
    };
    setTimeout(() => loop(0), 2500);
  }
  // `?computer`: an agent asks to use TextEdit (computer_use.rs's question)
  if (new URLSearchParams(location.search).has("computer")) {
    setTimeout(() => void emit("computer-use", { req: 7, kind: "ask", session_id: "s1", app: "TextEdit", bundle: "com.apple.TextEdit" }), 1500);
  }
  // `?resume`: this window starts while a supervised turn already waits for an
  // answer — what a reload mid-turn looks like. The request is asked before
  // anything listens, so its card reaches the window only through resync_turns.
  if (new URLSearchParams(location.search).has("resume")) {
    settings.permissions.codex = "supervised";
    void fakeTurn(session.id, "Add the missing type definitions", true);
  }
  startAttention?.();
}
