// A session's extra folders in the turn footer, the Changes and History panels
// and the Undo confirmation (lib/folders.ts, components/FolderGroups.tsx).
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const multiFolder = {
  en: {
    "mf.folder.session": "Session folder",
    "mf.folder.mainTip": "The session's own folder: {path}",
    "mf.folder.extraTip": "Extra folder of this session: {path}",
    "mf.folder.undone": "undone",
    "mf.notTracked.one": "1 folder not tracked",
    "mf.notTracked": "{n} folders not tracked",
    "mf.notTracked.tip": "Changes in these folders aren't recorded, so they can't be shown or undone:",
    "mf.reason.too-broad": "too broad to track (a home folder, a drive or a system folder)",
    "mf.reason.too-large": "too large to track",
    "mf.reason.failed": "its checkpoints couldn't be taken",
    "mf.reason.contains-workdir": "it holds the session's own folder",
    "mf.reason.too-many": "only the first {n} extra folders are tracked",
    "mf.undo.body":
      "{n} file(s) in {m} folder(s) go back to how they were before this turn:\n{list}\nFiles it created are deleted. The agent is told on your next message.",
    "mf.undo.line": "- {folder}: {n} file(s)",
    "mf.undo.conflict": "Edited again since then in {folder}: {files}. Those later edits will be lost.",
  },
  tr: {
    "mf.folder.session": "Oturum klasörü",
    "mf.folder.mainTip": "Oturumun kendi klasörü: {path}",
    "mf.folder.extraTip": "Bu oturumun ek klasörü: {path}",
    "mf.folder.undone": "geri alındı",
    "mf.notTracked.one": "1 klasör izlenmedi",
    "mf.notTracked": "{n} klasör izlenmedi",
    "mf.notTracked.tip": "Bu klasörlerdeki değişiklikler kaydedilmediği için gösterilemez ve geri alınamaz:",
    "mf.reason.too-broad": "izlemek için fazla geniş (ev klasörü, sürücü ya da sistem klasörü)",
    "mf.reason.too-large": "izlemek için fazla büyük",
    "mf.reason.failed": "anlık görüntüleri alınamadı",
    "mf.reason.contains-workdir": "oturumun kendi klasörünü içeriyor",
    "mf.reason.too-many": "yalnızca ilk {n} ek klasör izlenir",
    "mf.undo.body":
      "{m} klasördeki {n} dosya bu turdan önceki hâline döner:\n{list}\nTurun oluşturduğu dosyalar silinir. Ajana bir sonraki mesajında bildirilir.",
    "mf.undo.line": "- {folder}: {n} dosya",
    "mf.undo.conflict": "{folder} klasöründe sonradan tekrar düzenlenenler: {files}. Bu sonraki düzenlemeler kaybolur.",
  },
} as const;
