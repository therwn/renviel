// Strings of the Pi provider: its permission levels and sign-in note.
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const pi = {
  en: {
    "provider.perm.piAll": "Allow all",
    "provider.perm.piRead": "Read only",
    "provider.permDesc.piAll": "Runs every tool; Pi has no approvals",
    "provider.permDesc.piRead": "Reading tools only, no MCP servers",
  },
  tr: {
    "provider.perm.piAll": "Hepsine izin ver",
    "provider.perm.piRead": "Salt okunur",
    "provider.permDesc.piAll": "Her aracı çalıştırır; Pi'de onay adımı yok",
    "provider.permDesc.piRead": "Yalnızca okuma araçları, MCP sunucusu yok",
  },
} as const;
