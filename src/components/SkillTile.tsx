import type { CSSProperties } from "react";
import { Database, FileText, FlaskConical, Hammer, Palette, Rocket, ShieldCheck, type LucideIcon } from "lucide-react";
import type { SkillCategory } from "@/lib/skills";
import { cn } from "@/lib/utils";

// A category's tile (owner, 2026-12-01: the coloured tiles — a hue per
// category on a glowing gradient — were not Renviel's): one neutral tile in
// the app's own tones, a hairline edge and a faint light along its top, the
// icon in the text colour. `.icon-tile` in styles.css. Shared by the Customize
// page's cards and its heroes (skill categories here, plugin categories in
// PluginDirectory.tsx).

export const CAT_ICON: Record<SkillCategory, LucideIcon> = {
  build: Hammer,
  quality: FlaskConical,
  security: ShieldCheck,
  design: Palette,
  deploy: Rocket,
  data: Database,
  docs: FileText,
};

/** A tile with one icon (a skill or plugin category, a part of a plugin).
 *  Up to 32 px it takes the 8 px corner, above it the 10 px one. */
export function IconTile({ icon: Icon, size = 36, className, style }: { icon: LucideIcon; size?: number; className?: string; style?: CSSProperties }) {
  return (
    <div
      aria-hidden
      className={cn("icon-tile flex shrink-0 items-center justify-center", size <= 32 ? "rounded-md" : "rounded-lg", className)}
      style={{ width: size, height: size, ...style }}
    >
      <Icon className="size-[44%]" strokeWidth={1.6} />
    </div>
  );
}

export function Tile({ category, ...rest }: { category: SkillCategory; size?: number; className?: string; style?: CSSProperties }) {
  return <IconTile icon={CAT_ICON[category]} {...rest} />;
}
