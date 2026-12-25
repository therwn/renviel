import * as React from "react";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

// A real <input> stays underneath (labels, forms, the keyboard and screen
// readers work as before), drawn in the app's look instead of the browser's:
// a native box tinted with `accent-color` read as a system control inside
// the app's own windows (owner, 2026-10-22). `className` places it (margins,
// shrink); the box is 14px like the text beside it.
const BOX =
  "peer absolute inset-0 m-0 size-full cursor-pointer appearance-none border border-foreground/35 bg-background transition-colors hover:border-foreground/55 checked:border-ring checked:hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50";

type Props = Omit<React.ComponentProps<"input">, "type">;

function Checkbox({ className, ...props }: Props) {
  return (
    <span data-slot="checkbox" className={cn("relative inline-grid size-3.5 shrink-0 place-items-center", className)}>
      <input type="checkbox" className={cn(BOX, "rounded-[4px] checked:bg-ring")} {...props} />
      <Check
        aria-hidden
        strokeWidth={3.5}
        className="pointer-events-none relative size-2.5 text-background opacity-0 transition-opacity peer-checked:opacity-100"
      />
    </span>
  );
}

function Radio({ className, ...props }: Props) {
  return (
    <span data-slot="radio" className={cn("relative inline-grid size-3.5 shrink-0 place-items-center", className)}>
      <input type="radio" className={cn(BOX, "rounded-full")} {...props} />
      <span
        aria-hidden
        className="pointer-events-none relative size-1.5 rounded-full bg-ring opacity-0 transition-opacity peer-checked:opacity-100"
      />
    </span>
  );
}

export { Checkbox, Radio };
