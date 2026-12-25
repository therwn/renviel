// A tool call said in plain words for its row in the chat and the working
// line (owner, 2026-10-27: rows like `Glob {"pattern":"src/**/*.ts"}` or
// `mcp__playwright__browser_navigate {"url":…}` read as code, so the raw call
// isn't shown). The exact input stays one click
// away: the row opens to it. Shell commands go through `commandLabel`.
import { dict, type I18nKey } from "../i18n";
import { commandLabel } from "./command-label";
import { computerDone, keyLabel } from "./computer-use";
import { IS_MAC } from "./platform";
import { deviceKeyName, deviceName, deviceOfResult, linkSite } from "./devices";
import { showInvisible } from "./untrusted";

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** What a row knows besides the call: its result (CLIs with call ids:
 *  Claude, Codex), and `ok` false when it is an error (computer use never
 *  reads a name from one). */
export type ToolRowContext = { output?: string | null; ok?: boolean };

const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** a string field of a tool's input, read from its JSON — also when the
 *  backend cut the JSON short (300 characters) and it no longer parses */
export function inputField(text: string, keys: string[]): string {
  const s = text.trim();
  if (!s.startsWith("{")) return "";
  try {
    const v = JSON.parse(s) as Record<string, unknown>;
    for (const k of keys) if (typeof v[k] === "string" && v[k]) return v[k] as string;
    return "";
  } catch {
    for (const k of keys) {
      const m = new RegExp(`"${k}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`).exec(s);
      if (m?.[1]) {
        try {
          return JSON.parse(`"${m[1]}"`) as string;
        } catch {
          return m[1];
        }
      }
    }
    return "";
  }
}

/** `browser_navigate` → "browser navigate", `ExitPlanMode` → "exit plan mode" */
export function humanize(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
}

const cap = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** the CLIs' many names for the same few things */
function family(name: string): string {
  const n = name.toLowerCase().replace(/[\s_-]/g, "");
  if (["bash", "shell", "command", "runshellcommand", "execcommand", "localshell", "terminal", "runterminalcmd", "runterminalcommand"].includes(n)) return "shell";
  if (["read", "readfile", "view", "viewfile", "readmanyfiles"].includes(n)) return "read";
  if (["write", "writefile", "create", "createfile"].includes(n)) return "write";
  if (["edit", "multiedit", "editfile", "strreplace", "strreplaceeditor", "replace", "searchreplace", "applypatch", "patch", "filechange", "notebookedit"].includes(n)) return "edit";
  if (["glob", "findfiles", "filesearch", "list", "ls", "listdir", "listdirectory", "listfiles"].includes(n)) return "files";
  if (["grep", "search", "searchfilecontent", "codebasesearch", "rg"].includes(n)) return "grep";
  if (["webfetch", "fetch", "readurl"].includes(n)) return "fetch";
  if (["websearch", "googlewebsearch"].includes(n)) return "websearch";
  if (["task", "agent", "subagent", "spawnagent", "spawnsubagent"].includes(n)) return "agent";
  if (["todowrite", "todoread", "updateplan", "todo", "createplan", "taskcreate", "taskupdate", "tasklist", "taskget"].includes(n)) return "plan";
  if (["delete", "deletefile"].includes(n)) return "delete";
  // Grok 2's own script tool ({code})
  if (n === "execute") return "script";
  if (n === "skill") return "skill";
  // Claude Code 2.1.32x offers most tools as deferred ones the model loads
  // first ("select:TaskCreate,TaskUpdate" or a keyword search)
  if (n === "toolsearch") return "toolsearch";
  if (n === "webopen") return "fetch";
  if (n === "webfind") return "find";
  return "";
}

/** Renviel's own reading tools (renviel_tools.rs, agent_browser.rs) in the
 *  words of their row: "Read the last 80 lines of Terminal 2". "" = not one
 *  of them. `input` = the call's JSON input when the CLI shows it. */
