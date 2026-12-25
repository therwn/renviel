// No link in an app window may take the window to the app's own protocols.
// Tauri counts every registered scheme as local and gives its documents the
// IPC key: a link to an agent's visual (`http://rvvisual.localhost/…` on
// Windows), `tauri:`, `asset:` or `ipc:` would have replaced the app's page
// with a document that could call every command. Several surfaces render
// agent or third-party links with no click handler of their own (subagent
// threads, side questions, file viewers, the PR inbox, release notes), so one
// capture-phase guard per window stops these before anything else sees the
// click. Plain http(s) links keep their own handling:
// the surface's handler, else the navigation guard sends them to the OS.

/** the app's own protocol names (Windows serves them as `<name>.localhost`) */
const APP_NAMES = ["tauri", "asset", "ipc", "rvvisual"];
/** schemes no link in the app should follow */
const NEVER = ["file", "javascript", "data", "blob", "vbscript"];

/** Does this href lead to the app's own protocols (or a scheme no link in the
 *  app may follow)? Read as written, against a neutral base, so a relative
 *  in-app link isn't taken for the app's own origin. Unparseable = yes. */
export function isAppLink(href: string): boolean {
  let u: URL;
  try {
    u = new URL(href.trim(), "https://link.invalid/");
  } catch {
    return true;
  }
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();
  if (APP_NAMES.includes(scheme) || NEVER.includes(scheme)) return true;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return host.endsWith(".localhost") && APP_NAMES.includes(host.slice(0, -".localhost".length));
}

/** Installs the guard on a window (once per window, from main.tsx). */
export function installLinkGuard(win: Window = window): void {
  const stop = (e: MouseEvent) => {
    const t = e.target as Element | null;
    const a = t && typeof t.closest === "function" ? (t.closest("a[href]") as HTMLAnchorElement | null) : null;
    if (a && isAppLink(a.getAttribute("href") ?? "")) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  win.addEventListener("click", stop, true);
  win.addEventListener("auxclick", stop, true);
}
