// Types for model-watch.mjs (imported by src/model-watch.test.ts).
export interface Rate {
  in: number;
  cached: number;
  out: number;
}
export interface Prices {
  checked: string | null;
  openai: Record<string, Rate>;
  claude: Record<string, Rate>;
  xai: Record<string, Rate>;
  gemini: Record<string, { from?: string; rate: Rate }[]>;
}
export interface Finding {
  level: "drift" | "note";
  text: string;
  vendor?: string;
}
export interface CatalogModel {
  id: string;
  chat: boolean;
  deprecated: boolean;
  released: string | null;
  cost: { in: number; out: number; cached: number | null } | null;
}
export interface ClaudeRow {
  value: string;
  resolved: string | null;
  name: string;
  efforts: string[];
  price: { in: number; out: number } | null;
}
export interface Reference {
  name: string;
  ids: string[] | null;
  confidence?: "high" | "medium" | "low";
}
export const TIMEOUT_MS: number;
export const PRICE_MAX_AGE_DAYS: number;
export const MODELS_DEV: string;
export const LOOKED_AT: Record<string, { version: string; on: string; hold?: string }>;
export const LATEST_URLS: Record<string, string>;
export function latestFrom(id: string, body: string): string | null;
export function releaseFinding(id: string, latest: string | null, looked?: { version: string; on: string; hold?: string }): (Finding & { release: true }) | null;
export const LEFT_OUT: Record<string, Record<string, string>>;
export const PRICE_LEFT_OUT: Record<string, string>;
export function parseStaticModels(modelRs: string): Record<string, string[]>;
export function parseRustEfforts(modelRs: string): Record<string, string[]>;
export function parseProviderSpecs(providersTs: string): Record<string, { bin: string; effortFallback: string[] | null }>;
export function parseNpmPackages(installerRs: string, toolsPackageJson?: string): Record<string, string>;
export function parsePricing(pricingTs: string): Prices;
export function claudeKey(id: string): string | null;
export function parseClaudeList(stdout: string, requestId: string): ClaudeRow[] | null;
export function parseGrokList(out: string): string[];
export function parseCopilotConfigModels(help: string): string[];
export function parseFlagValues(help: string, flag: string): string[];
export function hasLiteral(haystack: string, id: string): boolean;
export function catalogModels(api: unknown, provider: string): CatalogModel[];
export function versionOf(text: string | null | undefined): [number, number, number] | null;
export function compareVersions(a: number[], b: number[]): -1 | 0 | 1;
export function diffList(o: {
  ours: string[];
  first?: Reference | null;
  catalog?: Reference | null;
  literal?: (id: string) => boolean;
  skip?: string[];
  leftOut?: Record<string, string>;
}): Finding[];
export function rateOn(entries: { from?: string; rate: Rate }[], day: string): Rate | null;
export function comparePrices(prices: Prices, catalogs: Record<string, CatalogModel[] | null | undefined>, today: string): Finding[];
export function daysSince(checked: string, today: string): number;
export function priceAgeFinding(checked: string | null, today: string): Finding;
export function compareClaudeCliPrices(rows: ClaudeRow[] | null, prices: Prices): Finding[];
export const COST_FROM_CLI: { provider: string; what: string; mark: string }[];
export function costSourceFindings(engineRs: string): Finding[];
export function diffEfforts(provider: string, ours: string[], theirs: string[] | null | undefined, source: string): Finding[];
export function parseGrokModelEfforts(catalogRs: string): Record<string, string[]>;
export function extractGrokBundleEfforts(text: string): Record<string, string[]>;
export function diffGrokEfforts(ours: Record<string, string[]>, cli: Record<string, string[]>): Finding[];
