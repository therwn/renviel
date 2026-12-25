// The in-app browser's developer tools: the Settings switch (Advanced) and
// the panel toolbar's button (browser.rs `browser_devtools`,
// lib/browser-devtools.ts).
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const browserDevtools = {
  en: {
    "settings.browser.title": "In-app browser",
    "settings.browser.devtools": "Developer tools for the in-app browser",
    "settings.browser.devtoolsDesc":
      "Pages in the browser panel can be inspected: a button in the panel opens the developer tools. Renviel's own window never can.",
    "settings.browser.devtoolsMac": "Safari's Develop menu lists them too.",
    "browser.devtools.open": "Developer tools",
    "browser.devtools.reopened": "The page opened again with developer tools. Click the button again.",
    "browser.devtools.err.off": "Developer tools are off. Turn them on in Settings → Advanced.",
    "browser.devtools.err.safari":
      "This macOS can't open the inspector from Renviel. In Safari, turn on the features for web developers (Settings → Advanced), then pick this page in the Develop menu under this Mac.",
    "browser.devtools.err.failed": "Couldn't open the developer tools.",
  },
  tr: {
    "settings.browser.title": "Uygulama içi tarayıcı",
    "settings.browser.devtools": "Uygulama içi tarayıcı için geliştirici araçları",
    "settings.browser.devtoolsDesc":
      "Tarayıcı panelindeki sayfalar incelenebilir: paneldeki bir düğme geliştirici araçlarını açar. Renviel'in kendi penceresi hiçbir zaman incelenemez.",
    "settings.browser.devtoolsMac": "Safari'nin Geliştir menüsü de onları listeler.",
    "browser.devtools.open": "Geliştirici araçları",
    "browser.devtools.reopened": "Sayfa geliştirici araçlarıyla yeniden açıldı. Düğmeye bir kez daha tıklayın.",
    "browser.devtools.err.off": "Geliştirici araçları kapalı. Ayarlar → Gelişmiş bölümünden açın.",
    "browser.devtools.err.safari":
      "Bu macOS, inceleyiciyi Renviel'den açamıyor. Safari'de web geliştiricileri için özellikleri açın (Ayarlar → İleri Düzey), sonra Geliştir menüsünde bu Mac'in altından bu sayfayı seçin.",
    "browser.devtools.err.failed": "Geliştirici araçları açılamadı.",
  },
} as const;
