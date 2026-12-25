// Pure helpers for the CLI update list, its notices and toasts
// (components/CliUpdates.tsx, App's listeners). See src-tauri/src/cli_updates.rs.
import type { CliInstallEvent, CliUpdate } from "../api";
import type { I18nKey } from "../i18n";

type Words = { key: I18nKey; vars?: Record<string, string> };

/** the line under a CLI's name: its version and whether a newer one exists */
export function cliUpdateLine(r: CliUpdate): Words {
  if (r.method === "none") return { key: "cliup.none" };
  if (r.installed && r.latest) {
    return r.available
      ? { key: "cliup.npm.available", vars: { installed: r.installed, latest: r.latest } }
      : { key: "cliup.npm.current", vars: { installed: r.installed } };
  }
  if (r.method === "own") return r.installed ? { key: "cliup.own.version", vars: { installed: r.installed } } : { key: "cliup.own" };
  if (r.method === "script") return { key: "cliup.script" };
  return { key: "cliup.npm.unknown", vars: { installed: r.installed ?? "?" } };
}

/** where it came from, for the copies the person installed themselves */
export function cliChannel(r: CliUpdate): I18nKey | null {
  if (r.method === "npm-global") return "cliup.channel.npm";
  if (r.method === "brew") return "cliup.channel.brew";
  return null;
}

/** the button a row offers, if any */
export function cliUpdateAction(r: CliUpdate): I18nKey | null {
  if (r.new_line) return "cliup.newLine";
  if (!r.available || !r.runnable || r.method === "none") return null;
  if (r.method === "script") return "cliup.reinstall";
  // one of the two versions isn't known: nothing says there is a newer one
  if (r.method === "own" && !(r.latest && r.installed)) return "cliup.tryUpdate";
  return "cliup.update";
}

/** the earlier line's own update, beside `cliup.newLine`: for someone who stays
 *  on it and has the automatic updates off */
export const cliStays = (r: CliUpdate, autoOn: boolean) => r.new_line && !autoOn && r.available && r.runnable;

/** the code an install or update that found no network ends with (Rust cli_updates::OFFLINE) */
export const OFFLINE = "cli-update:offline";

/** a refusal `update_cli` / `send_message` answers with, as a message key */
export function cliUpdateRefusal(err: string): I18nKey | null {
  if (err.includes("cli-update:running")) return "cliup.err.running";
  if (err.includes(OFFLINE)) return "cliup.err.offline";
  if (err.includes("cli-updating:")) return "cliup.err.busy";
  if (/(^|\W)manual$/.test(err.trim())) return "cliup.toast.manual";
  return null;
}

/** the provider a `cli-updating:<provider>` send refusal names */
export function updatingProvider(err: string): string | null {
  return /cli-updating:([a-z]+)/.exec(err)?.[1] ?? null;
}

/** what App shows when a `cli-install` event belongs to an update: nothing
 *  while an automatic one runs, a loading toast for one the person started,
 *  and the outcome at the end */
export function updateToast(ev: CliInstallEvent): { kind: "none" | "loading" | "success" | "error" | "info"; key?: I18nKey; version?: string } {
  if (!ev.update) return { kind: "none" };
  if (!ev.done) return ev.auto ? { kind: "none" } : { kind: "loading", key: "cliup.toast.running" };
  if (ev.ok) {
    // said after an automatic one too: the accounts have to sign in again
    if (ev.sign_in) return { kind: "success", key: "cliup.toast.newLine" };
    if (ev.version) return { kind: "success", key: "cliup.toast.doneVersion", version: ev.version };
    // an automatic run of a CLI's own update command says nothing new when
    // there was nothing to update: no daily "up to date" notice
    return ev.auto ? { kind: "none" } : { kind: "success", key: "cliup.toast.done" };
  }
  if (ev.error === "manual") return { kind: "info", key: "cliup.toast.manual" };
  // the CLI came into use while the update waited its turn: an automatic one
  // just tries again later
  if (ev.error === "cli-update:running") return ev.auto ? { kind: "none" } : { kind: "error", key: "cliup.err.running" };
  // no network (a Mac just awake): an automatic one tries again by itself
  // (main.rs start_cli_auto_updates), one the person asked for says so
  if (ev.error?.startsWith(OFFLINE)) return ev.auto ? { kind: "none" } : { kind: "info", key: "cliup.err.offline" };
  return { kind: "error", key: "cliup.toast.failed" };
}

/** what `seen` keeps for a new line's notice: said once, whatever its version */
const NEW_LINE = "new-line";

/** The once-per-version notices: a newer version the automatic updates won't
 *  install (the person's own copies, or the setting off), a new line that
 *  takes a click (`new_line`), and a copy older than Renviel was checked
 *  against. `seen` = provider → the version already
 *  told about; returns the rows to tell about now and the new `seen`. */
export function cliNotices(rows: CliUpdate[], autoOn: boolean, seen: Record<string, string>): { notify: CliUpdate[]; seen: Record<string, string> } {
  const next = { ...seen };
  const notify: CliUpdate[] = [];
  for (const r of rows) {
    if (r.busy || r.method === "none") continue;
    // before the version: a Windows copy's files name none
    if (r.new_line) {
      if (seen[r.provider] === NEW_LINE) continue;
      next[r.provider] = NEW_LINE;
      notify.push(r);
      continue;
    }
    if (!r.installed) continue;
    // the automatic updates will take care of it
    if (autoOn && r.automatic) continue;
    const newer = r.available && !!r.latest;
    const old = !!r.below_tested;
    if (!newer && !old) continue;
    const key = newer ? r.latest! : `below:${r.installed}`;
    if (seen[r.provider] === key) continue;
    next[r.provider] = key;
    notify.push(r);
  }
  return { notify, seen: next };
}

export const CLI_NOTICES_SEEN = "renviel-cli-update-notices";
