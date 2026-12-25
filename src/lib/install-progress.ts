// One-click CLI installs (installer.rs): the `cli-install` events folded into
// what the UI shows — the stage, how much of the download is in, roughly how
// long is left and how long it has run. Pure: the gate and App's toasts share it.
import { dec } from "./locale-number";
import type { CliInstallEvent, Provider } from "../api";

export type InstallStage = "waiting" | "start" | "script" | "node" | "package" | "update";

export interface InstallTrack {
  stage?: InstallStage;
  /** `waiting`: the provider whose install goes first */
  after?: Provider | null;
  /** the installer's latest output line */
  line?: string;
  /** bytes in so far / expected (0 = not known) */
  done?: number;
  total?: number;
  /** when the install began (ms) */
  startedAt: number;
  /** the first byte reading of this stage: the rate is measured from it */
  sample?: { t: number; done: number };
}

/** the state after one event (a new stage starts its bytes and rate afresh) */
export function trackInstall(prev: InstallTrack | undefined, ev: CliInstallEvent, now: number): InstallTrack {
  const base: InstallTrack = prev ?? { startedAt: now };
  if (ev.stage) return { startedAt: base.startedAt, stage: ev.stage, after: ev.after ?? null };
  if (ev.progress) {
    const { done, total } = ev.progress;
    return { ...base, done, total, sample: base.sample ?? { t: now, done } };
  }
  if (ev.line) return { ...base, line: ev.line };
  return base;
}

export interface InstallView {
  /** 0–99 while it runs (npm still unpacks after the last byte); none = size unknown */
  pct?: number;
  done?: number;
  total?: number;
  /** seconds left, from the rate so far (none until it can be told) */
  eta?: number;
  /** ms since the install began */
  elapsed: number;
}

export function installView(tr: InstallTrack, now: number): InstallView {
  const elapsed = Math.max(0, now - tr.startedAt);
  const { done, total, sample } = tr;
  if (done === undefined) return { elapsed };
  if (!total) return { done, elapsed };
  // the cache holds a few registry documents besides the tarballs: past the
  // expected size it's nearly done, not over 100%
  const pct = Math.min(99, Math.floor((done / total) * 100));
  let eta: number | undefined;
  if (sample && done < total && now - sample.t >= 2000 && done > sample.done) {
    const rate = (done - sample.done) / ((now - sample.t) / 1000);
    eta = Math.max(1, Math.ceil((total - done) / rate));
  }
  return { pct, done, total, eta, elapsed };
}

/** 512 KB · 38 MB · 9.4 MB · 1.2 GB */
export function fmtBytes(n: number): string {
  if (n < 1e6) return `${Math.max(0, Math.round(n / 1e3))} KB`;
  if (n < 1e9) return n < 1e7 ? `${dec((n / 1e6).toFixed(1))} MB` : `${Math.round(n / 1e6)} MB`;
  return `${dec((n / 1e9).toFixed(1))} GB`;
}

/** elapsed time as a clock: 0:07 · 1:42 · 12:05 */
export function fmtClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
