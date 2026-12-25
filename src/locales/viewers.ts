// The editor's file viewers (components/FileViewer.tsx). Keys must exist in
// both en and tr (src/smoke.test.ts enforces parity).
export const viewers = {
  en: {
    "view.source": "Source",
    "view.preview": "Preview",
    "view.rows": "{n} rows",
    "view.rowsMore": "{n} more not shown",
    "view.tooLarge": "This file is over 64 MB: open it in its own app.",
    "view.mermaidError": "The diagram couldn't be drawn: {error}",
    "view.notebookBad": "This isn't a notebook Renviel can read.",
  },
  tr: {
    "view.source": "Kaynak",
    "view.preview": "Görünüm",
    "view.rows": "{n} satır",
    "view.rowsMore": "{n} satır daha gösterilmiyor",
    "view.tooLarge": "Bu dosya 64 MB'tan büyük: kendi uygulamasında açın.",
    "view.mermaidError": "Diyagram çizilemedi: {error}",
    "view.notebookBad": "Bu, Renviel'in okuyabildiği bir notebook değil.",
  },
};
