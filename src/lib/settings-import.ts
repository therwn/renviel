// Settings → Data → Import: an exported file is hand-editable and could come
// from anywhere, so it is checked field by field against the Settings shape
// before it is staged. A wrong-shaped value used to reach the modal as-is —
// an `mcp_servers` entry without `command` crashed the render (`.trim()` on
// undefined, no error boundary) and a mistyped scalar only failed at Save
// with serde's raw error.
import type { Settings } from "../api";
import { tt } from "../i18n";
import { oneLine } from "./one-line";
import { normalizeAppearance } from "./appearance";
import { cleanBindings } from "./keybindings";
import { isBuiltinCommand } from "./slash-commands";

/** the imported value at `field` (e.g. `mcp_servers[0].command`) is invalid */
export class SettingsImportError extends Error {
  constructor(public field: string) {
    super(field);
  }
}

/** validate one value, returning the cleaned copy to stage */
type Check = (v: unknown, path: string) => unknown;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const fail = (path: string): never => {
  throw new SettingsImportError(path);
};

const str: Check = (v, p) => (typeof v === "string" ? v : fail(p));
const bool: Check = (v, p) => (typeof v === "boolean" ? v : fail(p));
const strOrNull: Check = (v, p) => (v === null || typeof v === "string" ? v : fail(p));
const oneOf =
  (...allowed: string[]): Check =>
  (v, p) =>
    typeof v === "string" && allowed.includes(v) ? v : fail(p);
/** the zoom levels the app applies (App clamps to the same range) */
const scale: Check = (v, p) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0.85 && v <= 1.25 ? v : fail(p);
const strMapOf =
  (item: Check): Check =>
  (v, p) => {
    if (!isObj(v)) return fail(p);
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = item(x, `${p}.${k}`);
    return out;
  };
const strMap: Check = strMapOf(str);
/** A model id or effort level reaches a CLI's argv as the word after `-m` /
 *  `--effort`: one that starts with `-` could be read as an option of its own
 *  (a stranger's file must not be able to spell `--auto` there), and
 *  whitespace or control characters are never part of an id. Empty = "the
 *  CLI's default" (Settings drops it). */
const argValue =
  (max: number): Check =>
  (v, p) =>
    typeof v === "string" &&
    v.length <= max &&
    !v.startsWith("-") &&
    // eslint-disable-next-line no-control-regex
    !/[\s\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{E0000}-\u{E007F}]/u.test(v)
      ? v
      : fail(p);
const arrayOf =
  (item: Check): Check =>
  (v, p) =>
    Array.isArray(v) ? v.map((x, i) => item(x, `${p}[${i}]`)) : fail(p);
/** an object with exactly these fields — `optional` ones may be absent and
 *  then take `defaults`; unknown fields are dropped */
const record =
  (fields: Record<string, Check>, defaults: Record<string, unknown> = {}): Check =>
  (v, p) => {
    if (!isObj(v)) return fail(p);
    const out: Record<string, unknown> = {};
    for (const [k, check] of Object.entries(fields)) {
      if (v[k] === undefined) {
        if (!(k in defaults)) fail(`${p}.${k}`);
        out[k] = defaults[k];
      } else {
        out[k] = check(v[k], `${p}.${k}`);
      }
    }
    return out;
  };

