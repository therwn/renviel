import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api, Profile, Provider, SetupSyncStatus } from "../api";
import { I18nKey, useT } from "../i18n";
import { itemsLabel, syncedWhen } from "@/lib/setup-sync";
import { Button } from "@/components/ui/button";
import { Switch } from "./SettingsParts";

/** what each provider's own "setup" is called in the copy (setup_sync.rs plan) */
const WHAT: Partial<Record<Provider, I18nKey>> = {
  claude: "settings.accounts.sync.what.claude",
  codex: "settings.accounts.sync.what.codex",
  opencode: "settings.accounts.sync.what.opencode",
};

/** "Use my CLI setup" under an account in Settings → Accounts: mirrors the
 *  person's own instructions, skills and commands into the account's
 *  isolated home (the backend decides what; it never copies logins or keys). */
export function SetupSyncRow({ profile, language }: { profile: Profile; language?: string | null }) {
  const T = useT();
  const [st, setSt] = useState<SetupSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setSt(null);
    api
      .setupSyncStatus(profile.id)
      .then((s) => alive && setSt(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [profile.id]);

  const what = WHAT[profile.provider];
  if (!st?.supported || !what) return null;

  const run = async (f: () => Promise<SetupSyncStatus>) => {
    setBusy(true);
    setFailed(null);
    try {
      setSt(await f());
    } catch (e) {
      setFailed(String(e));
    } finally {
      setBusy(false);
    }
  };

  const found = itemsLabel(st.items, (n) => T("settings.accounts.sync.files", { n }));
  let line: string;
  if (!st.source_exists) line = T("settings.accounts.sync.missing", { source: st.source });
  else if (st.enabled)
    line =
      T("settings.accounts.sync.on", { n: st.synced_files }) +
      (st.synced_at ? T("settings.accounts.sync.last", { when: syncedWhen(st.synced_at, language) }) : "");
  else if (found) line = T("settings.accounts.sync.found", { items: found });
  else line = T("settings.accounts.sync.nothing", { source: st.source });
  const problem = failed ?? st.error;

  return (
    <div className="mt-2.5 flex items-start gap-3 border-t border-border pt-2.5">
      <div className="pt-0.5">
        <Switch
          label={T("settings.accounts.sync.title")}
          checked={st.enabled}
          onChange={(on) => void run(() => api.setProfileSyncSetup(profile.id, on))}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium">{T("settings.accounts.sync.title")}</div>
        <p className="mt-0.5 text-label leading-snug text-muted-foreground">
          {T("settings.accounts.sync.desc", { what: T(what), source: st.source })}
        </p>
        <p className="mt-1 text-label leading-snug text-muted-foreground" aria-live="polite">
          {line}
        </p>
        {st.enabled && st.kept.length > 0 && (
          <p className="mt-0.5 break-words text-label leading-snug text-muted-foreground">
            {T("settings.accounts.sync.kept", { files: st.kept.join(", ") })}
          </p>
        )}
        {st.enabled && st.truncated && (
          <p className="mt-0.5 text-label leading-snug text-warn">{T("settings.accounts.sync.truncated")}</p>
        )}
        {problem && (
          <p className="mt-0.5 break-words text-label leading-snug text-warn">
            {T("settings.accounts.sync.err", { error: problem })}
          </p>
        )}
      </div>
      {st.enabled && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1 px-2 text-label"
          disabled={busy}
          onClick={() => void run(() => api.setupSyncNow(profile.id))}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {T("settings.accounts.sync.now")}
        </Button>
      )}
    </div>
  );
}
