// A shell command an agent ran, said in a few plain words for its row in the
// chat ("Read package.json", "Ran the tests"): the raw line — Codex wraps every
// command in `/bin/zsh -lc "…"`, often after a `cd /long/path &&` — confused
// people. The exact command stays one click away (the row opens to it).
import type { I18nKey } from "../i18n";

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** `/bin/zsh -lc "npm test"` → `npm test` (a shell's -c wrapper and its quotes) */
export function unwrapShell(cmd: string): string {
  const t = cmd.trim();
  const m = /^(\S+)\s+(-[a-z]*c[a-z]*)\s+([\s\S]+)$/.exec(t);
  if (!m) return t;
  const name = m[1].replace(/^["']|["']$/g, "").split(/[\\/]/).pop()?.replace(/\.exe$/i, "").toLowerCase() ?? "";
  if (!["sh", "bash", "zsh", "dash", "ksh", "fish"].includes(name)) return t;
  let rest = m[3].trim();
  const q = rest[0];
  if ((q === '"' || q === "'") && rest.length >= 2 && rest.endsWith(q)) rest = rest.slice(1, -1);
  return rest.trim();
}

/** One simple command, good enough for a label: its words with the quotes
 *  taken off, and apart from them what the shell keeps for itself, so a
 *  heredoc's `<<'EOF'` or a `2>/dev/null` is never taken for a file: the file
 *  the output goes into (`>`, or added to it with `>>`) and the one the input
 *  comes from (`<`). */
function parse(s: string): { words: string[]; into: string; adds: boolean; from: string } {
  const r = { words: [] as string[], into: "", adds: false, from: "" };
  const re =
    /<<[<-]?\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|\S+)|(\d*|&)(>>|>\||>|<)\s*(?:&\S*|"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s<>]+))|"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s<>]+)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const word = m[6] ?? m[7] ?? m[8];
    if (word !== undefined) r.words.push(word);
    const file = m[3] ?? m[4] ?? m[5];
    if (!file || /^(\/dev\/.*|nul|\$null)$/i.test(file)) continue;
    if (m[2] === "<") r.from = file;
    else if (m[1] !== "2") [r.into, r.adds] = [file, m[2] === ">>"];
  }
  return r;
}

/** the command that does the work: after `cd … &&` / `;`, before a pipe */
function mainPart(cmd: string): string {
  const parts = cmd.split(/\s*(?:&&|\|\||;|\n)\s*/).map((p) => p.trim()).filter(Boolean);
  const work = parts.find((p) => !/^(cd|pushd|export|set|source|\.)\b/.test(p)) ?? parts[0] ?? cmd;
  return work.split(/\s+\|\s+/)[0];
}

const base = (p: string) => {
  const b = p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;
  return b || p;
};
const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** a few plain words for `cmd`; falls back to the program's name */
export function commandLabel(cmd: string, t: T): string {
  const line = mainPart(unwrapShell(cmd));
  const { words, into, adds, from } = parse(line);
  let w = words;
  // leading `FOO=bar`, `sudo`, `timeout 30`, `env`
  while (w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]) || ["sudo", "env", "command", "time", "nice"].includes(w[0])))
    w = w.slice(1);
  if (w[0] === "timeout") w = w.slice(2);
  if (!w.length) return t("chat.cmd.ran", { target: clip(line) });
  const prog = base(w[0]).replace(/\.exe$/i, "");
  const args = w.slice(1);
  const plain = args.filter((a) => !a.startsWith("-"));
  const last = plain.length ? base(plain[plain.length - 1]) : "";
  const sub = plain[0] ?? "";
  // anything else: the program's name (its arguments are mostly paths and flags)
  const run = () => t("chat.cmd.ran", { target: clip(prog) });
  // a command that reads; one whose output goes into a file writes that file
  // (`cat >> a.test.js <<'EOF'` is how agents add to one)
  const read = (file: string) =>
    into
      ? t(adds ? "chat.stage.edited" : "chat.stage.wrote", { target: clip(base(into)) })
      : file
        ? t("chat.cmd.read", { target: clip(file) })
        : run();

  switch (prog) {
    case "ls":
    case "tree":
    case "find":
    case "fd":
      return plain.length && plain[0] !== "." ? t("chat.cmd.listIn", { target: clip(base(plain[0])) }) : t("chat.cmd.list");
    case "cat":
    case "head":
    case "tail":
    case "less":
    case "nl":
    case "bat":
    case "wc":
      return read(last || (from && base(from)));
    case "sed":
      return args.includes("-n") ? read(last) : run();
    case "rg":
    case "grep":
    case "ag":
    case "ack":
      return plain[0] ? t("chat.cmd.search", { target: clip(plain[0], 32) }) : run();
    case "mkdir":
    case "touch":
      return last ? t("chat.cmd.created", { target: clip(last) }) : run();
    case "rm":
      return last ? t("chat.cmd.removed", { target: clip(last) }) : run();
    case "mv":
      return last ? t("chat.cmd.moved", { target: clip(last) }) : run();
    case "cp":
      return last ? t("chat.cmd.copied", { target: clip(last) }) : run();
    case "pytest":
    case "jest":
    case "vitest":
      return t("chat.cmd.tests");
    case "tsc":
      return t("chat.cmd.check");
    case "git":
      if (sub === "status") return t("chat.cmd.gitStatus");
      if (sub === "diff" || sub === "show") return t("chat.cmd.gitDiff");
      if (sub === "log") return t("chat.cmd.gitLog");
      if (sub === "grep") return plain[1] ? t("chat.cmd.search", { target: clip(plain[1], 32) }) : run();
      return t("chat.cmd.ran", { target: clip(`git ${sub}`) });
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
    case "npx": {
      const task = sub === "run" ? plain[1] ?? "" : sub;
      if (/^(test|vitest|jest)\b/.test(task)) return t("chat.cmd.tests");
      if (/^(build|tsc)\b/.test(task)) return t("chat.cmd.build");
      if (["install", "i", "ci", "add"].includes(sub)) return t("chat.cmd.install");
      return t("chat.cmd.ran", { target: clip(`${prog} ${sub === "run" ? `run ${task}` : sub}`.trim()) });
    }
    case "cargo":
    case "go":
      if (sub === "test" || sub === "nextest") return t("chat.cmd.tests");
      if (sub === "build") return t("chat.cmd.build");
      if (sub === "check" || sub === "clippy" || sub === "vet") return t("chat.cmd.check");
      return t("chat.cmd.ran", { target: clip(`${prog} ${sub}`.trim()) });
    case "pip":
    case "pip3":
      return sub === "install" ? t("chat.cmd.install") : run();
    case "python":
    case "python3":
    case "node":
    case "bash":
    case "sh":
    case "zsh":
    case "ruby":
      return plain[0] ? t("chat.cmd.ranScript", { target: clip(base(plain[0])) }) : run();
    default:
      return run();
  }
}
