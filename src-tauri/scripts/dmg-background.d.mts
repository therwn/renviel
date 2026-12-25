// Types for dmg-background.mjs (imported by src/dmg-background.test.ts).
export const W: number;
export const H: number;
export const APP: { x: number; y: number };
export const FOLDER: { x: number; y: number };
export const TITLE_BAR: number;
export const LABEL_DY: number;
export const ART_TOP: number;
export function render(scale: number): { w: number; h: number; rgb: Uint8Array };
export function png(img: { w: number; h: number; rgb: Uint8Array }, dpi: number): Uint8Array;
