import { describe, expect, it } from "vitest";
import { mergeMessages, messagePrompt } from "./lib/session-messages";
import libSrc from "./lib/session-messages.ts?raw";
import chatSrc from "./components/Chat.tsx?raw";
import toolsRs from "../src-tauri/src/renviel_tools.rs?raw";
import type { SessionMessage } from "./api";

const m = (id: string, at: number): SessionMessage => ({ id, from: "a", from_title: "Billing", to: "b", text: "moved to v2", at });

describe("messages between sessions", () => {
  it("are kept once each, oldest first", () => {
    const list = mergeMessages([m("2", 20)], [m("1", 10), m("2", 20)]);
    expect(list.map((x) => x.id)).toEqual(["1", "2"]);
  });

  it("go to the agent with where they came from", () => {
    expect(messagePrompt(m("1", 1))).toBe('A message from the Renviel session "Billing" (another agent working for the person):\n\nmoved to v2');
  });

  it("are never sent by themselves: only the card's buttons send", () => {
    expect(libSrc).not.toMatch(/sendMessage|send_message/);
    expect(chatSrc).toContain("<SessionMessageCard");
    // the tool says nothing was sent, and read-only turns don't get it
    expect(toolsRs).toContain("nothing was sent yet");
    expect(toolsRs).toContain('if read_only && name == "session_message"');
  });
});
