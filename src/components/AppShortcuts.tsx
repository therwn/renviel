import { useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useT } from "../i18n";
import { Card, GroupTitle } from "./SettingsParts";
import {
  BINDINGS,
  bindingProblem,
  comboFromEvent,
  comboLabel,
  effectiveBindings,
  type BindingId,
  type Hotkeys,
} from "@/lib/keybindings";

/** the global hotkeys' names, as Settings → Shortcuts → Keyboard shows them */
const HOTKEY_LABEL = { toggle: "settings.shortcuts.toggle", capture: "settings.shortcuts.capture" } as const;

/** Settings → Shortcuts → App shortcuts (lib/keybindings.ts): each of the
 *  app's shortcuts with its keys; a click records new ones (Esc gives up), a
 *  combination another shortcut, a global hotkey on the page (`hotkeys`) or
 *  the system uses is refused with the reason, ✕ turns one off and ↺ brings
 *  its default back. `onRecording` tells Settings a recorder holds Esc. */
export function AppShortcuts({
  value,
  hotkeys,
  onChange,
  onRecording,
}: {
  value: Readonly<Record<string, string>> | undefined;
  hotkeys: Hotkeys;
  onChange: (next: Record<string, string>) => void;
  onRecording: (on: boolean) => void;
}) {
  const t = useT();
  const [recording, setRecording] = useState<BindingId | null>(null);
  const [problem, setProblem] = useState<{ id: BindingId; text: string } | null>(null);
  const eff = effectiveBindings(value);
  /** why `combo` can't be `id`'s, in words; null when it can */
  const refusal = (id: BindingId, combo: string): string | null => {
    const p = bindingProblem(value, id, combo, hotkeys);
    if (!p) return null;
    const keys = comboLabel(combo);
    if (p.kind === "conflict") return t("keys.conflict", { keys, name: t(BINDINGS.find((x) => x.id === p.with)!.label) });
    if (p.kind === "hotkey") return t("keys.hotkey", { keys, name: t(HOTKEY_LABEL[p.with]) });
    return t("keys.reserved", { keys });
  };
  const rec = (id: BindingId | null) => {
    setRecording(id);
    onRecording(!!id);
  };
  const store = (id: BindingId, combo: string) => {
    const def = BINDINGS.find((b) => b.id === id)!.def;
    const next = { ...(value ?? {}) };
    if (combo === def) delete next[id];
    else next[id] = combo;
    onChange(next);
  };
  return (
    <>
      <GroupTitle>{t("keys.title")}</GroupTitle>
      <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">{t("keys.desc")}</p>
      <Card>
        {BINDINGS.map((b) => {
          const shown = eff[b.id] ? comboLabel(eff[b.id]) : t("keys.off");
          const isDefault = eff[b.id] === b.def;
          return (
            <div key={b.id} className="px-3.5 py-2.5" data-binding={b.id}>
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 text-body">{t(b.label)}</div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`${t(b.label)}: ${recording === b.id ? t("keys.record") : shown}`}
                    onClick={(e) => {
                      // a click alone gives a button no focus on macOS (WebKit),
                      // and the keys would go to the app instead
                      e.currentTarget.focus();
                      setProblem(null);
                      rec(b.id);
                    }}
                    onBlur={() => recording === b.id && rec(null)}
                    onKeyDown={(e) => {
                      if (recording !== b.id) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.key === "Escape") return rec(null);
                      // a lone modifier: wait for the key
                      if (["Meta", "Control", "Alt", "Shift", "AltGraph"].includes(e.key)) return;
                      const combo = comboFromEvent(e.nativeEvent);
                      if (!combo) return setProblem({ id: b.id, text: t("keys.needsMod") });
                      const why = refusal(b.id, combo);
                      if (why) return setProblem({ id: b.id, text: why });
                      setProblem(null);
                      store(b.id, combo);
                      rec(null);
                    }}
                    className={cn(
                      "h-8 min-w-24 rounded-md border px-2 text-center text-label tabular-nums",
                      recording === b.id ? "border-ring text-foreground ring-2 ring-ring/40" : "border-border text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {recording === b.id ? t("keys.record") : shown}
                  </button>
                  {eff[b.id] ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-8 text-muted-foreground"
                      aria-label={`${t("keys.clear")}: ${t(b.label)}`}
                      title={t("keys.clear")}
                      onClick={() => {
                        setProblem(null);
                        store(b.id, "");
                      }}
                    >
                      <X />
                    </Button>
                  ) : (
                    <span className="size-8" aria-hidden />
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn("size-8 text-muted-foreground", isDefault && "invisible")}
                    aria-label={`${t("keys.reset")}: ${t(b.label)}`}
                    title={`${t("keys.reset")}: ${comboLabel(b.def)}`}
                    disabled={isDefault}
                    onClick={() => {
                      const why = refusal(b.id, b.def);
                      if (why) return setProblem({ id: b.id, text: why });
                      setProblem(null);
                      store(b.id, b.def);
                    }}
                  >
                    <RotateCcw />
                  </Button>
                </div>
              </div>
              {problem?.id === b.id && (
                <p role="alert" className="mt-1.5 text-right text-label text-warn">
                  {problem.text}
                </p>
              )}
            </div>
          );
        })}
      </Card>
    </>
  );
}
