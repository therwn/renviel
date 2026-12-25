// Source Control with one block per repository: the session's own folder and
// each extra folder that is a repository of its own (components/SourceControl.tsx,
// lib/multi-repo.ts). Keys must exist in both en and tr (src/smoke.test.ts
// enforces parity).
export const multiRepo = {
  en: {
    "mr.tip.own": "This session's repository: {path}",
    "mr.tip.ownFolder": "This session's folder: {path}",
    "mr.tip.extra": "Repository of an extra folder: {path}",
    "mr.unreadable": "Couldn't read this repository.",
    "mr.ai.busy": "Wait for the text another repository is getting",
    "mr.prompt.repo": "This is about the repository at {path}, an extra folder of this session:",
  },
  tr: {
    "mr.tip.own": "Bu oturumun deposu: {path}",
    "mr.tip.ownFolder": "Bu oturumun klasörü: {path}",
    "mr.tip.extra": "Ek klasörün deposu: {path}",
    "mr.unreadable": "Bu depo okunamadı.",
    "mr.ai.busy": "Başka bir deponun metni yazılıyor, bitmesini bekleyin",
    "mr.prompt.repo": "Bu, bu oturumun ek klasörü olan {path} deposuyla ilgili:",
  },
} as const;
