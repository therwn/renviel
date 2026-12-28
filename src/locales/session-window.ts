// A session in a window of its own (components/SessionWindow.tsx, the sidebar's
// mark and menu item, the composer's + menu, ⌘K). Keys must exist in both en
// and tr (src/smoke.test.ts enforces parity).
export const sessionWindow = {
  en: {
    "sw.menu.open": "Open in a new window",
    "sw.menu.show": "Show its window",
    "sw.menu.showMain": "Show in the main window",
    "sw.row.tip": "Open in its own window",
    "sw.palette.open": "Open this session in a new window",
    "sw.openFailed": "Couldn't open the window: {error}",
    "sw.placeholderRunning": "Agent is working. Esc stops it. Queue more messages in the main window.",
    "sw.queueInMain": "A turn is running here. Queue the message in the main window.",
    "sw.permInMain": "Permission modes are changed in the main window (Settings).",
    "sw.mcpInMain": "MCP servers are changed in the main window.",
    "sw.resendRestored": "Your message is back in the message box. Send it to continue on {label}.",
    "sw.loading": "Loading",
    "sw.gone.title": "This session was deleted",
    "sw.gone.hint": "You can close this window.",
  },
  tr: {
    "sw.menu.open": "Yeni pencerede aç",
    "sw.menu.show": "Penceresini göster",
    "sw.menu.showMain": "Ana pencerede göster",
    "sw.row.tip": "Kendi penceresinde açık",
    "sw.palette.open": "Bu oturumu yeni pencerede aç",
    "sw.openFailed": "Pencere açılamadı: {error}",
    "sw.placeholderRunning": "Ajan çalışıyor. Esc durdurur. Daha fazla mesajı ana pencerede sıraya ekleyin.",
    "sw.queueInMain": "Burada bir tur çalışıyor. Mesajı ana pencerede sıraya ekleyin.",
    "sw.permInMain": "İzin kipleri ana pencerede (Ayarlar) değiştirilir.",
    "sw.mcpInMain": "MCP sunucuları ana pencerede değiştirilir.",
    "sw.resendRestored": "Mesajınız mesaj kutusuna geri kondu. {label} ile devam etmek için gönderin.",
    "sw.loading": "Yükleniyor",
    "sw.gone.title": "Bu oturum silindi",
    "sw.gone.hint": "Bu pencereyi kapatabilirsiniz.",
  },
} as const;
