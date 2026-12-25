// What the backend keeps telling the main window (store.rs `app_notices`):
// saves that fail, files it couldn't read at launch, and that there is no git.
// "app-notices" says when to ask; asked once at launch for what came before.
import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { api, type AppNotices } from "../api";
import { tt } from "../i18n";
import { codeText, GIT_MISSING } from "./backend-codes";
import { baseName } from "./platform";

const NOT_SAVED = "app-not-saved";
/** stays until it is closed (a card here has no close button of its own) */
const lasting = () => ({ duration: Infinity, action: { label: tt("dialog.close"), onClick: () => {} } });

/** What was said already: a notice the person closed comes back only when what
 *  it says changes. */
let save: AppNotices["save"] = null;
let unreadSaid = false;
let gitSaid = false;

export function showAppNotices(n: AppNotices) {
  if (n.save !== save) {
    save = n.save;
    if (save) toast.error(tt("app.notSaved"), { id: NOT_SAVED, description: tt(`app.notSaved.${save}`), ...lasting() });
    else toast.dismiss(NOT_SAVED);
  }
  if (n.unread.length && !unreadSaid) {
    unreadSaid = true;
    const isSession = (p: string) => /[\\/]sessions[\\/][^\\/]+$/.test(p);
    // the whole folder: how many there are isn't known
    const isFolder = (p: string) => /[\\/]sessions$/.test(p);
    const all = n.unread.some(isFolder);
    const sessions = n.unread.filter(isSession).length;
    const files = n.unread.filter((p) => !isSession(p) && !isFolder(p)).map(baseName);
    if (files.length) toast.warning(tt("app.unread", { files: files.join(", ") }), { description: tt("app.unreadLead"), ...lasting() });
    if (all || sessions)
      toast.warning(all ? tt("app.unreadAll") : sessions === 1 ? tt("app.unreadSession") : tt("app.unreadSessions", { n: sessions }), {
        description: tt("app.unreadSessionsLead"),
        ...lasting(),
      });
  }
  if (n.git_missing && !gitSaid) {
    gitSaid = true;
    toast(tt("app.noGit"), { description: codeText(GIT_MISSING), duration: 15_000 });
  }
}

/** Mounted once, by the main window. `ready` = the settings are here: what is
 *  said at launch is in the person's language only then. */
export function useAppNotices(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const ask = () => void api.appNotices().then(showAppNotices).catch(() => {});
    ask();
    const un = listen("app-notices", ask);
    return () => {
      void un.then((f) => f());
    };
  }, [ready]);
}

/** tests only */
export function resetAppNoticesForTests() {
  save = null;
  unreadSaid = false;
  gitSaid = false;
}
