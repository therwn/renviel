// How thick the interface's icons are drawn (owner, 2026-11-27: Lucide's 2 on
// its 24 grid read heavy next to 13px text at 16px; 1.5 chosen from an
// approved draft). Every window's root gives it to
// LucideProvider (main.tsx); an icon that sets its own strokeWidth (the small
// ticks drawn at 3) keeps it. The site's icons
// use the same number.
export const ICON_STROKE = 1.5;
