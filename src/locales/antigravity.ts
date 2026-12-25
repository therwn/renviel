// Strings of the Antigravity provider: its permission modes and the sign-in note.
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const antigravity = {
  en: {
    "provider.permDesc.agyDefault": "Asks in the chat before commands and edits",
    "provider.permDesc.agyAutoEdit": "Edits run; other actions ask in the chat",
    "provider.permDesc.agyYolo": "Runs everything without asking",
    "addAccount.note.antigravity":
      "Google's Antigravity terms allow running it through another app, as Renviel does. One account is for one person.",
    "term.unsupported.antigravity": "Antigravity has no terminal of its own in Renviel: chat with it in a session.",
  },
  tr: {
    "provider.permDesc.agyDefault": "Komut ve düzenlemelerden önce sohbette sorar",
    "provider.permDesc.agyAutoEdit": "Düzenlemeler çalışır; diğer işlemler sohbette sorulur",
    "provider.permDesc.agyYolo": "Her şeyi sormadan çalıştırır",
    "addAccount.note.antigravity":
      "Google'ın Antigravity şartları, onu Renviel gibi başka bir uygulama üzerinden çalıştırmaya izin verir. Bir hesap bir kişi içindir.",
    "term.unsupported.antigravity": "Antigravity'nin Renviel'de kendi terminali yok: onunla bir oturumda konuşun.",
  },
} as const;
