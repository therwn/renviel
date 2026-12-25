// Settings → Shortcuts, under "Window snapshot": "Also attach the window's
// text" (Settings.capture_text, off by default; backend window_text.rs). On a
// Mac it shows whether Renviel has the Accessibility permission the text
// needs (read again when the window comes back), and opens the system's page
// for it.
import { useEffect, useState } from "react";
import { api } from "../api";
import { useT } from "../i18n";
import { IS_MAC } from "@/lib/platform";
import { watchAccessibility } from "@/lib/window-capture";
import { Row, Switch } from "./SettingsParts";

export function CaptureTextRow({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  const t = useT();
  const [granted, setGranted] = useState<boolean | null>(null);
  // read again when the window comes back, e.g. from System Settings after
  // "Open settings" (lib/window-capture watchAccessibility)
  useEffect(() => (on && IS_MAC ? watchAccessibility(setGranted) : undefined), [on]);
  return (
    <>
      <Row label={t("settings.shortcuts.captureText")} desc={t("settings.shortcuts.captureTextDesc")}>
        <Switch label={t("settings.shortcuts.captureText")} checked={on} onChange={onChange} />
      </Row>
      {on && IS_MAC && granted !== null && (
        <Row
          label={t("settings.shortcuts.captureTextAccess")}
          desc={<span className={granted ? "text-ok" : "text-warn"}>{granted ? t("cu.granted") : t("cu.missing")}</span>}
        >
          {!granted && (
            <button
              type="button"
              className="h-7 rounded-md border border-border px-2.5 text-label hover:bg-accent"
              onClick={() => void api.openSystemSettings("privacy-accessibility").catch(() => {})}
            >
              {t("capture.openSettings")}
            </button>
          )}
        </Row>
      )}
    </>
  );
}
