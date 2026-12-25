// Code blocks inside rendered markdown (copy / expand / wrap / open controls).
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const code = {
  en: {
    "code.showAll": "Show all {n} lines",
    "code.showLess": "Show less",
    "code.wrap": "Wrap",
    "code.openBrowser": "Open in browser",
    "code.showHere": "Show here",
    "code.blockVisual": "Code block",
  },
  tr: {
    "code.showAll": "{n} satırın tümünü göster",
    "code.showLess": "Daha az göster",
    "code.wrap": "Kaydır",
    "code.openBrowser": "Tarayıcıda aç",
    "code.showHere": "Burada göster",
    "code.blockVisual": "Kod bloğu",
  },
} as const;
