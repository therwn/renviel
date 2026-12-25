// Accounts, up close: a default account per folder, the quota meters in the
// account menu and the warning at 80% used.
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const accountsDepth = {
  en: {
    // a default account per folder (space menu → Default account…)
    "acct.default.menu": "Default account…",
    "acct.default.title": "Default account for {name}",
    "acct.default.desc": "New sessions in this folder start on this account. You can still pick another one each time.",
    "acct.default.none": "No default",
    "acct.default.noneDesc": "Use the account last used in this folder.",
    "acct.default.empty": "No account is signed in yet.",
    "acct.default.use": "Use this account for new sessions in this folder",

    // the quota meters (account menu, sidebar) and the warning at 80% used
    "quota.warn.tip": "{name}: {left}% left, resets {time}",
    "quota.warn.noReset": "{name}: {left}% left",
    "quota.row": "{window}: {left}% left",
    "quota.rowReset": "{window}: {left}% left, resets {time}",
    "quota.resetsAt": "resets {time}",
    "quota.lastKnown": "Last known values",
    "quota.notify.title": "Close to a usage limit",
  },
  tr: {
    "acct.default.menu": "Varsayılan hesap…",
    "acct.default.title": "{name} için varsayılan hesap",
    "acct.default.desc": "Bu klasördeki yeni oturumlar bu hesapla başlar. İsterseniz her seferinde başka bir hesap seçebilirsiniz.",
    "acct.default.none": "Varsayılan yok",
    "acct.default.noneDesc": "Bu klasörde en son kullanılan hesabı kullan.",
    "acct.default.empty": "Henüz oturum açılmış bir hesap yok.",
    "acct.default.use": "Bu klasördeki yeni oturumlar için bu hesabı kullan",

    "quota.warn.tip": "{name}: %{left} kaldı, {time} sıfırlanır",
    "quota.warn.noReset": "{name}: %{left} kaldı",
    "quota.row": "{window}: %{left} kaldı",
    "quota.rowReset": "{window}: %{left} kaldı, {time} sıfırlanır",
    "quota.resetsAt": "{time} sıfırlanır",
    "quota.lastKnown": "Son bilinen değerler",
    "quota.notify.title": "Kullanım sınırına yaklaşıldı",
  },
} as const;
