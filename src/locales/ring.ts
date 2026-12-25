// The composer's circle under the send button (components/ContextRing.tsx):
// the session's context and the account's limits. Also the model rows' "up
// to" window. Keys must exist in both en and tr (src/smoke.test.ts enforces
// parity).
export const ring = {
  en: {
    "chat.ring.ctx": "Context {pct}% used ({used} / {window} tokens)",
    "chat.ring.ctxStale": "Context {pct}% used by the previous model ({used} / {window} tokens)",
    "chat.ring.ctxUnmeasured": "Context not measured yet ({window} token window)",
    "chat.ring.ctxNone": "Context not measured yet",
    "chat.ring.limit": "{window} limit: {left}% left",
    "chat.ring.limitReset": "{window} limit: {left}% left, resets {time}",
    "chat.ring.limitNone": "No limit data for this account yet",
    "chat.ring.limits": "Account limits",
    "chat.ring.notMeasured": "Not measured yet. It shows once the CLI reports it.",
    "chat.ring.notReported": "This CLI doesn't report how full its context is.",
    "chat.ring.notMeasuredWindow": "Not measured yet. This model's window is {window} tokens.",
    "chat.ring.noLimits": "No limit data yet. Limits show up after a turn, where the CLI reports them.",
    "chat.ring.plan": "Plan: {plan}",
    "chat.ring.credits": "Credits: {n}",
    "chat.ring.usage": "Usage details",
  },
  tr: {
    "chat.ring.ctx": "Bağlam %{pct} dolu ({used} / {window} token)",
    "chat.ring.ctxStale": "Bağlam önceki modelde %{pct} doluydu ({used} / {window} token)",
    "chat.ring.ctxUnmeasured": "Bağlam henüz ölçülmedi ({window} token pencere)",
    "chat.ring.ctxNone": "Bağlam henüz ölçülmedi",
    "chat.ring.limit": "{window} limiti: %{left} kaldı",
    "chat.ring.limitReset": "{window} limiti: %{left} kaldı, {time} sıfırlanır",
    "chat.ring.limitNone": "Bu hesap için henüz limit verisi yok",
    "chat.ring.limits": "Hesap limitleri",
    "chat.ring.notMeasured": "Henüz ölçülmedi. CLI bildirdiğinde görünür.",
    "chat.ring.notReported": "Bu CLI bağlamın ne kadar dolu olduğunu bildirmez.",
    "chat.ring.notMeasuredWindow": "Henüz ölçülmedi. Bu modelin penceresi {window} token.",
    "chat.ring.noLimits": "Henüz limit verisi yok. CLI bildiriyorsa limitler bir turdan sonra görünür.",
    "chat.ring.plan": "Plan: {plan}",
    "chat.ring.credits": "Kredi: {n}",
    "chat.ring.usage": "Kullanım ayrıntıları",
  },
} as const;
