import { Check } from "lucide-react";
import { permOrder, type PermOption } from "../providers";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { LINE_CHIP } from "./ComposerFrame";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** What the agent may do without asking, on the line under the message box
 *  (the chat's and the start view's): the chip wears the chosen level's own
 *  icon, the menu has no heading (the chip says what it is), and the level
 *  that runs everything stands last, apart, in the warning colour (owner,
 *  2026-12-24). One level is no choice, so no menu. */
export function PermMenu({
  options,
  value,
  onPick,
  label,
  testId,
}: {
  options: readonly PermOption[];
  value: string;
  onPick: (id: string) => void;
  /** what a screen reader calls the chip */
  label: string;
  testId?: string;
}) {
  const t = useT();
  if (options.length < 2) return null;
  const cur = options.find((o) => o.id === value);
  const name = (o: PermOption) => (o.labelKey ? t(o.labelKey) : o.label);
  const Icon = cur?.icon;
  const list = permOrder(options);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          data-full={cur?.full || undefined}
          aria-label={`${label}: ${cur ? name(cur) : value}`}
          title={cur ? name(cur) : value}
          className={cn(LINE_CHIP, "shrink-0", cur?.full && "text-warn hover:text-warn data-[state=open]:text-warn")}
        >
          {Icon && <Icon className="size-3.5 shrink-0" />}
          <span className="@max-md/chat:hidden">{cur ? name(cur) : value}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-max max-w-80">
        {list.map((o, i) => {
          const on = o.id === value;
          const desc = o.descKey ? t(o.descKey) : o.desc;
          return (
            <div key={o.id} role="none">
              {o.full && i > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem
                role="menuitemradio"
                aria-checked={on}
                onClick={() => onPick(o.id)}
                className={cn("items-start", on && "bg-accent/60")}
                data-perm={o.id}
              >
                <o.icon className={cn("mt-0.5 size-4 shrink-0", o.full ? "text-warn" : on ? "text-foreground" : "text-muted-foreground")} />
                <span className="min-w-0 flex-1">
                  <span className={cn("block", o.full && "text-warn")}>{name(o)}</span>
                  {desc && <span className="block text-caption leading-snug text-muted-foreground">{desc}</span>}
                </span>
                {on && <Check className={cn("mt-0.5 size-3.5 shrink-0", o.full ? "text-warn" : "text-ring")} />}
              </DropdownMenuItem>
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