// mirrors model.rs `McpServer` / `Shortcut` / `ProjectMeta` (serde defaults
// = the optional fields here)
const mcpServer = record(
  { name: str, command: str, args: arrayOf(str), env: strMap, profiles: arrayOf(str), off: arrayOf(str) },
  { args: [], env: {}, profiles: [], off: [] }
);
const shortcut = record({ name: str, prompt: str });
const customCli = record({ id: str, name: str, command: str, args: arrayOf(str), enabled: bool }, { args: [], enabled: false });
const quickAction = record({ name: str, command: str, on_worktree: bool }, { on_worktree: false });
// mirrors model.rs `Workflow` / `WorkflowStep` (src/lib/workflows.ts)
const workflowStep = record(
  { id: str, mode: oneOf("run", "review"), profile_id: strOrNull, prompt: str },
  { profile_id: null, prompt: "" }
);
const workflow = record({ id: str, name: str, steps: arrayOf(workflowStep) }, { steps: [] });
// mirrors automations.rs `Automation` / `Schedule` (src/lib/automations.ts). The
// schedule's anchors (`last_run_at`, `armed_at`) are this machine's own: an
// imported automation counts from the moment it arrives.
const clockTime: Check = (v, p) => (typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v) ? v : fail(p));
const schedule: Check = (v, p) => {
  if (!isObj(v)) return fail(p);
  const times = (k: string) => clockTime(v.time, `${p}.${k}`);
  switch (v.kind) {
    case "every":
      return { kind: "every", minutes: typeof v.minutes === "number" && Number.isInteger(v.minutes) ? v.minutes : fail(`${p}.minutes`) };
    case "daily":
    case "weekdays":
      return { kind: v.kind, time: times("time") };
    case "weekly":
      return {
        kind: "weekly",
        days: Array.isArray(v.days) && v.days.every((d) => Number.isInteger(d)) ? [...v.days] : fail(`${p}.days`),
        time: times("time"),
      };
    default:
      return fail(`${p}.kind`);
  }
};
// a token budget (lib/budgets.ts): a whole number of tokens, or none
const tokenCap: Check = (v, p) => (v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0) ? v : fail(p));
const automationFields = record(
  {
    id: str,
    name: str,
    prompt: str,
    profile_id: str,
    workdir: str,
    schedule,
    mode: oneOf("readonly", "branch"),
    enabled: bool,
    token_cap: tokenCap,
    day_token_cap: tokenCap,
  },
  // (absent = no budget, and no key written: an older file reads as it did)
  { enabled: true, token_cap: undefined, day_token_cap: undefined }
);
// A file can bring in prompts that would run on their own: an imported
// automation arrives switched OFF, the person switches it on (automations.rs
// `reconcile` does the same for an id it has never seen).
const automation: Check = (v, p) => ({ ...(automationFields(v, p) as Record<string, unknown>), enabled: false });
const projectLook = record(
  { name: strOrNull, emoji: strOrNull, color: strOrNull },
  { name: null, emoji: null, color: null }
);
// the folder's default account: written only when set (like model.rs), so an
// export without one stays as it was
const project: Check = (v, p) => {
  const out = projectLook(v, p) as Record<string, unknown>;
  const account = (v as Record<string, unknown>).profile_id;
  if (account !== undefined && account !== null) out.profile_id = str(account, `${p}.profile_id`);
  return out;
};
const projects: Check = (v, p) => {
  if (!isObj(v)) return fail(p);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, project(x, `${p}.${k}`)]));
};
// mirrors check.rs `ProjectCheck`, filed by the repository's folder (src/lib/check.ts)
const projectCheck = record({ command: str, auto: bool }, { auto: false });
// A file can bring in a command that would run after every turn: like an
// automation, an imported check arrives with `auto` OFF, the person switches it on.
const checks: Check = (v, p) => {
  if (!isObj(v)) return fail(p);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, { ...(projectCheck(x, `${p}.${k}`) as Record<string, unknown>), auto: false }]));
};

