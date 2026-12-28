// Types for catalog-watch.mjs (imported by src/catalog-watch.test.ts).
export interface Finding {
  level: "drift" | "note" | "behind";
  text: string;
}
export interface Answer {
  status: number;
  url?: string;
  text?: string;
  error?: string;
  body?: unknown;
}
export interface Source {
  kind: "remote" | "npm" | "pypi";
  name?: string;
  url?: string;
}
export const QUIET_DAYS: number;
export function sourceOf(entry: { command: string; args: string[] }): Source;
export function bridgeVersion(engine: string): string | null;
export function repoOf(url: string | undefined): string | null;
export function packageFindings(id: string, src: Source, res: Answer, now: number): Finding[];
export function remoteFindings(id: string, res: Answer, noSignIn: boolean, auth: Record<string, unknown> | null): Finding[];
export function docsFindings(id: string, url: string, res: Answer): Finding[];
export function repoFindings(name: string, res: Answer): Finding[];
export function pluginFindings(plugins: { id: string; name: string }[], listed: string[]): Finding[];
export function skillFindings(skill: { id: string; path: string; repo: string }, pinned: Answer, head: Answer): Finding[];
