import { PanelBottom, PanelRight, Code2, MessagesSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { ICON_BTN } from "@/lib/chrome";
import { dropEmptyKey, useBindingLabel } from "@/lib/binding-hints";
import { useT } from "../i18n";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export type MainView = "agent" | "editor";

/** Agent ⇄ Editor, centred in both views' headers so it never moves. Plain
 *  buttons: the header is a window drag region (no Radix menus there). */
/** `iconOnly`: in the window's top bar (owner, 2026-11-30) the two say their
 *  name in a tooltip, leaving the room to the tabs */
export function ViewSwitch({ view, onChange, iconOnly }: { /** null = neither is on screen (the "All diffs" page) */ view: MainView | null; onChange: (v: MainView) => void; iconOnly?: boolean }) {
  const t = useT();
  const key = useBindingLabel("editor");
  const item = (v: MainView, Icon: typeof Code2, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={view === v}
      aria-label={label}
      onClick={() => onChange(v)}
      title={iconOnly ? `${label} · ${dropEmptyKey(t("ws.view.switchHint", { key }))}` : dropEmptyKey(t("ws.view.switchHint", { key }))}
      className={cn(
        "flex h-6 items-center gap-1.5 rounded-sm text-label font-medium text-muted-foreground transition-colors hover:text-foreground",
        iconOnly ? "w-7 justify-center" : "px-2.5",
        view === v && "bg-background text-foreground shadow-sm ring-1 ring-border"
      )}
    >
      <Icon className="size-3.5" />
      {!iconOnly && <span className="@max-sm/chat:hidden">{label}</span>}
    </button>
  );
  return (
    <div role="tablist" aria-label={t("ws.view.label")} className="flex items-center gap-0.5 rounded-md bg-secondary p-0.5">
      {item("agent", MessagesSquare, t("ws.view.agent"))}
      {item("editor", Code2, t("ws.view.editor"))}
    </div>
  );
}

/** The right column and the bottom dock, each on / off. */
export function DockToggles({
  right,
  bottom,
  onToggle,
}: {
  right: boolean;
  bottom: boolean;
  onToggle: (dock: "right" | "bottom") => void;
}) {
  const t = useT();
  const bottomKey = useBindingLabel("bottomDock");
  const rightKey = useBindingLabel("rightDock");
  const btn = (on: boolean, label: string, onClick: () => void, Icon: typeof Code2) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={on}
          onClick={onClick}
          className={cn(ICON_BTN, on && "bg-accent text-foreground")}
        >
          <Icon />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
  // the plain panel shapes, like the sidebar's PanelLeft: no arrow, and the
  // same icon open or closed (owner, 2026-11-27); the pressed tint says which
  return (
    <TooltipProvider>
      {btn(bottom, dropEmptyKey(t("ws.dock.toggleBottom", { key: bottomKey })), () => onToggle("bottom"), PanelBottom)}
      {btn(right, dropEmptyKey(t("ws.dock.toggleRight", { key: rightKey })), () => onToggle("right"), PanelRight)}
    </TooltipProvider>
  );
}
