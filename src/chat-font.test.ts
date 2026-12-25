// Owner, 2026-10-27: nothing in the chat is written in the code font: tool
// requests and output, error lines, check output, approvals, the handoff note,
// card subtitles. Only what is code to read as code keeps it: fenced code
// blocks in answers (styles.css .code-block), a file's body (Chat.tsx
// EditorBody) and diffs (ChatExtras.tsx DiffView), where indentation matters.
import { describe, expect, it } from "vitest";
import toolResult from "./components/ToolResult.tsx?raw";
import agentCard from "./components/AgentCard.tsx?raw";
import deployCard from "./components/DeployCard.tsx?raw";
import subagentThread from "./components/SubagentThread.tsx?raw";
import queueCards from "./components/QueueCards.tsx?raw";
import folderTrustCard from "./components/FolderTrustCard.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import extrasSrc from "./components/ChatExtras.tsx?raw";
import checkUi from "./components/CheckUi.tsx?raw";
import backgroundTasks from "./components/BackgroundTasks.tsx?raw";
const count = (src: string) => (src.match(/\bfont-mono\b/g) ?? []).length;

describe("the chat's font", () => {
  it("keeps the code font out of the chat's rows and cards", () => {
    const files = { toolResult, agentCard, deployCard, subagentThread, queueCards, folderTrustCard, backgroundTasks };
    for (const [name, src] of Object.entries(files)) expect(count(src), name).toBe(0);
  });

  it("leaves it only on code shown as code", () => {
    const chat = chatSrc;
    expect(count(chat)).toBe(1);
    expect(chat).toMatch(/function EditorBody[\s\S]*?font-mono/);
    const extras = extrasSrc;
    expect(count(extras)).toBe(1);
    expect(extras).toMatch(/export function DiffView[\s\S]*?font-mono/);
    // CheckUi had one on its command field: every input is on the UI font
    // since 2026-11-27 (owner: a typed model id or command in SF Mono read
    // as another app's)
    expect(count(checkUi)).toBe(0);
  });
});
