// Pictures for agents (image_gen.rs): who is offered on the card, what it says
// before a picture is spent, and the rules the backend states.
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMPORT_NEVER } from "./lib/settings-import";
import { firstMaker, isPictureCall, madeWith, makerName, makerNote, parseImageAsk, rememberMaker, type ImageMaker } from "./lib/image-gen";
import { liveImages } from "./lib/agent-images";
import { imageGenSize } from "./components/ImageGenCard";
import { imagegen } from "./locales/imagegen";
import rust from "../src-tauri/src/image_gen.rs?raw";
import main from "../src-tauri/src/main.rs?raw";
import tools from "../src-tauri/src/renviel_tools.rs?raw";
import card from "./components/ImageAskCard.tsx?raw";
import chat from "./components/Chat.tsx?raw";
import app from "./App.tsx?raw";

const A: ImageMaker = { id: "a", provider: "codex", label: "Work", account_hint: "me@work.dev" };
const B: ImageMaker = { id: "b", provider: "antigravity", label: "Personal", account_hint: null };
const KEY: ImageMaker = { id: "k", provider: "codex", label: "API", account_hint: "key", why: "apikey" };

afterEach(() => vi.unstubAllGlobals());
function storage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
}

describe("the card's accounts", () => {
  it("reads the backend's list and survives a broken one", () => {
    const body = JSON.stringify({ size: "portrait", count: 2, cap: 10, last: "b", accounts: [A, B, null, { id: 3 }] });
    expect(parseImageAsk(body)).toEqual({ size: "portrait", count: 2, cap: 10, last: "b", accounts: [A, B] });
    for (const bad of [null, "", "{", "null", "[]"]) expect(parseImageAsk(bad).accounts).toEqual([]);
  });

  it("comes with the last used account picked, never one that can't", () => {
    storage();
    expect(firstMaker([KEY, A, B])).toBe("a");
    expect(firstMaker([KEY, A, B], "b")).toBe("b");
    expect(firstMaker([KEY, A, B], "k")).toBe("a");
    rememberMaker("b");
    expect(firstMaker([KEY, A, B], "a")).toBe("b");
    expect(firstMaker([KEY, A, { ...B, why: "limit" }])).toBe("a");
    expect(firstMaker([KEY])).toBeNull();
    expect(firstMaker([])).toBeNull();
  });

  it("says what each one spends, or why it can't be picked", () => {
    expect(imagegen.en[makerNote(A)]).toBe("Uses your ChatGPT plan's Codex limits.");
    expect(imagegen.en[makerNote(B)]).toBe("Uses your Antigravity plan's picture limit.");
    for (const why of ["apikey", "limit", "missing"] as const) expect(imagegen.en[makerNote({ ...A, why })]).toBeTruthy();
    expect(makerName(A, [A, B])).toBe("Work · me@work.dev");
  });
});

describe("the chat's row", () => {
  it("knows the tool under every CLI's name for it", () => {
    for (const n of ["mcp__renviel__image_generate", "renviel_image_generate", "renviel.image_generate", "image_generate"]) expect(isPictureCall(n)).toBe(true);
    for (const n of ["image_generation", "image_generate_x", "Bash"]) expect(isPictureCall(n)).toBe(false);
  });
  it("shows a made picture larger than one the agent only read", () => {
    const img = { path: `/Users/me/.renviel/attachments/agent-images/s1/${"a".repeat(64)}.png`, mime: "image/png" };
    const row = (name: string) => liveImages([{ type: "tool", name, detail: "", images: [img] } as never])[0].made;
    for (const n of ["mcp__renviel__image_generate", "image_generation", "generate_image"]) expect(row(n)).toBe(true);
    for (const n of ["view_image", "Read", "mcp__renviel__browser_screenshot"]) expect(row(n)).toBeUndefined();
  });
  it("names the account that made it, from the backend's own sentence", () => {
    expect(rust).toContain('"Made {n} picture{} with \\"{}\\". The person already sees');
    expect(madeWith('Made 1 picture with "Work". The person already sees it')).toBe("Work");
    expect(madeWith('Made 3 pictures with "Personal". The')).toBe("Personal");
    expect(madeWith("no")).toBeNull();
  });
  it("takes the shape from the call", () => {
    expect(imageGenSize('{"prompt":"x","size":"portrait"}')).toBe("portrait");
    expect(imageGenSize("not json")).toBe("square");
  });
});

describe("the rules", () => {
  it("is never switched on or pointed at an account by an imported file", () => {
    expect(IMPORT_NEVER).toContain("image_gen");
  });

  it("asks in the chat like any other card, in every window", () => {
    expect(main).toContain("cards.extend(image_gen::pending_cards(session_id));");
    expect(main).toContain("if image_gen::is_card(&approval_id) {");
    expect(chat).toContain('e.kind === "image" ? (');
    expect(chat).toContain("onCreate={(p) => api.imageGenAnswer(session.id, e.id, p)}");
    expect(app).not.toContain("ImageGenAsk");
  });

  it("keeps the card's size: the accounts open over the page, and their Esc isn't the card's", () => {
    expect(card).toContain("<DropdownMenuContent");
    expect(card).toContain("ev.currentTarget.contains(ev.target as Node)");
    // no button takes the focus, so a stray Enter creates nothing
    expect(card).not.toContain("autoFocus");
    // the description is what leaves for the service: cut to two lines, never hidden
    expect(card).toContain('t(all ? "img.ask.less" : "img.ask.all")');
  });

  it("offers nothing on a read-only turn, and stops with the turn", () => {
    expect(rust).toContain("if read_only || !settings().is_some_and(|s| on(&s)) {");
    expect(chat).toContain("props.pictures && toolsReach && !isReadOnlyPerm(provider, props.permMode)");
    expect(tools).toContain("crate::image_gen::end_turn(session);");
    // an API-key Codex login would bill each picture: always refused, and there
    // is no API-key way of Renviel's own (owner, 2026-10-26)
    expect(rust).toContain('crate::auth_kind(p).as_deref() == Some("apikey")');
    expect(rust).not.toContain("api.openai.com");
    expect(rust).not.toContain("keyring");
  });

  it("gives the tools time for a question and a picture", () => {
    expect(tools).toContain('cmd.env("MCP_TOOL_TIMEOUT", TOOL_TIMEOUT_MS.to_string())');
    expect(tools).toContain("tool_timeout_sec");
  });
});
