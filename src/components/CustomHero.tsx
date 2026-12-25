import { ArrowRight, Bot, Plug, Puzzle, Sparkles, SquareSlash, Webhook } from "lucide-react";
import appIcon from "../assets/app-icon.png";
import { useT, type I18nKey } from "../i18n";
import { McpLogo } from "../mcp-logos";
import type { SkillCategory } from "@/lib/skills";
import { Button } from "@/components/ui/button";
import { IconTile, Tile } from "./SkillTile";
import { ProviderLogo } from "./Sidebar";

// The small hero at the top of each Customize tab (owner, 2026-10-22: draw the
// eye, not too big): what the tab gives an agent in one line, a few numbers,
// and a picture of it that moves a little — the skill categories floating, the
// agent wired to a few of the servers, a plugin's parts going to both CLIs. A neutral card: no dots, no spectral
// wash (owner, 2026-10-21 / 22); the tiles are neutral too (2026-12-01), the
// only colour is the logos' own.
// `.custom-hero*` in styles.css; reduced motion stills it.

type Kind = "skills" | "mcp" | "plugins";

/** where the skill category tiles sit in the 264 × 124 picture (top-left, size) */
const SKILL_SPOTS: { c: SkillCategory; x: number; y: number; s: number }[] = [
  { c: "build", x: 8, y: 10, s: 44 },
  { c: "security", x: 68, y: 0, s: 48 },
  { c: "design", x: 134, y: 12, s: 44 },
  { c: "deploy", x: 196, y: 2, s: 46 },
  { c: "quality", x: 38, y: 66, s: 44 },
  { c: "data", x: 102, y: 62, s: 48 },
  { c: "docs", x: 168, y: 68, s: 44 },
];

/** the servers around the agent (centres), and the agent itself */
const MCP_SPOTS: { id: string; x: number; y: number }[] = [
  { id: "github", x: 30, y: 18 },
  { id: "linear", x: 16, y: 62 },
  { id: "notion", x: 30, y: 106 },
  { id: "sentry", x: 234, y: 18 },
  { id: "figma", x: 248, y: 62 },
  { id: "playwright", x: 234, y: 106 },
];
const AGENT = { x: 132, y: 62 };

function SkillsArt() {
  return (
    <>
      {SKILL_SPOTS.map((p, i) => (
        <div key={p.c} className="custom-hero-float absolute" style={{ left: p.x, top: p.y, animationDelay: `${-i * 0.8}s` }}>
          <Tile category={p.c} size={p.s} className="shadow-sm" />
        </div>
      ))}
    </>
  );
}

function McpArt() {
  return (
    <>
      <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 264 124" fill="none">
        {MCP_SPOTS.map((p) => (
          // drawn from the server to the agent, so the dashes flow toward it
          <line key={p.id} x1={p.x} y1={p.y} x2={AGENT.x} y2={AGENT.y} className="custom-hero-link" />
        ))}
      </svg>
      {MCP_SPOTS.map((p, i) => (
        <div
          key={p.id}
          className="custom-hero-float absolute flex size-8 items-center justify-center rounded-lg bg-white p-1.5 text-zinc-800 shadow-sm ring-1 ring-black/10 dark:bg-zinc-100"
          style={{ left: p.x - 16, top: p.y - 16, animationDelay: `${-i * 0.9}s` }}
        >
          <McpLogo id={p.id} className="size-full" />
        </div>
      ))}
      <div
        className="absolute flex size-12 items-center justify-center rounded-2xl bg-background shadow-sm ring-1 ring-border"
        style={{ left: AGENT.x - 24, top: AGENT.y - 24 }}
      >
        <img src={appIcon} alt="" className="size-9" draggable={false} />
      </div>
    </>
  );
}

/** A plugin as a fan of three cards (its commands, agents, skills), the two
 *  loose parts it may also bring (hooks, MCP servers) beside it, and the two
 *  CLIs it goes to at the ends of a link that flows outward. */