/** every Settings field an export carries */
const FIELDS: Record<keyof Settings, Check> = {
  mcp_servers: arrayOf(mcpServer),
  projects,
  tools_dir: strOrNull,
  bins: strMap,
  permissions: strMap,
  models: strMapOf(argValue(200)),
  efforts: strMapOf(argValue(40)),
  theme: oneOf("dark", "light", "system"),
  language: oneOf("system", "en", "tr"),
  allow_api_billing: bool,
  custom_instructions: str,
  shortcuts: arrayOf(shortcut),
  notify_done: bool,
  notify_limit: bool,
  debug_log: bool,
  global_hotkey: str,
  capture_hotkey: str,
  capture_text: bool,
  default_workdir: strOrNull,
  auto_update_check: bool,
  update_channel: oneOf("stable", "beta"),
  ui_scale: scale,
  density: oneOf("comfortable", "compact"),
  // only how the app looks: anything it doesn't know falls back to the default
  appearance: (v, p) => (isObj(v) ? normalizeAppearance(v) : fail(p)),
  notify_sound: bool,
  notch_island: bool,
  keep_awake: bool,
  auto_archive: bool,
  usage_stats: bool,
  onboarded: bool,
  workflows: arrayOf(workflow),
  quick_actions: arrayOf(quickAction),
  custom_clis: arrayOf(customCli),
  automations: arrayOf(automation),
  checks,
  codex_live: bool,
  // it can use up a plan: typed, then dropped (IMPORT_NEVER)
  codex_persistent: bool,
  claude_live_steer: bool,
  claude_task_list: bool,
  // a permission (the renviel tools read other sessions): typed, then dropped (IMPORT_NEVER)
  agent_tools: bool,
  auto_compact: bool,
  cli_auto_compact: bool,
  // read so a file's value is typed, then dropped (IMPORT_NEVER): which folders are
  // trusted is the person's own record, never a file's
  trusted_folders: arrayOf(str),
  folders_trust_seeded: bool,
  memory_enabled: bool,
  // read, then dropped (IMPORT_NEVER): a file must not let proposed notes in
  // without the person seeing them
  memory_auto_accept: bool,
  // read, then dropped (IMPORT_NEVER): this copy's own choice to change its programs
  cli_auto_update: bool,
  memory_off: arrayOf(str),
  // a permission: typed, then dropped (IMPORT_NEVER)
  agent_devices: bool,
  computer_use: bool,
  // never imported (IMPORT_NEVER): it decides what a picture spends
  image_gen: (v, k) => {
    if (!isObj(v) || typeof v.source !== "string") throw new SettingsImportError(k);
    return v;
  },
  // never imported (IMPORT_NEVER); checked like the rest so a file can't break the import
  computer_use_apps: (v, k) => {
    if (!Array.isArray(v) || !v.every((a) => isObj(a) && typeof a.bundle === "string" && typeof a.name === "string")) throw new SettingsImportError(k);
    return v;
  },
  // the browser's named profiles are this machine's own (their data never
  // travels with a file): typed, then dropped (IMPORT_NEVER)
  browser_profiles: (v, k) => {
    if (!Array.isArray(v) || !v.every((p) => isObj(p) && typeof p.id === "string" && typeof p.name === "string")) throw new SettingsImportError(k);
    return v as { id: string; name: string }[];
  },
  // a permission over what a terminal shows: typed, then dropped (IMPORT_NEVER)
  agent_terminal_read: bool,
  // the in-app browser's inspector: this machine's own choice, typed, then
  // dropped (IMPORT_NEVER)
  browser_devtools: bool,
  // only an offer in the chat; nothing runs without a click
  verify_after_changes: bool,
  notify_approval: bool,
  notify_question: bool,
  // only keys of the app's own: unknown ids, bad or reserved keys and a key
  // used twice are dropped (lib/keybindings.ts)
  keybindings: (v, p) => (isObj(v) ? cleanBindings(v) : fail(p)),
  follow_up: oneOf("queue", "steer"),
  model_favorites: arrayOf(record({ provider: str, model: argValue(200) })),
  fallback_models: strMapOf(argValue(200)),
  transcript_view: oneOf("normal", "thinking", "verbose", "answers"),
  // it removes folders: typed, then dropped (IMPORT_NEVER)
  worktree_cleanup: (v, k) => {
    if (!isObj(v) || !Number.isInteger(v.after_days) || (v.after_days as number) < 0 || (v.after_days as number) > 365 || typeof v.on_merge !== "boolean")
      throw new SettingsImportError(k);
    return { after_days: v.after_days as number, on_merge: v.on_merge };
  },
  // dictation (lib/dictation-words.ts): words of one's own, filler removal
  dictation_words: (v, k) => {
    if (!Array.isArray(v) || v.length > 100 || !v.every((w) => isObj(w) && typeof w.heard === "string" && typeof w.written === "string" && w.heard.length <= 100 && w.written.length <= 100))
      throw new SettingsImportError(k);
    return v as { heard: string; written: string }[];
  },
  dictation_fillers: bool,
};

