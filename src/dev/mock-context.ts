// Browser-mock side of context_breakdown.rs: what a Claude session says fills
// its context. Only the messages grow with it, as in a real session.
import type { ContextBreakdown } from "../api";


const PARTS: ContextBreakdown["parts"] = [
  {
    id: "mcp_tools",
    name: "MCP tools",
    tokens: 25_200,
    items: [
      { name: "linear", tokens: 11_800 },
      { name: "github", tokens: 8_900 },
      { name: "figma", tokens: 4_500 },
    ],
  },
  { id: "system_tools", name: "System tools", tokens: 16_500 },
  { id: "system_prompt", name: "System prompt", tokens: 11_900 },
  {
    id: "skills",
    name: "Skills",
    tokens: 9_900,
    items: [
      { name: "dataviz", tokens: 480 },
      { name: "claude-api", tokens: 395 },
      { name: "code-review", tokens: 358 },
      { name: "update-config", tokens: 236 },
      { name: "run", tokens: 123 },
      { name: "loop", tokens: 115 },
      { name: "workflow-authoring", tokens: 84 },
    ],
    more: 115,
    more_tokens: 8_109,
  },
  {
    id: "memory_files",
    name: "Memory files",
    tokens: 9_400,
    items: [
      { name: "CLAUDE.md", tokens: 4_100, title: "/tmp/test-turu/CLAUDE.md" },
      { name: "MEMORY.md", tokens: 3_300, title: "~/.claude/projects/test-turu/memory/MEMORY.md" },
      { name: "CLAUDE.md", tokens: 2_000, title: "~/.claude/CLAUDE.md" },
    ],
  },
];

/** the reading of a turn whose last request held `used` of `window` tokens */
export function mockBreakdown(used: number, window: number, autoCompact = false): ContextBreakdown {
  // a small session fits none of the big lists
  const fixed = used > 100_000 ? PARTS : PARTS.filter((p) => p.id.startsWith("system")).map((p) => ({ ...p, tokens: Math.round(p.tokens / 3) }));
  // (the last answer isn't in it, as with the real CLI)
  const messages = Math.max(0, used - fixed.reduce((n, p) => n + p.tokens, 0) - 600);
  return {
    model: "claude-opus-5-5",
    window,
    parts: [
      {
        id: "messages",
        name: "Messages",
        tokens: messages,
        items: [
          { name: "tool_results", tokens: Math.round(messages * 0.65) },
          { name: "requests", tokens: Math.round(messages * 0.19) },
          { name: "answers", tokens: Math.round(messages * 0.12) },
          { name: "tool_calls", tokens: Math.round(messages * 0.02) },
        ],
      },
      ...fixed,
    ].filter((p) => p.tokens > 0),
    buffer: autoCompact ? 33_000 : 0,
    deferred: 11_600,
  };
}
