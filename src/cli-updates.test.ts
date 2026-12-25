import { describe, expect, it } from "vitest";
import modelRs from "../src-tauri/src/model.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import {
  cliChannel,
  cliNotices, cliStays,
  cliUpdateAction,
  cliUpdateLine,
  cliUpdateRefusal,
  updateToast,
  updatingProvider,
} from "./lib/cli-updates";
import { IMPORT_NEVER } from "./lib/settings-import";
import type { CliUpdate } from "./api";

const row = (r: Partial<CliUpdate>): CliUpdate => ({
  provider: "codex",
  method: "npm",
  available: false,
  automatic: true,
  runnable: true,
  busy: false,
  ...r,
});

describe("CLI updates", () => {
  it("says the version and whether a newer one exists", () => {
    expect(cliUpdateLine(row({ installed: "0.164.0", latest: "0.167.0", available: true }))).toEqual({
      key: "cliup.npm.available",
      vars: { installed: "0.164.0", latest: "0.167.0" },
    });
    expect(cliUpdateLine(row({ installed: "0.167.0", latest: "0.167.0" })).key).toBe("cliup.npm.current");
    expect(cliUpdateLine(row({ installed: "0.167.0", latest: null })).key).toBe("cliup.npm.unknown");
    expect(cliUpdateLine(row({ method: "own", installed: "2026.09.26", available: true })).key).toBe("cliup.own.version");
    expect(cliUpdateLine(row({ method: "own", available: true })).key).toBe("cliup.own");
    expect(cliUpdateLine(row({ method: "script", available: true })).key).toBe("cliup.script");
    expect(cliUpdateLine(row({ method: "none" })).key).toBe("cliup.none");
    expect(cliChannel(row({ method: "brew" }))).toBe("cliup.channel.brew");
    expect(cliChannel(row({ method: "npm" }))).toBeNull();
  });

  it("offers a button only where it can run", () => {
    expect(cliUpdateAction(row({ available: true, latest: "1" }))).toBe("cliup.update");
    expect(cliUpdateAction(row({ method: "own", available: true }))).toBe("cliup.tryUpdate");
    // the newest is known but not what is installed: a try, not "there is a newer one"
    expect(cliUpdateAction(row({ method: "own", available: true, latest: "2.1.355" }))).toBe("cliup.tryUpdate");
    expect(cliUpdateAction(row({ method: "own", available: true, latest: "2.1.355", installed: "2.1.326" }))).toBe("cliup.update");
    expect(cliUpdateAction(row({ method: "script", available: true }))).toBe("cliup.reinstall");
    // a global npm prefix this user can't write to: the command, no button
    expect(cliUpdateAction(row({ method: "npm-global", available: true, runnable: false, command: "npm i -g x" }))).toBeNull();
    expect(cliUpdateAction(row({ available: false }))).toBeNull();
  });

  it("tells about each version once, and leaves what updates by itself alone", () => {
    const rows = [
      row({ provider: "codex", installed: "0.164.0", latest: "0.167.0", available: true }),
      row({ provider: "copilot", method: "npm-global", automatic: false, installed: "1.0.86", latest: "1.0.90", available: true }),
      row({ provider: "opencode", method: "brew", automatic: false, installed: "1.18.0", latest: "1.18.0", below_tested: "1.18.31" }),
      row({ provider: "pi", method: "none" }),
    ];
    const first = cliNotices(rows, true, {});
    expect(first.notify.map((r) => r.provider)).toEqual(["copilot", "opencode"]);
    // the same versions again: nothing
    expect(cliNotices(rows, true, first.seen).notify).toEqual([]);
    // a newer version: told again
    const later = rows.map((r) => (r.provider === "copilot" ? { ...r, latest: "1.0.91" } : r));
    expect(cliNotices(later, true, first.seen).notify.map((r) => r.provider)).toEqual(["copilot"]);
    // the switch off: Renviel's own copies are told about too
    expect(cliNotices(rows, false, {}).notify.map((r) => r.provider)).toContain("codex");
  });

  it("offers a new line with a button of its own, says it once, and says to sign in again", () => {
    const grok = row({ provider: "grok", method: "own", installed: "1.0.116", available: true, automatic: true, new_line: true });
    expect(cliUpdateAction(grok)).toBe("cliup.newLine");
    // the CLI's own update command works on: only the new line takes a click
    const first = cliNotices([grok], true, {});
    expect(first.notify.map((r) => r.provider)).toEqual(["grok"]);
    expect(cliNotices([{ ...grok, installed: "1.0.117" }], true, first.seen).notify).toEqual([]);
    expect(cliNotices([{ ...grok, installed: "2.0.25", new_line: false }], true, {}).notify).toEqual([]);
    // a Windows copy names no version
    expect(cliNotices([{ ...grok, installed: null }], true, {}).notify).toHaveLength(1);
    // staying on it: its own update, unless that runs by itself
    expect(cliStays(grok, false)).toBe(true);
    expect(cliStays(grok, true)).toBe(false);
    expect(cliStays({ ...grok, new_line: false }, false)).toBe(false);
    // the maker's own updater may move there by itself: said then too
    for (const auto of [false, true]) {
      expect(updateToast({ provider: "grok", update: true, auto, done: true, ok: true, version: "2.0.25", sign_in: true }).key).toBe("cliup.toast.newLine");
    }
  });

  it("words the backend's refusals", () => {
    expect(cliUpdateRefusal("cli-update:running")).toBe("cliup.err.running");
    expect(cliUpdateRefusal("manual")).toBe("cliup.toast.manual");
    expect(cliUpdateRefusal("cli-updating:codex")).toBe("cliup.err.busy");
    expect(cliUpdateRefusal("npm ERR! network")).toBeNull();
    expect(updatingProvider("Error: cli-updating:claude")).toBe("claude");
    expect(updatingProvider("binary not found")).toBeNull();
  });

  it("shows no progress for an automatic update, and the outcome at the end", () => {
    expect(updateToast({ provider: "codex", stage: "package" }).kind).toBe("none");
    expect(updateToast({ provider: "codex", update: true, auto: true, stage: "package" }).kind).toBe("none");
    expect(updateToast({ provider: "codex", update: true, stage: "package" })).toEqual({ kind: "loading", key: "cliup.toast.running" });
    expect(updateToast({ provider: "codex", update: true, done: true, ok: true, version: "0.167.0" })).toEqual({
      kind: "success",
      key: "cliup.toast.doneVersion",
      version: "0.167.0",
    });
    expect(updateToast({ provider: "claude", update: true, done: true, ok: true }).key).toBe("cliup.toast.done");
    expect(updateToast({ provider: "claude", update: true, auto: true, done: true, ok: true }).kind).toBe("none");
    expect(updateToast({ provider: "codex", update: true, done: true, ok: false, error: "cli-update:running" }).key).toBe("cliup.err.running");
    expect(updateToast({ provider: "codex", update: true, auto: true, done: true, ok: false, error: "x" }).kind).toBe("error");
    // no network (a Mac just awake, 2026-12-07): an automatic update stays quiet
    // and tries again; one the person asked for says so in its own words
    const offline = "cli-update:offline\nError: Update failed: [unavailable] getaddrinfo ENOTFOUND api2.cursor.sh";
    expect(updateToast({ provider: "cursor", update: true, auto: true, done: true, ok: false, error: offline }).kind).toBe("none");
    expect(updateToast({ provider: "cursor", update: true, done: true, ok: false, error: offline })).toEqual({ kind: "info", key: "cliup.err.offline" });
    expect(cliUpdateRefusal(offline)).toBe("cliup.err.offline");
  });

  it("keeps the automatic switch on by default and out of imports", () => {
    expect(IMPORT_NEVER).toContain("cli_auto_update");
    expect(modelRs).toMatch(/cli_auto_update: true/);
    expect(modelRs).toMatch(/#\[serde\(default = "default_true"\)\]\s*pub cli_auto_update: bool/);
  });

  it("refuses a send while that CLI is being replaced", () => {
    const send = mainRs.slice(mainRs.indexOf("fn send_message"), mainRs.indexOf("fn send_message") + 6000);
    expect(send).toMatch(/installer::refuse_if_busy\(profile\.provider\)/);
  });
});
