import { MCP_LOGO_PATHS } from "./mcp-logo-paths";
import playwrightLogo from "./assets/playwright.svg";
import {
  FolderOpen,
  Brain,
  ListOrdered,
  Download,
  Search,
  BookOpen,
  BookText,
  Flame,
  GraduationCap,
  Infinity as InfinityIcon,
  Library,
  Plug,
  ImageIcon,
  type LucideIcon,
} from "lucide-react";

/** brand color per catalog id (simple-icons brand hex) */
export const MCP_BRAND_COLORS: Record<string, string> = {
  github: "#181717",
  "figma-dev-mode": "#F24E1E",
  figma: "#F24E1E",
  blender: "#E87D0D",
  playwright: "#2EAD33",
  "chrome-devtools": "#4285F4",
  puppeteer: "#40B5A4",
  notion: "#000000",
  linear: "#5E6AD2",
  sentry: "#362D59",
  supabase: "#3ECF8E",
  stripe: "#635BFF",
  "brave-search": "#FB542B",
  slack: "#E01E5A",
  postgres: "#4169E1",
  git: "#F05033",
  // added 2026-10-22, simple-icons 16.35 hex
  atlassian: "#0052CC",
  gitlab: "#FC6D26",
  vercel: "#000000",
  cloudflare: "#F38020",
  neon: "#34D59A",
  posthog: "#000000",
  huggingface: "#FFD21E",
};

/** marks whose own colour is black or near it: on a dark surface they are drawn
 *  in the text's colour, or they can't be seen */
const DARK_MARKS = new Set(["github", "notion", "vercel", "posthog", "sentry"]);

/** catalog id → logo path key, when they differ */
const LOGO_ALIASES: Record<string, string> = {
  "figma-dev-mode": "figma",
  "brave-search": "brave",
};

/** generic icons for entries without a brand logo */
const GENERIC_ICONS: Record<string, LucideIcon> = {
  filesystem: FolderOpen,
  memory: Brain,
  "sequential-thinking": ListOrdered,
  fetch: Download,
  exa: Search,
  context7: BookOpen,
  firecrawl: Flame,
  deepwiki: Library,
  "microsoft-learn": GraduationCap,
  "aws-docs": BookText,
  "azure-devops": InfinityIcon,
  higgsfield: ImageIcon,
};

export function McpLogo({
  id,
  className = "h-5 w-5",
  /** monochrome — inherit surrounding text color (for dark surfaces) */
  mono = false,
  onTheme = false,
}: {
  id: string;
  className?: string;
  mono?: boolean;
  /** drawn straight on the app's surface (a menu row), not on a white tile */
  onTheme?: boolean;
}) {
  if (id === "playwright") {
    // its own picture is several colours: grey when the surroundings want one
    return <img src={playwrightLogo} alt="Playwright" className={mono ? `${className} grayscale` : className} />;
  }
  const d = MCP_LOGO_PATHS[id] ?? MCP_LOGO_PATHS[LOGO_ALIASES[id] ?? ""];
  if (d) {
    return (
      <svg
        viewBox="0 0 24 24"
        className={className}
        fill={mono || (onTheme && DARK_MARKS.has(id)) ? "currentColor" : MCP_BRAND_COLORS[id] ?? MCP_BRAND_COLORS[LOGO_ALIASES[id] ?? ""] ?? "currentColor"}
      >
        <path d={d} />
      </svg>
    );
  }
  const Icon = GENERIC_ICONS[id] ?? Plug;
  return <Icon className={className} />;
}
