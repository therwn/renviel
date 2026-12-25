// Settings → Advanced → "Using this computer (experimental)" (computer_use.rs):
// the switch, the macOS permissions it needs, the apps allowed "always" (a
// removal applies at once, like a trusted folder's) and the apps never offered.
import { useEffect, useState } from "react";
import { api } from "../api";
import { useT } from "../i18n";
import { IS_MAC } from "@/lib/platform";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";

export function ComputerUseSettings({
  on,
  onChange,
  apps,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  /** the stored "always" list */
  apps: { bundle: string; name: string }[];
}) {
  const t = useT();
  const [access, setAccess] = useState<{ accessibility: boolean; screen: boolean } | null>(null);
  const [list, setList] = useState(apps);
  useEffect(() => setList(apps), [apps]);
  useEffect(() => {
    if (!on || !IS_MAC) return;
    const read = () => void api.computerUseAccess().then(setAccess, () => {});
    read();
    // back from System Settings: what the person granted there shows at once
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [on]);
  // the pane of the permission that is missing (Accessibility first: nothing works without it)
  const pane = access && access.accessibility && !access.screen ? "privacy-screen" : "privacy-accessibility";
  const state = (ok: boolean | undefined) => (
    <span className={ok ? "text-ok" : "text-warn"}>{ok ? t("cu.granted") : t("cu.missing")}</span>
  );
  return (
    <>
      <GroupTitle>{t("cu.section")}</GroupTitle>
      <Card>
        <Row label={t("cu.setting")} desc={t("cu.settingDesc")}>
          <Switch label={t("cu.setting")} checked={on} onChange={onChange} />
        </Row>
        {on && IS_MAC && (
          <Row label={t("cu.access")} desc={<span className="flex gap-3">{t("cu.accessibility")}: {state(access?.accessibility)} · {t("cu.screen")}: {state(access?.screen)}</span>}>
            <div className="flex gap-1.5">
              <button
                type="button"
                className="h-7 rounded-md border border-border px-2.5 text-label hover:bg-accent"
                onClick={() => void api.computerUseRequestAccess().then(setAccess, () => {})}
              >
                {t("cu.grant")}
              </button>
              <button
                type="button"
                className="h-7 rounded-md border border-border px-2.5 text-label hover:bg-accent"
                data-pane={pane}
                onClick={() => void api.openSystemSettings(pane).catch(() => {})}
              >
                {t("cu.openSettings")}
              </button>
            </div>
          </Row>
        )}
        {on && (
          <div className="px-3.5 py-3">
            <div className="text-body font-medium">{t("cu.always")}</div>
            {list.length === 0 ? (
              <p className="mt-0.5 text-label text-muted-foreground">{t("cu.alwaysNone")}</p>
            ) : (
              <ul className="mt-1.5 space-y-1" data-testid="cu-always">
                {list.map((a) => (
                  <li key={a.bundle} className="flex items-center gap-2 text-label">
                    <span className="min-w-0 flex-1 truncate">
                      {a.name} <span className="font-mono text-caption text-muted-foreground">{a.bundle}</span>
                    </span>
                    <button
                      type="button"
                      className="h-6 rounded-md px-2 text-label text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => void api.computerUseForgetApp(a.bundle).then(() => setList((l) => l.filter((x) => x.bundle !== a.bundle)), () => {})}
                    >
                      {t("cu.remove")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-label leading-snug text-muted-foreground">{t("cu.never")}</p>
          </div>
        )}
      </Card>
    </>
  );
}