/** Parse an exported settings file (`{renviel_settings, settings}` or a
 *  bare settings object) into the known, well-typed fields to stage over
 *  the current settings. Unknown keys are ignored; a known key with the
 *  wrong shape throws SettingsImportError naming it; a file with none of
 *  the known keys throws a plain Error (not a settings file). */
export function parseSettingsImport(raw: unknown): Partial<Settings> {
  const src = isObj(raw) && isObj(raw.settings) ? raw.settings : raw;
  if (!isObj(src)) throw new Error("not a settings object");
  const out: Record<string, unknown> = {};
  for (const [k, check] of Object.entries(FIELDS)) {
    if (src[k] === undefined) continue;
    out[k] = check(src[k], k);
  }
  // the old guard: a settings export always carries these two
  if (!("theme" in out || "mcp_servers" in out)) throw new Error("not a settings object");
  return out as Partial<Settings>;
}

/** A saved prompt renamed on import: `from` is a name Renviel's own command
 *  takes, `to` the one it is kept under. */
export interface ShortcutRename {
  from: string;
  to: string;
}

/** A saved prompt named like one of Renviel's own commands (/undo, /fork…)
 *  would be hidden by it in the / menu, and Settings → Shortcuts refuses such a
 *  name. An imported one is kept, not dropped (its prompt may be the reason for
 *  the import), under the first free name `<name>-2`, `-3`… (free = no other
 *  imported prompt has it, in any case, and no command does), and the renames
 *  come back so the import can say so. */
export function unshadowShortcuts(imported: Partial<Settings>): { imported: Partial<Settings>; renamed: ShortcutRename[] } {
  const list = imported.shortcuts;
  if (!list?.some((sc) => isBuiltinCommand(sc.name))) return { imported, renamed: [] };
  const taken = new Set(list.map((sc) => sc.name.trim().toLowerCase()));
  const renamed: ShortcutRename[] = [];
  const shortcuts = list.map((sc) => {
    if (!isBuiltinCommand(sc.name)) return sc;
    const base = sc.name.trim();
    let n = 2;
    while (taken.has(`${base}-${n}`.toLowerCase())) n++;
    const to = `${base}-${n}`;
    taken.add(to.toLowerCase());
    renamed.push({ from: sc.name, to });
    return { ...sc, name: to };
  });
  return { imported: { ...imported, shortcuts }, renamed };
}

/** Keys an imported file never sets: they decide which programs run, with
 *  which permissions, on whose bill — a stranger's file must not carry them
 *  (set them in Settings yourself). */
export const IMPORT_NEVER: readonly (keyof Settings)[] = [
  // this copy's own choice, like the finished tour: a file never flips it
  "usage_stats",
  // a file never turns on what can use up a plan in one turn
  "codex_persistent",
  "bins",
  "tools_dir",
  "permissions",
  "allow_api_billing",
  "global_hotkey",
  "capture_hotkey",
  "capture_text",
  "custom_instructions",
  "trusted_folders",
  "folders_trust_seeded",
  "browser_profiles",
  "browser_devtools",
  "memory_auto_accept",
  "cli_auto_update",
  // Renviel's tools for agents read the person's other sessions
  "agent_tools",
  "agent_devices",
  "computer_use",
  "computer_use_apps",
  "image_gen",
  "agent_terminal_read",
  "worktree_cleanup",
];

/** Keys an import only sets when the person agrees to the list below (with
 *  the commands): they run a program or a prompt, or decide where new work
 *  happens, what is updated, what is logged or what a provider is sent. */
export const IMPORT_ASK: readonly (keyof Settings)[] = [
  "mcp_servers",
  "quick_actions",
  "custom_clis",
  "checks",
  "automations",
  "workflows",
  "shortcuts",
  "default_workdir",
  "auto_update_check",
  "update_channel",
  "projects",
  "debug_log",
  // whether the person's memory notes go into the prompts sent to a provider
  "memory_enabled",
  "memory_off",
];

