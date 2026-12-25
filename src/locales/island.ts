// The notch island (macOS and Windows: components/NotchIsland.tsx, island.rs) and its
// switch in Settings → Notifications. Keys must exist in both en and tr
// (src/smoke.test.ts enforces parity).
export const island = {
  en: {
    "island.setting": "Notch island",
    "island.settingDesc":
      "Show running sessions and the ones waiting for you at the top of the screen, over the notch. Point at it to see the list.",
    "island.settingWin": "Session island",
    "island.settingDescWin":
      "Show running sessions and the ones waiting for you in a small pill at the top of the screen. Point at it to see the list.",
    "island.label": "Sessions to follow",
    "island.count.running": "{n} running",
    "island.count.needs": "{n} waiting for you",
    "island.count.error": "{n} failed",
    "island.open": "Open {title}",
    "island.more": "{n} more in Renviel",
    "island.idle.setup.title": "Welcome to Renviel",
    "island.idle.setup.body": "Connect the account of a coding CLI you use to start your first session.",
    "island.idle.setup.cta": "Connect an account",
    "island.idle.start.title": "Ready to start",
    "island.idle.start.body": "Your accounts are connected. Start a session in a folder you choose.",
    "island.idle.start.cta": "Start your first session",
    "island.idle.title": "Nothing running",
    "island.idle.usage": "Usage",
    "island.idle.recent": "Recent sessions",
    "island.idle.new": "New session",
  },
  tr: {
    "island.setting": "Çentik adası",
    "island.settingDesc":
      "Çalışan oturumları ve sizi bekleyenleri ekranın üstünde, çentiğin üzerinde gösterir. Listeyi görmek için üzerine gelin.",
    "island.settingWin": "Oturum adası",
    "island.settingDescWin":
      "Çalışan oturumları ve sizi bekleyenleri ekranın üstünde küçük bir hapta gösterir. Listeyi görmek için üzerine gelin.",
    "island.label": "İzlenen oturumlar",
    "island.count.running": "{n} çalışıyor",
    "island.count.needs": "{n} sizi bekliyor",
    "island.count.error": "{n} başarısız",
    "island.open": "{title} oturumunu aç",
    "island.more": "Renviel'de {n} tane daha",
    "island.idle.setup.title": "Renviel'e hoş geldiniz",
    "island.idle.setup.body": "İlk oturumunuzu başlatmak için kullandığınız kodlama CLI'ının hesabını bağlayın.",
    "island.idle.setup.cta": "Hesap bağla",
    "island.idle.start.title": "Başlamaya hazırsınız",
    "island.idle.start.body": "Hesaplarınız bağlı. Seçtiğiniz bir klasörde ilk oturumu başlatın.",
    "island.idle.start.cta": "İlk oturumu başlat",
    "island.idle.title": "Çalışan oturum yok",
    "island.idle.usage": "Kullanım",
    "island.idle.recent": "Son oturumlar",
    "island.idle.new": "Yeni oturum",
  },
};