export function renvielPhrase(tool: string, input: string, t: T, row: ToolRowContext = {}): string {
  const num = (k: string): string => {
    const m = new RegExp(`"${k}"\\s*:\\s*"?(\\d+)`).exec(input);
    return m?.[1] ?? "";
  };
  switch (tool) {
    case "terminal_read": {
      // Codex's rows carry no input: how many lines of which terminal is unknown
      if (!input.trim()) return t("agentTools.stage.terminalReadAny");
      const n = num("lines") || "80";
      const id = inputField(input, ["id"]) || num("id");
      const which = id.slice(id.lastIndexOf("#") + 1);
      return /^\d+$/.test(which)
        ? t("agentTools.stage.terminalRead", { n, name: which })
        : t("agentTools.stage.terminalReadNewest", { n });
    }
    case "terminal_list":
      return t("agentTools.stage.terminalList");
    case "browser_console":
      return inputField(input, ["level"]) === "error" ? t("agentTools.stage.consoleErrors") : t("agentTools.stage.console");
    case "browser_network":
      return /"failed"\s*:\s*true/.test(input) ? t("agentTools.stage.networkFailed") : t("agentTools.stage.network");
    case "browser_screenshot":
      return t("agentTools.stage.screenshot");
    case "browser_eval_read":
      return t("agentTools.stage.eval");
    case "browser_open": {
      // the site, as the toolbar shows it (punycode stays punycode)
      let host = "";
      try {
        host = new URL(inputField(input, ["url"])).host;
      } catch {
        /* no address (Codex's rows carry no input) */
      }
      return host ? t("agentTools.stage.browserOpen", { host: clip(host) }) : t("agentTools.stage.browserOpenAny");
    }
    case "browser_snapshot":
      return t("agentTools.stage.browserSnapshot");
    case "browser_click": {
      const ref = num("ref");
      return ref ? t("agentTools.stage.browserClick", { ref }) : t("agentTools.stage.browserClickAny");
    }
    case "browser_type": {
      // the element, never the text: it may be a one-time code the page's
      // cursor hides (the row opens to the whole input)
      const ref = num("ref");
      return ref ? t("agentTools.stage.browserType", { ref }) : t("agentTools.stage.browserTypeAny");
    }
    case "browser_press": {
      const key = inputField(input, ["key"]);
      return key ? t("agentTools.stage.browserPress", { key: clip(key, 20) }) : t("agentTools.stage.browserPressAny");
    }
    case "visual_guide":
      return t("agentTools.stage.visualGuide");
    case "session_read":
      return t("agentTools.stage.sessionRead");
    case "session_search": {
      const q = inputField(input, ["query"]);
      return q ? t("agentTools.stage.sessionSearch", { q: clip(q, 32) }) : t("agentTools.stage.sessionRead");
    }
  }
  if (tool.startsWith("computer_")) return computerPhrase(tool, input, t, row);
  if (tool.startsWith("device_")) return devicePhrase(tool, input, t, row);
  return "";
}

/** The device tools (devices.rs) in words naming the device and what was
 *  done: "Tapped on Pixel 9", "Typed “hello” on iPhone 17". The device is
 *  the one the result names (devices.rs `done_on`), else the one named by
 *  the call's `id` (its name when the panel or an earlier call told it), else
 *  "the device": a running, refused or failed call names none, and a guess
 *  from what the session acted on before could name the wrong one (the
 *  person may have picked another device meanwhile). "" = not one. */
function devicePhrase(tool: string, input: string, t: T, row: ToolRowContext): string {
  const id = inputField(input, ["id"]);
  const named = deviceOfResult(row.output) || (id ? deviceName(id) || id : "");
  const device = named ? clip(showInvisible(named), 32) : t("agentTools.stage.deviceThe");
  const say = (key: I18nKey, vars: Record<string, string> = {}) => cap(t(key, { device, ...vars }));
  switch (tool) {
    case "device_list":
      return t("agentTools.stage.deviceList");
    case "device_screenshot":
      return say("agentTools.stage.deviceShot");
    case "device_tap":
      return say("agentTools.stage.deviceTap");
    case "device_long_press":
      return say("agentTools.stage.deviceLongPress");
    case "device_swipe":
      return say("agentTools.stage.deviceSwipe");
    case "device_key": {
      const k = inputField(input, ["key"]);
      return say("agentTools.stage.deviceKey", { key: deviceKeyName(k, t) || clip(k, 20) || "…" });
    }
    case "device_type":
      return say("agentTools.stage.deviceType", { text: clip(showInvisible(inputField(input, ["text"])), 32) || "…" });
    case "device_install":
      return say("agentTools.stage.deviceInstall");
    case "device_launch":
      return say("agentTools.stage.deviceLaunch", { app: clip(inputField(input, ["app"]), 40) || "…" });
    case "device_open_url": {
      const site = linkSite(inputField(input, ["url"]));
      return say("agentTools.stage.deviceOpen", { site: clip(showInvisible(site), 40) || "…" });
    }
  }
  return "";
}

/** Computer use's tools (computer_use.rs) in words. Once the call is done
 *  its result names the element and the app ("clicked “Save” in Notes"), and
 *  the row says that; while it runs, or when it failed, the input is all
 *  there is: the app looked at, the text typed, the key, and only as a last
 *  resort the element's number in the agent's snapshot or the point.
 *  "" = not one of them. */
