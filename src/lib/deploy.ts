import type { ChatMsg } from "../api";
import { turnStart } from "./requests";

/** Where a deploy command sends the work. */
export type DeployHost = "cloudflare" | "vercel" | "netlify" | "fly" | "firebase" | "railway";

/** A deploy the agent ran, read from its command row: what, where, how it
 *  went and the address it printed. */
export interface Deploy {
  host: DeployHost;
  /** the address the deploy printed (null: none found in the output kept) */
  url: string | null;
  /** unknown: the CLI reported no outcome for the call */
  status: "running" | "ok" | "failed" | "unknown";
  /** production / preview when the command or output says so */
  target: "production" | "preview" | null;
  command: string;
  exitCode: number | null;
  /** a failed deploy's last lines (what went wrong, as it printed it) */
  error: string | null;
}

export const DEPLOY_HOST_NAME: Record<DeployHost, string> = {
  cloudflare: "Cloudflare",
  vercel: "Vercel",
  netlify: "Netlify",
  fly: "Fly.io",
  firebase: "Firebase Hosting",
  railway: "Railway",
};

// the hosts' own deploy commands (a `vercel` alone deploys too)
const COMMANDS: [DeployHost, RegExp][] = [
  ["cloudflare", /\bwrangler\s+(?:deploy|publish|pages\s+deploy|versions\s+deploy)\b/],
  ["vercel", /(?:^|[\s;&|(])(?:npx\s+)?vercel(?:\s+(?:deploy|--prod|--yes|-y|--prebuilt)\b|\s*$|\s*[;&|)])/],
  ["netlify", /\bnetlify\s+deploy\b/],
  ["fly", /\bfly(?:ctl)?\s+deploy\b/],
  ["firebase", /\bfirebase\s+deploy\b/],
  ["railway", /\brailway\s+up\b/],
];
// a project's own script: the host comes from what it printed
const SCRIPT = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?deploy(?::[\w-]+)?\b/;

// the addresses each host hands out
const DOMAINS: [DeployHost, RegExp][] = [
  ["cloudflare", /\.(?:workers|pages)\.dev$/],
  ["vercel", /\.vercel\.app$/],
  ["netlify", /\.netlify\.app$/],
  ["fly", /\.fly\.dev$/],
  ["firebase", /\.(?:web\.app|firebaseapp\.com)$/],
  ["railway", /\.up\.railway\.app$/],
];
// the hosts' dashboards and docs are not where the work went
const NOT_THE_SITE = /(?:^|\.)(?:vercel\.com|netlify\.com|cloudflare\.com|fly\.io|firebase\.google\.com|railway\.(?:app|com)|github\.com|npmjs\.com)$/;
// lines that name the deployed address (newest CLI wording first)
const LABELLED =
  /(production|preview|website url|website draft url|unique deploy url|deploy url|hosting url|visit your newly deployed app at|deployment complete! take a peek over at|deployed to|deployed)\b[^:\n]*?:?\s*(https?:\/\/[^\s"'<>`]+)/gi;

// colours and cursor moves some CLIs print even into a pipe
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function cleanUrl(u: string): string {
  return u.replace(/[)\].,;:!?'"]+$/, "");
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The host a command deploys to, or null when it isn't a deploy. A
 *  project's `npm run deploy` counts once its output names a host's address. */
export function deployHost(command: string, output = ""): DeployHost | null {
  const cmd = command.trim();
  if (!cmd || cmd.length > 4000) return null;
  for (const [host, re] of COMMANDS) if (re.test(cmd)) return host;
  if (SCRIPT.test(cmd)) {
    const text = output.replace(ANSI, "");
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>`]+/g)) {
      const h = hostOf(cleanUrl(m[0]));
      if (!h) continue;
      for (const [host, re] of DOMAINS) if (re.test(h)) return host;
    }
    if (/\bwrangler\b/i.test(text)) return "cloudflare";
  }
  return null;
}

/** The address a deploy printed: a labelled line first ("Production: …",
 *  "Website URL: …"), else the last address on the host's own domain, else
 *  the last address that isn't the host's dashboard. */
export function deployUrl(host: DeployHost, output: string): { url: string | null; target: Deploy["target"] } {
  const text = output.replace(ANSI, "").slice(-20000);
  let best: { url: string; target: Deploy["target"] } | null = null;
  for (const m of text.matchAll(LABELLED)) {
    const url = cleanUrl(m[2]);
    const h = hostOf(url);
    if (!h || NOT_THE_SITE.test(h)) continue;
    const word = m[1].toLowerCase();
    const target: Deploy["target"] =
      word === "production" ? "production" : word === "preview" || word.includes("draft") ? "preview" : null;
    // a production line beats a preview one the same run printed; otherwise
    // the last labelled line wins
    const prev: Deploy["target"] = best ? best.target : null;
    if (prev === "production" && target !== "production") continue;
    best = { url, target: target ?? prev };
  }
  if (best) return best;
  const own = DOMAINS.find(([h]) => h === host)?.[1];
  let any: string | null = null;
  let mine: string | null = null;
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>`]+/g)) {
    const url = cleanUrl(m[0]);
    const h = hostOf(url);
    if (!h || NOT_THE_SITE.test(h) || h === "localhost" || h === "127.0.0.1") continue;
    if (own?.test(h)) mine = url;
    any = url;
  }
  return { url: mine ?? any, target: null };
}

function commandTarget(host: DeployHost, cmd: string): Deploy["target"] {
  if (/\s--prod(?:uction)?\b/.test(cmd)) return "production";
  if (host === "netlify") return "preview"; // a draft unless --prod
  return null;
}

/** The last two lines a command printed, colours out, at most 300 characters. */
function lastLines(output: string): string | null {
  const lines = output
    .replace(ANSI, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const tail = lines.slice(-2).join("\n");
  return tail ? tail.slice(-300) : null;
}

/** A command row as a deploy, or null when it isn't one. */
export function deployOf(m: ChatMsg, running = false): Deploy | null {
  if (m.role !== "tool") return null;
  const output = m.tool?.output ?? "";
  const host = deployHost(m.text, output);
  if (!host) return null;
  const { url, target } = deployUrl(host, output);
  const ok = m.tool?.ok;
  const status: Deploy["status"] =
    ok === true ? "ok" : ok === false ? "failed" : running ? "running" : "unknown";
  return {
    host,
    url: status === "failed" ? null : url,
    status,
    target: target ?? commandTarget(host, m.text),
    command: m.text.trim(),
    exitCode: m.tool?.exit_code ?? null,
    error: status === "failed" ? lastLines(output) : null,
  };
}

/** The turn's deploys, from its rows before `idx` back to the request: the
 *  last one per host (a retried deploy replaces the failed try). */
export function turnDeploys(msgs: ChatMsg[], idx: number): Deploy[] {
  const start = turnStart(msgs, idx);
  const byHost = new Map<DeployHost, Deploy>();
  for (let i = start; i <= idx && i < msgs.length; i++) {
    const d = deployOf(msgs[i]);
    if (d) {
      byHost.delete(d.host);
      byHost.set(d.host, d);
    }
  }
  return [...byHost.values()].slice(-3);
}

/** The deploys of the running turn's steps (the last one per host). */
export function liveDeploys(rows: ChatMsg[]): Deploy[] {
  const byHost = new Map<DeployHost, Deploy>();
  for (const m of rows) {
    const d = deployOf(m, true);
    if (d) {
      byHost.delete(d.host);
      byHost.set(d.host, d);
    }
  }
  return [...byHost.values()].slice(-3);
}
