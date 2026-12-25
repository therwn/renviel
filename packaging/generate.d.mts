// Types for generate.mjs (imported by src/packaging.test.ts).
export const TEMPLATES: [string, string][];
export function assetNames(version: string): { macArm: string; macIntel: string; win: string };
export function render(text: string, vars: Record<string, string | number>): string;
export function variables(o: { version: string; macArm: string; macIntel: string; win: string; date: string }): Record<string, string>;
export function sha256File(path: string): Promise<string>;
