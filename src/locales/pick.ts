// The in-app browser's element picker: the toolbar's Pick button and the
// block it adds to the message (lib/pick.ts).
// Keys must exist in both en and tr (src/smoke.test.ts enforces parity).
export const pick = {
  en: {
    "pick.start": "Pick an element",
    "pick.armed": "Click an element on the page. Esc cancels.",
    "pick.added": "Element added to the message. Add your note, then send.",
    "pick.unavailable": "Can't pick on this page right now. Try again once it has loaded.",
    "pick.failed": "Couldn't start picking: {error}",
    "pick.prompt.head": "Element on {url}:",
    "pick.prompt.headNoUrl": "Element on the page:",
    "pick.prompt.selector": "Selector",
    "pick.prompt.size": "Size",
    "pick.prompt.text": "Text",
    "pick.prompt.styles": "Styles",
  },
  tr: {
    "pick.start": "Bir öğe seçin",
    "pick.armed": "Sayfada bir öğeye tıklayın. Esc ile vazgeçin.",
    "pick.added": "Öğe mesaja eklendi. Notunuzu ekleyip gönderin.",
    "pick.unavailable": "Bu sayfada şu an seçim yapılamıyor. Sayfa yüklendikten sonra tekrar deneyin.",
    "pick.failed": "Seçim başlatılamadı: {error}",
    "pick.prompt.head": "{url} sayfasındaki öğe:",
    "pick.prompt.headNoUrl": "Sayfadaki öğe:",
    "pick.prompt.selector": "Seçici",
    "pick.prompt.size": "Boyut",
    "pick.prompt.text": "Metin",
    "pick.prompt.styles": "Stiller",
  },
} as const;
