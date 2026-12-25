// Types for release-feed.mjs (imported by src/release-feed.test.ts).
export const NOTES_SHOWN: number;
export function compareVersions(a: string, b: string): -1 | 0 | 1;
export function feedNotes(text: string | null | undefined, releasePage: string): string;
export function releasePage(repo: string, tag: string): string;
export interface Feed {
  version: string;
  notes: string;
  pub_date: string;
  /** release.sh --required */
  required?: true;
  platforms: Record<string, { signature: string; url: string }>;
}
export function buildFeed(opts: {
  tag: string;
  version: string;
  repo: string;
  notes: string | null | undefined;
  sig: (name: string) => string;
  pubDate?: Date;
  required?: boolean;
}): Feed;
export function englishNotes(text: string): string;
export function pageNotes(text: string): string;
export function betaVerdict(next: { version: string }, currentText: string | null): string;
