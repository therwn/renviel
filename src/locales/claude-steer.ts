// Mid-turn steering for Claude (experimental): Settings → Advanced.
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const claudeSteer = {
  en: {
    "codexPersistent.section": "Codex",
    "codexPersistent.setting": "Offer Persistent",
    "codexPersistent.settingDesc":
      "Adds Persistent to the thinking menu of the Codex models that have it. Codex then keeps working after the answer, for up to a day, and can use up your plan's limit in one message. It stays on in a chat until you turn it off there. Automations never use it.",
    "claudeSteer.section": "Claude Code",
    "claudeSteer.setting": "Steer a running turn (experimental)",
    "claudeSteer.settingDesc": "A message you send while Claude works joins the running turn instead of waiting for it to end.",
    "claudeTasks.setting": "Show Claude's task list",
    "claudeTasks.settingDesc": "Claude keeps a to-do list and the plan card follows it. Adds a few thousand tokens to each request.",
  },
  tr: {
    "codexPersistent.section": "Codex",
    "codexPersistent.setting": "Persistent seçeneğini göster",
    "codexPersistent.settingDesc":
      "Bu düzeyi olan Codex modellerinde düşünme menüsüne Persistent eklenir. Codex yanıttan sonra da çalışmayı sürdürür, bu bir güne kadar sürebilir ve tek mesajda planınızın limitini bitirebilir. Sohbette kapatana kadar açık kalır. Otomasyonlar bunu kullanmaz.",
    "claudeSteer.section": "Claude Code",
    "claudeSteer.setting": "Çalışan tura mesaj ekle (deneysel)",
    "claudeSteer.settingDesc": "Claude çalışırken gönderdiğiniz mesaj, turun bitmesini beklemeden çalışan tura eklenir.",
    "claudeTasks.setting": "Claude'un görev listesini göster",
    "claudeTasks.settingDesc": "Claude bir yapılacaklar listesi tutar, plan kartı onu gösterir. Her isteğe birkaç bin token ekler.",
  },
} as const;
