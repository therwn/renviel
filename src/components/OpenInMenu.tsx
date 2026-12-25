import { AppWindow, SquareArrowOutUpRight, SquareTerminal } from "lucide-react";
import type { OpenTarget } from "../api";
import { useT } from "../i18n";
import { ICON_BTN_SM } from "@/lib/chrome";
import { openIn } from "@/lib/open-in";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** The icon an "Open in" entry wears: a terminal, or an app. */
export function OpenTargetIcon({ id, className }: { id: OpenTarget["id"]; className?: string }) {
  return id === "terminal" ? <SquareTerminal className={className} /> : <AppWindow className={className} />;
}

/** "Open the folder in…" as an icon button with a menu of the installed
 *  editors / terminals (the Files panel's header — a panel row, never the
 *  window's drag region). Nothing is shown when none is installed. */
export function OpenInMenu({ path, targets }: { path: string; targets: OpenTarget[] }) {
  const t = useT();
  if (targets.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={ICON_BTN_SM} aria-label={t("ws.open.menu")} title={t("ws.open.menu")}>
          <SquareArrowOutUpRight />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {targets.map((tg) => (
          <DropdownMenuItem key={tg.id} onSelect={() => void openIn(path, tg)}>
            <OpenTargetIcon id={tg.id} className="opacity-70" />
            {t("ws.open.in", { name: tg.name })}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
