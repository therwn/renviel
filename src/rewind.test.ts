import { describe, expect, it } from "vitest";
import panelsSrc from "./components/SessionPanels.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import dialogSrc from "./components/RewindDialog.tsx?raw";
import type { ChatMsg } from "./api";
import { latestPoint, planFileName, planMarkdown, rewindErrorKey, rewindPoints } from "./lib/rewind";
import { rewind } from "./locales/rewind";

const msg = (role: ChatMsg["role"], text: string, ts = 1): ChatMsg => ({ role, kind: "text", text, ts }) as ChatMsg;

describe("rewind points", () => {
  const msgs = [msg("user", "\n  first line\nsecond"), msg("agent", "ok"), msg("tool", "npm test"), msg("user", "again", 5), msg("agent", "done")];
  it("lists each request with its first line", () => {
    expect(rewindPoints(msgs)).toEqual([
      { index: 0, text: "first line", ts: 1 },
      { index: 3, text: "again", ts: 5 },
    ]);
    expect(latestPoint(msgs)).toBe(3);
    expect(latestPoint([msg("agent", "x")])).toBeNull();
  });
  it("names the backend's refusals", () => {
    expect(rewindErrorKey("rewind:changed")).toBe("rewind.err.changed");
    expect(rewindErrorKey("Error: rewind:not-a-request")).toBe("rewind.err.request");
    expect(rewindErrorKey("wait for the running turn to finish")).toBe("rewind.err.busy");
    expect(rewindErrorKey("merge:nothing")).toBe("merge.err.nothing");
    expect(rewindErrorKey("merge:no-parent")).toBe("merge.err.parent");
    expect(rewindErrorKey("git failed")).toBeNull();
    for (const k of ["rewind.err.changed", "rewind.err.request", "rewind.err.busy", "merge.err.nothing", "merge.err.parent"]) {
      expect(rewind.en).toHaveProperty(k);
      expect(rewind.tr).toHaveProperty(k);
    }
  });
});

describe("a plan saved as Markdown", () => {
  it("is a checklist under the session's title", () => {
    const md = planMarkdown(
      [
        { text: "Read  the\nmiddleware", status: "completed" },
        { text: "Add tests", status: "pending", blocked: true },
      ],
      "Refactor auth",
    );
    expect(md).toBe("# Refactor auth\n\n- [x] Read the middleware\n- [ ] Add tests (blocked)\n");
    expect(planFileName("Şifre: sıfırlama / akışı")).toBe("şifre-sıfırlama-akışı-plan.md");
    expect(planFileName("///")).toBe("plan-plan.md");
  });
});

describe("rewind wiring", () => {
  it("is offered in History, a request's menu and /rewind, and sends nothing", () => {
    expect(panelsSrc).toContain("<RewindDialog");
    const chat = chatSrc;
    expect(chat).toContain("<RewindDialog");
    expect(chat).toMatch(/name: "rewind"/);
    const dialog = dialogSrc;
    // the cut request goes into the draft; the dialog never sends
    expect(dialog).toContain("addToDraft(");
    expect(dialog).not.toMatch(/sendMessage|onSend\(/);
  });
  it("opens a plan's new session with its draft saved first and nothing sent", () => {
    const at = chatSrc.indexOf("rewindApi.seedFromPlan(");
    expect(at).toBeGreaterThan(0);
    const body = chatSrc.slice(at, at + 600);
    expect(body.indexOf('saveDraft(s.id, tt("plan.draft")')).toBeGreaterThan(0);
    expect(body.indexOf('saveDraft(s.id')).toBeLessThan(body.indexOf("onSeedRef.current?.(s)"));
    expect(body).not.toMatch(/onSend|sendTo/);
  });
  it("carries a fork back into its source's draft, then opens it", () => {
    const at = chatSrc.indexOf("rewindApi.mergeBackNote(");
    expect(at).toBeGreaterThan(0);
    const body = chatSrc.slice(at, at + 300);
    expect(body.indexOf("addToDraft(r.parent, r.note)")).toBeGreaterThan(0);
    expect(body.indexOf("addToDraft(r.parent")).toBeLessThan(body.indexOf("onOpenSession?.(r.parent)"));
    expect(chatSrc).toContain("data-merge-back");
  });
  it("offers carrying back only where the note reaches the main window's draft", () => {
    // a session window saves drafts under its own scope: the button stays out of it
    expect(chatSrc).toContain('const canCarryBack = !(props.windowing?.kind === "satellite" && !props.windowing.split);');
    const button = chatSrc.indexOf("data-merge-back");
    const guard = chatSrc.lastIndexOf("canCarryBack && props.forkSourceTitle != null", button);
    expect(guard).toBeGreaterThan(0);
    expect(button - guard).toBeLessThan(400);
  });
  it("names edits between the rewound turns in the dialog", () => {
    expect(dialogSrc).toContain("data-rewind-between");
    expect(rewind.en["rewind.between"]).toContain("{files}");
    expect(rewind.tr["rewind.between"]).toContain("{files}");
  });
  it("has no em dash in its copy", () => {
    for (const v of [...Object.values(rewind.en), ...Object.values(rewind.tr)]) expect(v).not.toContain("—");
  });
});
