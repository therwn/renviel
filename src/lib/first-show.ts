import { api } from "../api";

/** The main window starts hidden (tauri.conf.json `visible: false`, main.rs
 *  `MAIN_SHOWN`) and is shown once App has drawn its first full frame: the
 *  settings, accounts and sessions read, and the native work that frame
 *  waits on (the webview zoom for Settings → Zoom, the traffic lights'
 *  geometry) landed. Shown at once, it drew white, then a bare page, then
 *  the app in one frame, then the zoom and the top bar moved.
 *
 *  `waitBeforeShow` adds such a piece of native work; `showWhenReady` asks
 *  for the show once they have settled (each capped at `MAX_WAIT_MS`: a slow
 *  one must never keep the window hidden; Rust shows it after 3 s anyway). */
const waits: Promise<unknown>[] = [];
let asked = false;
export const MAX_WAIT_MS = 400;

export function waitBeforeShow(p: Promise<unknown>) {
  if (!asked) waits.push(p.catch(() => {}));
}

export function showWhenReady() {
  if (asked) return;
  asked = true;
  const capped = Promise.race([Promise.allSettled(waits.splice(0)), new Promise((r) => setTimeout(r, MAX_WAIT_MS))]);
  // a task after the commit that settled them, so the frame is laid out
  // (never requestAnimationFrame: a hidden window may never run one)
  void capped.then(() => setTimeout(() => void api.mainReady().catch(() => {}), 0));
}

/** For the error screen: a broken app is still shown, at once. */
export function showNow() {
  asked = true;
  void api.mainReady().catch(() => {});
}
