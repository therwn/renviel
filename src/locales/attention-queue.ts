// The attention layer (sidebar badges, the footer chip) and the queue cards
// above the composer.
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const attentionQueue = {
  en: {
    "attn.needs.approval": "Needs you: waiting for your approval",
    "attn.needs.question": "Needs you: waiting for your answer",
    "attn.needs.workflow": "Needs you: the workflow is paused",
    "attn.needs.queueLimit": "Needs you: the queue is held after the usage limit",
    "attn.needs.queueFailed": "Needs you: the queue is held because the last send failed",
    "attn.needs.limit": "Needs you: the usage limit was reached",
    "attn.error": "The last turn failed",
    "attn.running": "Working",
    "attn.unread": "Finished, not opened yet",
    "attn.group.one": "1 session wants a look",
    "attn.group.many": "{n} sessions want a look",
    "attn.chip.one": "1 needs a look",
    "attn.chip.many": "{n} need a look",


    "queue.editing": "Editing: nothing is sent until you save or cancel",
    "queue.edit": "Edit",
    "queue.edit.label": "Edit the queued message",
    "queue.edit.save": "Save",
    "queue.edit.cancel": "Cancel",
    "queue.edit.hint": "Enter saves, Shift+Enter adds a line, Esc cancels",
    "queue.moveUp": "Move up",
    "queue.moveDown": "Move down",
    "queue.gone": "That message was already sent",
    "queue.attachments": "{n} attached",
  },
  tr: {
    "attn.needs.approval": "Sizden bekliyor: onayınız bekleniyor",
    "attn.needs.question": "Sizden bekliyor: cevabınız bekleniyor",
    "attn.needs.workflow": "Sizden bekliyor: iş akışı duraklatıldı",
    "attn.needs.queueLimit": "Sizden bekliyor: kullanım limiti yüzünden sıra bekletiliyor",
    "attn.needs.queueFailed": "Sizden bekliyor: son gönderim başarısız olduğu için sıra bekletiliyor",
    "attn.needs.limit": "Sizden bekliyor: kullanım limitine ulaşıldı",
    "attn.error": "Son tur başarısız oldu",
    "attn.running": "Çalışıyor",
    "attn.unread": "Bitti, henüz açılmadı",
    "attn.group.one": "1 oturum bakılmayı bekliyor",
    "attn.group.many": "{n} oturum bakılmayı bekliyor",
    "attn.chip.one": "1 oturum bekliyor",
    "attn.chip.many": "{n} oturum bekliyor",


    "queue.editing": "Düzenleniyor: kaydedene ya da vazgeçene kadar hiçbir şey gönderilmez",
    "queue.edit": "Düzenle",
    "queue.edit.label": "Sıradaki mesajı düzenle",
    "queue.edit.save": "Kaydet",
    "queue.edit.cancel": "Vazgeç",
    "queue.edit.hint": "Enter kaydeder, Shift+Enter satır ekler, Esc vazgeçer",
    "queue.moveUp": "Yukarı taşı",
    "queue.moveDown": "Aşağı taşı",
    "queue.gone": "Bu mesaj zaten gönderildi",
    "queue.attachments": "{n} ek",
  },
} as const;