const FAN: { icon: typeof Bot; turn: number; dx: number }[] = [
  { icon: Bot, turn: -14, dx: -28 },
  { icon: Sparkles, turn: 14, dx: 28 },
  { icon: SquareSlash, turn: 0, dx: 0 },
];
const CLI_SPOTS = [
  { provider: "claude" as const, x: 24 },
  { provider: "codex" as const, x: 240 },
];
const CENTER = { x: 132, y: 62 };

function PluginsArt() {
  return (
    <>
      <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 264 124" fill="none">
        {CLI_SPOTS.map((c) => (
          // drawn from the plugin out to each CLI, so the dashes flow toward them
          <line key={c.provider} x1={CENTER.x + (c.x < CENTER.x ? -40 : 40)} y1={CENTER.y} x2={c.x + (c.x < CENTER.x ? 20 : -20)} y2={CENTER.y} className="custom-hero-link" />
        ))}
      </svg>
      {CLI_SPOTS.map((c, i) => (
        <div
          key={c.provider}
          className="custom-hero-float absolute flex size-9 items-center justify-center rounded-xl bg-white p-2 text-zinc-800 shadow-sm ring-1 ring-black/10 dark:bg-zinc-100"
          style={{ left: c.x - 18, top: CENTER.y - 18, animationDelay: `${-i * 1.3}s` }}
        >
          <ProviderLogo provider={c.provider} className="size-full" />
        </div>
      ))}
      {FAN.map((f, i) => (
        <div key={i} className="absolute" style={{ left: CENTER.x - 22 + f.dx, top: CENTER.y - 28 + (f.dx ? 4 : 0), transform: `rotate(${f.turn}deg)` }}>
          {/* the tile's own surface lets what is under it through: a solid card first */}
          <div className="custom-hero-float rounded-xl bg-card shadow-sm" style={{ animationDelay: `${-i * 0.9}s` }}>
            <IconTile icon={f.icon} size={44} style={{ height: 56 }} />
          </div>
        </div>
      ))}
      <div className="custom-hero-float absolute" style={{ left: CENTER.x - 52, top: 2, animationDelay: "-2.2s" }}>
        <IconTile icon={Webhook} size={26} className="shadow-sm" />
      </div>
      <div className="custom-hero-float absolute" style={{ left: CENTER.x + 28, top: 96, animationDelay: "-3.4s" }}>
        <IconTile icon={Plug} size={26} className="shadow-sm" />
      </div>
    </>
  );
}

export function CustomHero({
  kind,
  stats,
  onDiscover,
}: {
  kind: Kind;
  /** the numbers under the lead, already worded */
  stats: string[];
  /** the way into Discover, shown while "Yours" is open */
  onDiscover?: () => void;
}) {
  const t = useT();
  const Icon = kind === "skills" ? Sparkles : kind === "mcp" ? Plug : Puzzle;
  const k = (part: string) => `custom.hero.${kind}.${part}` as I18nKey;
  return (
    <section aria-labelledby={`custom-hero-${kind}`} className="custom-hero relative overflow-hidden rounded-2xl border border-border">
      <div className="flex items-center gap-6 px-5 py-4 @2xl/custom:px-6">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-caption font-medium text-muted-foreground">
            <Icon className="size-3.5" aria-hidden /> {t(k("eyebrow"))}
          </div>
          <h2 id={`custom-hero-${kind}`} className="mt-1.5 text-display font-semibold leading-tight tracking-tight [text-wrap:balance]">
            {t(k("title"))}
          </h2>
          <p className="mt-1.5 max-w-xl text-body leading-snug text-muted-foreground">{t(k("lead"))}</p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {stats.map((s) => (
              <span key={s} className="rounded-full border border-border bg-background/60 px-2 py-0.5 text-caption tabular-nums text-muted-foreground">
                {s}
              </span>
            ))}
            {onDiscover && (
              <Button size="sm" className="ml-1 h-7 gap-1 rounded-full px-3 text-label" onClick={onDiscover}>
                {t("custom.hero.discover")} <ArrowRight className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
        <div aria-hidden className="relative hidden h-[124px] w-[264px] shrink-0 @2xl/custom:block">
          {kind === "skills" ? <SkillsArt /> : kind === "mcp" ? <McpArt /> : <PluginsArt />}
        </div>
      </div>
    </section>
  );
}
