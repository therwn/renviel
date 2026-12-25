import type { CustomCli } from "../api";
import type { I18nKey } from "../i18n";

// Custom CLIs (Settings → Shortcuts; custom_cli.rs runs them): a program and
// its arguments as a LIST — never a shell line. The editor takes the
// arguments as one line of text with quotes for the ones that hold spaces;
// these helpers turn that line into the list and back.

export const CUSTOM_CLI_MAX = 20;
const MAX_ARGS = 30;
const MAX_TEXT = 500;

/** `--model "gpt 4" -v` → ["--model", "gpt 4", "-v"]. Whitespace separates,
 *  single or double quotes group (and vanish), a backslash is an ordinary
 *  character (Windows paths). null = a quote left open. */
export function splitArgs(text: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: string | null = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) return null;
  if (has) out.push(cur);
  return out;
}

/** the line `splitArgs` reads back as `args`; null when an argument holds both kinds of quote */
export function joinArgs(args: string[]): string | null {
  const parts: string[] = [];
  for (const a of args) {
    if (a === "" || /[\s"']/.test(a)) {
      if (!a.includes('"')) parts.push(`"${a}"`);
      else if (!a.includes("'")) parts.push(`'${a}'`);
      else return null;
    } else parts.push(a);
  }
  return parts.join(" ");
}

export type CustomCliProblem = "ws.cli.err.command" | "ws.cli.err.name" | "ws.cli.err.args" | "ws.cli.err.many";

/** A definition worth saving: a program (not an option, one line), a name no
 *  other entry has, arguments that parse and fit. */
export function customCliProblem(c: { name: string; command: string; argsText: string }, others: CustomCli[]): CustomCliProblem | null {
  const command = c.command.trim();
  if (!command || command.startsWith("-") || /[\r\n\0]/.test(command) || command.length > MAX_TEXT) return "ws.cli.err.command";
  const name = cliLabel({ name: c.name, command }).toLowerCase();
  if (others.some((o) => cliLabel(o).toLowerCase() === name)) return "ws.cli.err.name";
  const args = splitArgs(c.argsText);
  if (!args || args.length > MAX_ARGS || args.some((a) => a.length > MAX_TEXT || /[\r\n\0]/.test(a))) return "ws.cli.err.args";
  return null;
}

/** the name shown for an entry: its name, else the program's file name */
export function cliLabel(c: { name: string; command: string }): string {
  const base = c.command.trim().split(/[\\/]/).filter(Boolean).pop() ?? c.command.trim();
  return c.name.trim() || base;
}

/** the command as one readable line (arguments quoted where they hold spaces) */
export const cliLine = (c: { command: string; args: string[] }): string => [c.command, joinArgs(c.args) ?? c.args.join(" ")].filter(Boolean).join(" ");

/** a new entry's id (the backend wants it unique and non-empty) */
export const newCliId = () => `cli-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** the entries the terminal's "+" menu offers */
export const enabledClis = (list: CustomCli[] | undefined): CustomCli[] => (list ?? []).filter((c) => c.enabled);

/** the words for a refused start (`custom-cli-*` codes of `term_start`) */
export function customCliErrorKey(e: unknown): { key: I18nKey; vars?: Record<string, string> } | null {
  const s = String(e);
  if (s.includes("custom-cli-off")) return { key: "ws.cli.fail.off" };
  if (s.includes("custom-cli-unknown")) return { key: "ws.cli.fail.unknown" };
  const m = /custom-cli-missing:([^\n]*)/.exec(s);
  return m ? { key: "ws.cli.fail.missing", vars: { command: m[1].trim() } } : null;
}
