// Mid-turn steering for Claude (experimental): Settings → Advanced.
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const claudeSteer = {
  en: {
    "claudeSteer.section": "Claude Code",
    "claudeSteer.setting": "Steer a running turn (experimental)",
    "claudeSteer.settingDesc": "A message you send while Claude works joins the running turn instead of waiting for it to end.",
    "claudeTasks.setting": "Show Claude's task list",
    "claudeTasks.settingDesc": "Claude keeps a to-do list and the plan card follows it. Adds a few thousand tokens to each request.",
  },
  tr: {
    "claudeSteer.section": "Claude Code",
    "claudeSteer.setting": "Çalışan tura mesaj ekle (deneysel)",
    "claudeSteer.settingDesc": "Claude çalışırken gönderdiğiniz mesaj, turun bitmesini beklemeden çalışan tura eklenir.",
    "claudeTasks.setting": "Claude'un görev listesini göster",
    "claudeTasks.settingDesc": "Claude bir yapılacaklar listesi tutar, plan kartı onu gösterir. Her isteğe birkaç bin token ekler.",
  },
} as const;
