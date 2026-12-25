// A session's menu (components/SessionMenu.tsx): "Open in" and the single
// keys its common actions answer to. A key is one letter (shown upper case)
// and must differ from the others in the same language (session-menu.test.ts);
// Delete is ⌫ in both. Keys must exist in both en and tr (src/smoke.test.ts
// enforces parity).
export const sessionMenu = {
  en: {
    "sm.openIn": "Open in",
    "sm.newWindow": "New window",
    "sm.itsWindow": "Its window",
    "sm.beside": "Beside this one",
    "sm.explorer": "File Explorer",
    "sm.more": "Session actions",
    "sm.key.pin": "P",
    "sm.key.unread": "U",
    "sm.key.rename": "R",
    "sm.key.fork": "F",
    "sm.key.archive": "A",
  },
  tr: {
    "sm.openIn": "Şurada aç",
    "sm.newWindow": "Yeni pencere",
    "sm.itsWindow": "Kendi penceresi",
    "sm.beside": "Bunun yanında",
    "sm.explorer": "Dosya Gezgini",
    "sm.more": "Oturum işlemleri",
    "sm.key.pin": "S",
    "sm.key.unread": "O",
    "sm.key.rename": "Y",
    "sm.key.fork": "Ç",
    "sm.key.archive": "A",
  },
};