/** s on one line (controls shown as ⏎), cut to `max` characters; a cut says
 *  how much was left out, so a long value can't pass for a short one */
function clip(s: string, max: number): string {
  const t = oneLine(s, Number.MAX_SAFE_INTEGER);
  return t.length > max ? `${t.slice(0, max - 1)}… (+${t.length - max + 1} chars)` : t;
}
/** the END of a path is the part that tells folders apart */
function clipPath(s: string, max: number): string {
  const t = oneLine(s, Number.MAX_SAFE_INTEGER);
  return t.length > max ? `…${t.slice(t.length - max + 1)}` : t;
}
/** the first words of a prompt: whitespace folded */
const excerpt = (s: string, max: number) => clip(s.replace(/\s+/g, " ").trim(), max);

/** arguments as typed, as many as fit; the rest are counted, never hidden */
function argList(args: string[], budget = 160): string {
  let out = "";
  let shown = 0;
  for (const a of args) {
    const piece = clip(a, 80);
    const next = shown ? `${out} ${piece}` : piece;
    if (shown && next.length > budget) break;
    out = next;
    shown++;
  }
  const more = args.length - shown;
  return more > 0 ? `${out} … +${more} more arg(s)` : out;
}

// names that change what an innocent-looking command runs come first
const RISKY_ENV = /^(NODE_|NPM_|PATH$|LD_|DYLD_|PYTHON|PERL|RUBY|BASH_ENV$|ENV$|IFS$|GIT_|.*PROXY$|.*_OPTIONS$|.*_PRELOAD$)/i;
function envNames(env: Record<string, string>, budget = 120): string {
  const keys = Object.keys(env);
  const names = [...keys.filter((k) => RISKY_ENV.test(k)), ...keys.filter((k) => !RISKY_ENV.test(k))];
  let out = "";
  let shown = 0;
  for (const n of names) {
    const piece = clip(n, 32);
    const next = shown ? `${out}, ${piece}` : piece;
    if (shown && next.length > budget) break;
    out = next;
    shown++;
  }
  const more = names.length - shown;
  return more > 0 ? `${out} +${more} more` : out;
}

/** how many steps of one workflow get a line of their own */
const WORKFLOW_STEPS_SHOWN = 6;

interface ImportLine {
  text: string;
  /** it runs a command or sends a prompt to an agent (the rest only changes settings) */
  runs: boolean;
}

/** One entry per thing the import carries. The lines that run something come
 *  FIRST (`importList` relies on it to say how many of the hidden ones do),
 *  and every part that decides what runs is bounded on its own, so a long
 *  name or a pile of arguments can't push the command or the env names out
 *  of the line. */
