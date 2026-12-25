import type { HTMLAttributes, ReactNode } from "react";
import { CircleX, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** A warning or an error said in a dialog or a form: the small icon carries
 *  the tone, the words stay in the text colour (owner, 2026-12-22: whole
 *  sentences in orange and red read as alerts). No box round it. */
export function NoteLine({
  tone = "warn",
  className,
  textClassName,
  children,
  ...rest
}: {
  /** warn: something to know first; bad: it failed */
  tone?: "warn" | "bad";
  /** the words' own classes (a line clamp) */
  textClassName?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "children">) {
  const Icon = tone === "bad" ? CircleX : TriangleAlert;
  return (
    <div className={cn("flex items-start gap-1.5 text-label leading-snug", className)} {...rest}>
      <Icon className={cn("mt-px size-3.5 shrink-0", tone === "bad" ? "text-destructive" : "text-warn")} aria-hidden />
      <span className={cn("min-w-0 [overflow-wrap:anywhere]", textClassName)}>{children}</span>
    </div>
  );
}