function computerPhrase(tool: string, input: string, t: T, row: ToolRowContext): string {
  const done = computerDone(row.ok === false ? null : row.output);
  if (done) {
    const app = clip(done.app, 32);
    const label = done.label ? clip(done.label, 40) : "";
    const typed = inputField(input, ["text"]);
    const v = done.verb;
    const aimed = (tool === "computer_click" && (v === "click" || v === "double" || v === "right")) || (tool === "computer_scroll" && (v === "scrollDown" || v === "scrollUp"));
    if (aimed) return label ? t(`cu.stage.${v}On`, { label, app }) : t(`cu.stage.${v}In`, { app });
    switch (`${tool}:${v}`) {
      case "computer_type:type":
        return typed ? t("cu.stage.typeIn", { text: clip(typed.replace(/\s+/g, " "), 40), app }) : t("cu.stage.typeAnyIn", { app });
      case "computer_key:key":
        return t("cu.stage.keyIn", { key: clip(done.key, 24), app });
    }
  }
  const n = (k: string): string => {
    const m = new RegExp(`"${k}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(input);
    return m ? String(Math.round(Number(m[1]))) : "";
  };
  const flag = (k: string) => new RegExp(`"${k}"\\s*:\\s*true`).test(input);
  const ref = n("ref");
  const x = n("x");
  const y = n("y");
  const at = x && y;
  switch (tool) {
    case "computer_apps":
      return t("cu.stage.apps");
    case "computer_snapshot": {
      const app = inputField(input, ["app"]);
      return app ? t("cu.stage.look", { app: clip(app, 32) }) : t("cu.stage.lookAny");
    }
    case "computer_click": {
      const kind = flag("double") ? "double" : flag("right") ? "right" : "click";
      if (ref) return t(`cu.stage.${kind}`, { n: ref });
      if (at) return t(`cu.stage.${kind}At`, { x, y });
      return t("cu.stage.clickAny");
    }
    case "computer_type": {
      const text = inputField(input, ["text"]);
      return text ? t("cu.stage.type", { text: clip(text.replace(/\s+/g, " "), 40) }) : t("cu.stage.typeAny");
    }
    case "computer_key": {
      const key = inputField(input, ["key"]);
      return key ? t("cu.stage.key", { key: clip(keyLabel(key, IS_MAC), 24) }) : t("cu.stage.keyAny");
    }
    case "computer_scroll": {
      const up = Number(n("lines")) < 0;
      if (ref) return t(up ? "cu.stage.scrollUp" : "cu.stage.scrollDown", { n: ref });
      if (at) return t(up ? "cu.stage.scrollUpAt" : "cu.stage.scrollDownAt", { x, y });
      return t("cu.stage.scrollAny");
    }
  }
  return "";
}

/** a few plain words for a tool call that `toolLabel`'s own cases don't name */
export function toolPhrase(name: string, detail: string, t: T, row: ToolRowContext = {}): string {
  const first = (detail.split("\n")[0] ?? "").trim();
  const json = first.startsWith("{");
  // a value from the input, else the detail itself when it isn't JSON
  const pick = (...keys: string[]) => inputField(first, keys) || (json ? "" : first);
  // MCP: `mcp__server__tool` (Claude), Codex's `mcp_tool_call` with the tool's name
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp?.[1] === "renviel") {
    const own = renvielPhrase(mcp[2], first, t, row);
    if (own) return own;
  }
  if (mcp) return t("chat.stage.mcp", { server: mcp[1].replace(/_/g, " "), tool: humanize(mcp[2]) });
  // a CLI that names a server's tool `<server>_<tool>` or `<server>-<tool>`
  // (Pi; the others' rows come as `mcp__renviel__…`)
  const own = /^renviel[_-](.+)$/.exec(name);
  if (own) {
    const said = renvielPhrase(own[1], first, t, row);
    if (said) return said;
  }
  // Codex names the tool alone (`renviel/terminal_read`, or just its name)
  if (name === "mcp_tool_call") {
    const own = renvielPhrase(first.replace(/^renviel[/:._ -]+/, ""), "", t, row);
    if (own) return own;
  }
  if (name === "mcp_tool_call" || name === "custom_tool_call") return first && !json ? cap(humanize(first)) : t("chat.stage.tool");
  switch (family(name)) {
    case "shell": {
      const cmd = pick("command", "cmd");
      return cmd ? commandLabel(cmd, t) : t("chat.stage.tool");
    }
    case "read": {
      const f = pick("file_path", "path", "absolute_path", "target_file");
      return f ? t("chat.stage.read", { target: clip(base(f)) }) : t("chat.stage.readFiles");
    }
    case "write": {
      const f = pick("file_path", "path", "target_file");
      return f ? t("chat.stage.wrote", { target: clip(base(f)) }) : t("chat.stage.wroteFiles");
    }
    case "edit": {
      const f = pick("file_path", "path", "notebook_path", "target_file");
      return f ? t("chat.stage.edited", { target: clip(base(f)) }) : t("chat.stage.editedFiles");
    }
    case "delete": {
      const f = pick("file_path", "path", "target_file");
      return f ? t("chat.stage.deleted", { target: clip(base(f)) }) : cap(humanize(name));
    }
    case "script":
      return t("chat.stage.script");
    case "files": {
      // a glob pattern says little; a folder does
      const at = inputField(first, ["path", "dir_path", "directory", "target_directory"]);
      // (Grok 2 gives one string: the folder and the pattern in it; a folder
      // can be named `[id]`)
      const parts = at?.split("/") ?? [];
      const pattern = parts.findIndex((p) => /[*?]|\{[^}]*,/.test(p));
      const dir = pattern < 0 ? at : parts.slice(0, pattern).join("/");
      return dir && dir !== "." ? t("chat.stage.filesIn", { target: clip(base(dir)) }) : t("chat.stage.files");
    }
    case "grep": {
      const q = pick("pattern", "query", "regex");
      return q ? t("chat.stage.grep", { target: clip(q, 32) }) : t("chat.stage.grepAny");
    }
    case "fetch": {
      const u = pick("url");
      let host = u;
      try {
        host = new URL(u).host;
      } catch {
        /* not a URL: keep it */
      }
      return host ? t("chat.stage.opened", { target: clip(host) }) : t("chat.stage.fetched");
    }
    case "find":
      return t("chat.stage.found", { target: clip(first, 48) });
    case "websearch":
      return t("chat.stage.searched", { target: clip(pick("query"), 48) });
    case "agent": {
      const d = inputField(first, ["description", "subagent_type", "name"]);
      return d ? t("chat.stage.agentOn", { target: clip(d, 48) }) : t("chat.stage.agent");
    }
    case "plan":
      return t("chat.stage.plan");
    case "skill": {
      const s = inputField(first, ["skill", "name", "command"]);
      return s ? t("chat.stage.skillNamed", { target: clip(s) }) : t("chat.stage.skill");
    }
    case "toolsearch": {
      const q = inputField(first, ["query"]);
      const sel = /^select:(.+)$/i.exec(q.trim());
      if (sel) {
        const names = sel[1].split(",").map((x) => x.trim()).filter(Boolean);
        return t("chat.stage.toolsLoaded", { target: clip(names.join(", "), 48) });
      }
      return t("chat.stage.toolsLooked");
    }
  }
  // anything else: its name in words, never its raw input
  return cap(humanize(name)) || t("chat.stage.tool");
}

/** the steps Renviel itself writes, in English (`e.step = …` in main.rs,
 *  check.rs and claude_approvals.rs): said in the UI's language */
function ownStep(s: string, t: T): string | null {
  if (s === "Waiting for your answer") return t("ws.question.waiting");
  if (s === "Waiting for background tasks…") return t("chat.stage.background");
  if (s === "Compacting context…") return t("chat.status.compacting");
  const ask = /^Waiting for approval: ([\s\S]*)$/.exec(s);
  if (ask) return ask[1].trim() ? t("chat.stage.approval", { target: clip(ask[1].trim()) }) : t("ws.approval.waiting");
  const check = /^Running check: ([\s\S]*)$/.exec(s);
  if (check) return t("check.running", { cmd: clip(check[1].trim()) });
  return null;
}

/** `t` for a step that is still running: "Running the tests", where the row of
 *  a finished one says "Ran the tests" (a wording's `.now` twin; one without a
 *  twin, such as a server's own tool name, stays as it is). */
export const runningT =
  (t: T): T =>
  (key, vars) =>
    t(`${key}.now` in dict.en ? (`${key}.now` as I18nKey) : key, vars);

/** a running turn's step as the backend keeps it (`$ cmd`, `Read · {json}`)
 *  or a subagent's (`Grep session`), in the same plain words as a row */
export function stepLabel(step: string, t: T): string {
  const s = step.trim();
  const own = ownStep(s, t);
  if (own) return own;
  t = runningT(t);
  if (s.startsWith("$ ")) return commandLabel(s.slice(2), t);
  const dot = /^(\S+) · ([\s\S]*)$/.exec(s);
  if (dot) return toolPhrase(dot[1], dot[2], t);
  const sp = /^(\S+)(?: ([\s\S]*))?$/.exec(s);
  if (sp && (family(sp[1]) || /^mcp__/.test(sp[1]))) return toolPhrase(sp[1], sp[2] ?? "", t);
  return s;
}