function importLines(imported: Partial<Settings>): ImportLine[] {
  const lines: ImportLine[] = [];
  const run = (text: string) => lines.push({ text, runs: true });
  const info = (text: string) => lines.push({ text, runs: false });
  for (const m of imported.mcp_servers ?? []) {
    // env values stay out (secrets), their names are shown: NODE_OPTIONS,
    // PATH or LD_PRELOAD change what an innocent-looking command runs
    const env = Object.keys(m.env ?? {});
    const scope = m.profiles?.length ? ` · ${m.profiles.length} account(s)` : "";
    const args = argList(m.args ?? []);
    run(
      `MCP · ${clip(m.name, 48)}: ${clip(m.command, 100)}${args ? ` ${args}` : ""}${
        env.length ? ` · env: ${envNames(m.env)}` : ""
      }${scope}`
    );
  }
  for (const q of imported.quick_actions ?? []) run(`${clip(q.name, 40)}: ${clip(q.command, 300)}`);
  for (const c of imported.custom_clis ?? []) {
    const args = argList(c.args ?? []);
    run(`CLI · ${clip(c.name, 48)}: ${clip(c.command, 100)}${args ? ` ${args}` : ""}`);
  }
  // a project check runs after turns, an automation sends its prompt to an agent on a timer
  for (const [folder, c] of Object.entries(imported.checks ?? {})) run(`Check · ${clipPath(folder, 60)}: ${clip(c.command, 300)}`);
  for (const a of imported.automations ?? []) run(`Automation · ${clip(a.name, 40)} (${a.mode}): ${excerpt(a.prompt, 120)}`);
  // a workflow's steps are prompts an agent runs one after another
  for (const w of imported.workflows ?? []) {
    run(`Workflow · ${clip(w.name, 40)}: ${w.steps.length} step(s)`);
    w.steps.slice(0, WORKFLOW_STEPS_SHOWN).forEach((st, i) => {
      run(`Workflow · ${clip(w.name, 40)} · step ${i + 1} (${st.mode}): ${excerpt(st.prompt, 120) || "(no prompt)"}`);
    });
    if (w.steps.length > WORKFLOW_STEPS_SHOWN) {
      run(`Workflow · ${clip(w.name, 40)} · +${w.steps.length - WORKFLOW_STEPS_SHOWN} more step(s) not shown`);
    }
  }
  for (const sc of imported.shortcuts ?? []) run(`Shortcut · /${clip(sc.name, 40)}: ${excerpt(sc.prompt, 80)}`);
  if (imported.default_workdir) info(`Default folder: ${clipPath(imported.default_workdir, 120)}`);
  if (imported.auto_update_check !== undefined) info(`Update checks: ${imported.auto_update_check ? "on" : "off"}`);
  if (imported.update_channel) info(`Update channel: ${imported.update_channel}`);
  if (imported.projects) info(`Folder settings: ${Object.keys(imported.projects).length} folder(s), replacing yours`);
  if (imported.debug_log !== undefined) info(`Debug log: ${imported.debug_log ? "on" : "off"}`);
  if (imported.memory_enabled !== undefined) info(`Memory: ${imported.memory_enabled ? "on" : "off"}`);
  if (imported.memory_off) info(`Memory off in: ${imported.memory_off.length} folder(s), replacing yours`);
  return lines;
}

/** What an import would add that RUNS a command or a prompt, or changes
 *  where work happens: one line apiece (control characters shown, never a
 *  line break of their own), for the confirmation the person sees first. */
export function importedCommands(imported: Partial<Settings>): string[] {
  return importLines(imported).map((l) => oneLine(l.text, 700));
}

/** How many of those lines run a command or a prompt. They come first, so
 *  when the list is cut the hidden ones are the last `runs - max`. */
export function importRunCount(imported: Partial<Settings>): number {
  return importLines(imported).filter((l) => l.runs).length;
}

/** The list for the dialog: at most `max` lines, then how many more (and,
 *  given `runCount`, how many of those carry a command or a prompt). */
export function importList(lines: string[], max = 30, runCount?: number): string {
  const shown = lines.slice(0, max);
  const hidden = lines.length - max;
  if (hidden > 0) {
    const runs = runCount === undefined ? undefined : Math.max(0, Math.min(hidden, runCount - max));
    shown.push(
      runs === undefined
        ? `… +${hidden}`
        : tt("settings.data.importMore", { n: String(hidden), runs: String(runs) })
    );
  }
  return shown.join("\n");
}

/** The import without the keys it never sets; with `allowCommands` false the
 *  `IMPORT_ASK` ones (commands, prompts, folders, update channel…) go too. Imported quick
 *  actions never start by themselves on a new worktree. */
export function reviewImport(imported: Partial<Settings>, allowCommands: boolean): Partial<Settings> {
  const out: Partial<Settings> = { ...imported };
  for (const k of IMPORT_NEVER) delete out[k];
  if (!allowCommands) {
    for (const k of IMPORT_ASK) delete out[k];
  } else if (out.quick_actions) {
    out.quick_actions = out.quick_actions.map((q) => ({ ...q, on_worktree: false }));
  }
  // an imported CLI is never started until the person switches it on
  if (out.custom_clis) out.custom_clis = out.custom_clis.map((c) => ({ ...c, enabled: false }));
  return out;
}
