// Pure helpers for the session's Dev servers block (components/DevServers.tsx,
// backend dev_servers.rs).
import type { DevServer } from "../api";
import { tt } from "../i18n";
import { oneLine } from "./one-line";
import { showInvisible } from "./untrusted";

/** A command or an env value from launch.json as the block shows it: one
 *  line (a newline shown as ⏎) with every unseen character marked, never cut
 *  short (the file can be an agent's, and what is shown is what runs). */
export const devShown = (s: string) => showInvisible(oneLine(s, Infinity));

/** One env pair as `NAME=value` */
export const devEnvLine = ([k, v]: [string, string]) => `${devShown(k)}=${devShown(v)}`;

/** A start / stop refusal in the person's words (`dev:<code>[:<detail>]`),
 *  anything else as the backend said it. */
export function devErrorText(e: unknown): string {
  const s = String(e).replace(/^Error:\s*/, "");
  const m = /^dev:([a-z]+)(?::(.*))?$/s.exec(s);
  if (!m) return s;
  const [, code, detail = ""] = m;
  switch (code) {
    case "missing":
      return tt("ov.dev.err.missing", { program: detail });
    case "outside":
      return tt("ov.dev.err.outside", { program: detail });
    case "running":
      return tt("ov.dev.err.running");
    case "cwd":
      return tt("ov.dev.err.cwd");
    case "unknown":
      return tt("ov.dev.err.unknown");
    case "changed":
      return tt("ov.dev.err.changed");
    case "env":
      return tt("ov.dev.err.env", { name: detail });
    default:
      return detail || s;
  }
}

/** a server that runs (or is on its way up / down) */
export const devLive = (s: DevServer) => s.status === "starting" || s.status === "ready" || s.status === "stopping";

/** what the block says about a server's state */
export function devStatusText(s: DevServer): string | null {
  switch (s.status) {
    case "starting":
    case "stopping":
      return tt("ov.dev.starting");
    case "ready":
      return tt("ov.dev.ready");
    case "failed":
      return tt("ov.dev.failed", { code: s.code ?? "?" });
    case "exited":
      return tt("ov.dev.exited");
    default:
      return null;
  }
}

/** "localhost:5173" for an address, or null */
export function devPort(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || (u.protocol === "https:" ? "443" : "80")}`;
  } catch {
    return null;
  }
}
