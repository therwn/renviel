// Subagent transcripts (components/SubagentThread.tsx, backend subagent_thread.rs).
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const subagents = {
  en: {
    "sub.title": "Subagent",
    "sub.lead": "What this subagent was asked, what it did and what it answered. Read-only.",
    "sub.open": "Open its transcript",
    "sub.list": "Subagents",
    "sub.asked": "Asked",
    "sub.refresh": "Refresh",
    "sub.dropped": "{n} earlier rows aren't shown.",
    "sub.empty": "Nothing in its transcript yet.",
    "sub.err.not-found": "Its transcript isn't there (the CLI may not have written it yet, or it was removed).",
    "sub.err.unsupported": "This provider's subagents can't be opened.",
    "sub.err.no-account": "The account that ran it is gone.",
    "sub.err.no-session": "The session is gone.",
    "sub.err.bad-id": "This subagent can't be opened.",
  },
  tr: {
    "sub.title": "Alt ajan",
    "sub.lead": "Bu alt ajana ne sorulduğu, ne yaptığı ve ne cevap verdiği. Yalnızca okunur.",
    "sub.open": "Transkriptini açın",
    "sub.list": "Alt ajanlar",
    "sub.asked": "Sorulan",
    "sub.refresh": "Yenile",
    "sub.dropped": "Önceki {n} satır gösterilmiyor.",
    "sub.empty": "Transkriptinde henüz bir şey yok.",
    "sub.err.not-found": "Transkripti yerinde değil (CLI henüz yazmamış ya da silinmiş olabilir).",
    "sub.err.unsupported": "Bu sağlayıcının alt ajanları açılamıyor.",
    "sub.err.no-account": "Onu çalıştıran hesap artık yok.",
    "sub.err.no-session": "Oturum artık yok.",
    "sub.err.bad-id": "Bu alt ajan açılamıyor.",
  },
} as const;
