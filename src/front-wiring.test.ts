import { describe, expect, it } from "vitest";
import app from "./App.tsx?raw";
import sessionPanels from "./components/SessionPanels.tsx?raw";

// Front-end fixes, each pinned where it was fixed. Behaviour lives in the lib/ helpers' own tests; these
// check the wiring in the components.

const fn = (src: string, start: string, len = 2400) => {
  const i = src.indexOf(start);
  expect(i, start).toBeGreaterThan(-1);
  return src.slice(i, i + len);
};

describe("a session put on screen closes every page", () => {
  it("showSession closes Customize, a comparison and the scheduled tasks page", () => {
    const body = fn(app, "const showSession = useCallback(", 1000);
    expect(body).toContain("if (s) closePages();");
    expect(body).not.toContain("if (s) setScheduledOpen(false);");
    const pages = fn(app, "const closePages = useCallback(", 300);
    for (const set of ["setCustomize(null)", "setCompareView(null)", "setScheduledOpen(false)"]) expect(pages).toContain(set);
  });
});

describe("deleting a pane's session closes the pane", () => {
  it("removeSession and Delete all clear the split", () => {
    const remove = fn(app, "const removeSession = useCallback(", 2000);
    // lib/split-panes.ts: the pane and ⌘D's memory (split-panes.test.ts runs it)
    expect(remove).toContain("paneStore.forget(id);");
    const clear = fn(app, "onClearSessions={async () => {", 2000);
    expect(clear).toContain("paneStore.reset();");
  });
});

describe("an input method's Enter picks a candidate, it does not send", () => {
  it("composing() sees every way WebKit and Chromium report it", async () => {
    const { composing, enterKey } = await import("./lib/ime");
    expect(composing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(composing({ keyCode: 229 })).toBe(true);
    expect(composing({ isComposing: true })).toBe(true);
    expect(composing({ nativeEvent: { isComposing: false, keyCode: 13 }, keyCode: 13 })).toBe(false);
    expect(enterKey({ key: "Enter", keyCode: 229 })).toBe(false);
    expect(enterKey({ key: "Enter", keyCode: 13 })).toBe(true);
    expect(enterKey({ key: "a" })).toBe(false);
  });

  it("the fields that send, save or answer on Enter use it", () => {
    const files = import.meta.glob("./components/{QuestionCard,Chat,Sidebar,SettingsModal,EndpointDialog,ProviderMultiSelect,LoginScreen,Welcome,SourceControl}.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files)).toHaveLength(9);
    for (const [path, src] of Object.entries(files)) {
      expect(src, path).toContain('from "@/lib/ime"');
      // a text field's bare Enter check is gone (lists and tree rows keep theirs)
      expect(src, path).not.toMatch(/onKeyDown=\{\(e\) => e\.key === "Enter" &&/);
    }
    expect(files["./components/QuestionCard.tsx"]).toContain("if (enterKey(ev) && answers && !busy)");
    expect(files["./components/Chat.tsx"]).toContain("if (enterKey(e)) commitRename();");
    // nor does the Enter still held from opening the box commit or publish
    const foot = files["./components/SourceControl.tsx"];
    expect(foot).toContain("if (!e.repeat && !running && !busy && !staging && !choosing && msg) commit();");
    expect(foot).toContain("if (enterKey(e) && !e.repeat && !busy && !dirty) openPr();");
    // a commit and a push show their own answer, not the old step until the next read
    expect(foot.match(/if \(!now\) return;[\s\S]{0,200}?onWrite\(now\);/g)).toHaveLength(2);
    // what the panel's rows staged is the foot's at once, and a read from before it is thrown away
    expect(sessionPanels).toMatch(/setGit\(i\);\s+setWritten\(i\);/);
    expect(foot).toMatch(/while \(w !== wrote\.current\);\s+take\(i, true\);/);
    expect(foot).toContain("disabled={running || !!busy || staging || choosing || !msg}");
    // and the second half of a double click, which lands on the box's button
    for (const press of ["once(commit)", "once(openPr)", "once(main ? main.run : next!.run)", "once(STEP[offer].run)"]) expect(foot).toContain(`{...${press}}`);
    // which mustn't take the focus from the field either (Chromium: on mousedown)
    expect(foot).toMatch(/const once = [\s\S]{0,400}onMouseDown: [\s\S]{0,60}if \(e\.detail > 1\) e\.preventDefault\(\);/);
    expect(files["./components/Sidebar.tsx"]).toContain("if (enterKey(e)) onEditDone(true);");
  });
});

describe("the rewind dialog belongs to the session it opened on", () => {
  it("closes when another session is swapped in", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default as string;
    expect(chat).toContain("useEffect(() => setRewindAt(null), [session.id]);");
  });
});

describe("stored values are checked before use", () => {
  it("loadDraft survives a stored null, string or old shape", async () => {
    const { loadDraft, saveDraft } = await import("./lib/drafts");
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; } };
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });
    try {
      for (const raw of ["null", '"hi"', "[1,2]", '{"text":5,"attachments":"x"}']) {
        store.set("renviel-draft:s1", raw);
        expect(loadDraft("s1")).toEqual({ text: "", attachments: [] });
      }
      store.set("renviel-draft:s1", '{"text":"hey","attachments":["/a",3]}');
      expect(loadDraft("s1")).toEqual({ text: "hey", attachments: ["/a"] });
      saveDraft("s2", "x", ["/b"]);
      expect(loadDraft("s2")).toEqual({ text: "x", attachments: ["/b"] });

      const { forgetProfile, pruneProfiles, saveProfile } = await import("./lib/browser-profile");
      saveProfile("s1", "temp");
      saveProfile("s2", "temp");
      saveProfile("s3", "temp");
      forgetProfile("s1");
      expect(store.has("renviel-browser-profile:s1")).toBe(false);
      pruneProfiles(["s2"]);
      expect(store.has("renviel-browser-profile:s2")).toBe(true);
      expect(store.has("renviel-browser-profile:s3")).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: prev, configurable: true });
    }
  });

  it("App checks its stored lists and forgets a deleted session's browser profile", () => {
    expect(app).toContain("if (Array.isArray(v)) warned = v.filter");
    expect(app).toContain('if (v && typeof v === "object" && !Array.isArray(v))');
    expect(fn(app, "const removeSession = useCallback(", 2000)).toContain("forgetProfile(id);");
    expect(fn(app, "onClearSessions={async () => {", 2000)).toContain("forgetProfile(id);");
    expect(app).toContain("pruneProfiles(list.map((x) => x.id));");
  });

  it("drafts and profiles stay while a session file couldn't be read", () => {
    const refresh = fn(app, "const refreshSessions = useCallback(", 900);
    const stop = refresh.indexOf("if (n.unread.length) return;");
    expect(stop).toBeGreaterThan(-1);
    expect(refresh.indexOf("pruneDrafts(")).toBeGreaterThan(stop);
    expect(refresh.indexOf("pruneProfiles(")).toBeGreaterThan(stop);
  });
});

describe("a second opinion after a limit or an error keeps their cards", () => {
  it("the chat reads past second-opinion rows", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default as string;
    expect(chat).toContain("const lastMsg = useMemo(() => endsInUsageLimit(msgs), [msgs]);");
    expect(chat).toContain("const hasUsageLimit = !running && !!lastMsg;");
    expect(chat).toContain('m.kind === "error" && i === lastRealIdx,');
  });

  it("endsInUsageLimit passes second opinions", async () => {
    const { endsInUsageLimit } = await import("./lib/resume");
    const limit = { role: "system", kind: "usagelimit", text: "limit", ts: 1 } as const;
    const second = { role: "agent", kind: "second", text: "x", ts: 2 } as const;
    expect(endsInUsageLimit([limit, second] as never)).toBe(limit);
    expect(endsInUsageLimit([limit, second, { role: "user", kind: "text", text: "hi", ts: 3 }] as never)).toBeNull();
  });
});

describe("the last request is never a steered row", () => {
  const rows = [
    { role: "user", kind: "text", text: "do the thing", ts: 10 },
    { role: "tool", kind: "text", text: "ls", ts: 11 },
    { role: "user", kind: "steered", text: "also tests", ts: 12 },
    { role: "system", kind: "error", text: "boom", ts: 13 },
  ];
  it("lastRequestIndex, lastUserRequest and lastUserIndex pass it", async () => {
    const { lastRequestIndex } = await import("./lib/requests");
    const { lastUserRequest } = await import("./lib/resume");
    const { lastUserIndex } = await import("./lib/session-window");
    expect(lastRequestIndex(rows as never)).toBe(0);
    expect(lastUserRequest(rows as never)).toEqual({ index: 0, text: "do the thing", attachments: [] });
    expect(lastUserIndex(rows as never)).toBe(0);
    expect(lastRequestIndex([] as never)).toBe(-1);
  });

  it("Retry and the switch-and-resend use it", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default as string;
    expect(fn(chat, "const retryLast = useCallback(", 300)).toContain("lastRequestIndex(msgsRef.current)");
    expect(fn(app, "const switchAndResend = useCallback(", 600)).toContain("lastRequestIndex(a.messages)");
  });
});

describe("a refused message never disappears", () => {
  it("refusedToStash takes it when the box has new text", async () => {
    const { composerRestore, refusedToStash } = await import("./lib/send-restore");
    const refused = { text: "fix the bug", attachments: ["/a.png"] };
    const empty = { text: "", attachments: [] };
    const typed = { text: "something else", attachments: [] };
    expect(composerRestore(empty, refused)).toEqual(refused);
    expect(refusedToStash(empty, refused)).toBeNull();
    expect(composerRestore(typed, refused)).toBeNull();
    expect(refusedToStash(typed, refused)).toEqual(refused);
    // "see attached" is not the person's own text
    expect(refusedToStash(typed, { text: "see attached", attachments: ["/a.png"] }, "see attached")).toEqual({ text: "", attachments: ["/a.png"] });
    expect(refusedToStash(typed, { text: " ", attachments: [] })).toBeNull();
  });

  it("the composer stashes it and says so", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default as string;
    const send = fn(chat, "const sendNow = (text: string, atts: string[]) => {", 2200);
    expect(send).toContain("refusedToStash(now, refused, placeholder)");
    expect(send).toContain('toast.info(t("composer.refusedStashed"))');
    expect(send).toContain("else setAside(st);");
    expect(send).toContain("if (!back) return setAside(now);");
  });
});

describe("the session window's switch-and-resend keeps the files", () => {
  it("puts the request back with its attachments", async () => {
    const host = (await import("./lib/session-window-host.ts?raw")).default as string;
    expect(host).toContain("addToDraft(this.sid, last.text, last.attachments ?? []);");
    expect(host).not.toMatch(/addToDraft\(this\.sid, last\.text\);/);
  });
});

describe("files added while another session comes up stay with theirs", () => {
  it("addAttachments takes the session they were added on", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default as string;
    const add = fn(chat, "const addAttachments = async (paths: string[], sid = sessionIdRef.current) => {", 500);
    expect(add).toContain('if (sessionIdRef.current !== sid) return void addToDraft(sid, "", out);');
    expect(fn(chat, "const onPaste = async (e: React.ClipboardEvent) => {", 900)).toContain("void addAttachments([await keepPasted(f)], sid);");
  });
});

describe("an 'already running' refusal leaves the turn running", () => {
  it("sendTo keeps the mark, and the queue waits instead of holding as failed", () => {
    const send = fn(app, "const sendTo = useCallback(", 6000);
    expect(send).toContain("if (!sent && !busy) markRunning(sid, false);");
    expect(send).toContain("const busy = isBusyRefusal(e);");
    const queue = fn(app, "const dispatching = useRef(new Set<string>());", 2400);
    expect(queue).toContain("if (runningRef.current.has(sid)) return changeQueue(sid, (list) => putBack(list, next));");
    expect(queue.indexOf("runningRef.current.has(sid)) return changeQueue")).toBeLessThan(queue.indexOf('setQueuePaused(sid, "failed")'));
  });
});

describe("the goal loop starts with the person's own request, in the right session", () => {
  it("App's send skips /compact and \"Suggest notes\" and takes the chat's own session", () => {
    const send = fn(app, "const send = useCallback(", 1400);
    // goalSeesSend (lib/suggest-notes.ts): false for /compact and the notes prompt
    expect(send).toContain("const request = goalSeesSend(text);");
    expect(send).toContain("if (request) goalRef.current?.personSends(id);");
    expect(send).toContain("const id = sid ?? activeRef.current?.id;");
    expect(app).toContain("onSend={(text, atts, idx, perm) => send(text, atts, idx, perm, active.id)}");
  });

  it("queueing and steering never start an armed loop; the dispatcher's send does", () => {
    expect(fn(app, "onQueue={(text, atts) => {", 300)).toContain("goalRef.current?.personQueues(active.id);");
    expect(fn(app, "onSteerText={", 500)).toContain("goalRef.current?.personQueues(sid);");
    const queue = fn(app, "const dispatching = useRef(new Set<string>());", 2400);
    expect(queue.indexOf("goalRef.current?.personSends(sid);")).toBeGreaterThan(-1);
    expect(queue.indexOf("goalRef.current?.personSends(sid);")).toBeLessThan(queue.indexOf("void sendTo(sid, next.text, next.attachments)"));
    expect(queue).toContain("goalRef.current?.sendFailed(sid);");
  });
});

describe("the panes' saves reach the list", () => {
  it("useSessionWindows hears the panes' sessions and App patches its row", async () => {
    const hook = (await import("./lib/use-session-windows.ts?raw")).default as string;
    expect(hook).toContain("if (!idsRef.current.has(sid) && !besideRef.current?.().includes(sid)) return;");
    const use = fn(app, "const windowed = useSessionWindows(", 700);
    expect(use).toContain("paneStore.get");
    expect(use).toContain("patchSession(list, sum)");
    expect(use).not.toMatch(/else void refreshSessions\(\);\n/);
  });
});

describe("the panes' sessions are on screen", () => {
  it("the attention layer and the approval toast count them", async () => {
    const att = (await import("./hooks/useAttention.ts?raw")).default as string;
    expect(att).toContain("(activeRef.current?.id === sid || !!beside?.current.includes(sid))");
    expect(att.match(/looking\(activeRef, coveredRef, sid, besideRef\)/g)).toHaveLength(2);
    expect(att).toContain("for (const beside of besideRef?.current ?? []) if (beside !== id) markSeen(beside);");
    // only the panes drawn: one waiting for room is not on screen
    expect(app).toContain("besideShownRef.current = shownPanes;");
    expect(app).toContain("besideRef: besideShownRef,");
    expect(app).toContain("const away = chatHiddenRef.current || (activeRef.current?.id !== session_id && !besideShownRef.current.includes(session_id));");
  });
});

describe("two wake-ups at once resume a session once", () => {
  it("every due session is taken before the first await", () => {
    const tick = fn(app, "const resumeTick = useCallback(async () => {", 1400);
    const take = tick.indexOf("for (const s0 of due) resumeBusy.current.add(s0.id);");
    expect(take).toBeGreaterThan(-1);
    expect(take).toBeLessThan(tick.indexOf("await api.automationRuns()"));
  });
});

describe("raw backend codes reach the person in words", () => {
  it("codeText and deviceErrorText know them", async () => {
    const { codeText } = await import("./lib/backend-codes");
    const { deviceErrorText } = await import("./lib/devices");
    for (const c of ["fast:unsupported", "memory:gone", "memory:key"]) expect(codeText(c), c).not.toContain(":");
    expect(codeText("Error: something else")).toBe("something else");
    for (const c of ["device:unknown", "device:no-screen", "device:ios-mac"]) expect(deviceErrorText(c), c).not.toMatch(/^device:/);
  });

  it("the toasts that showed them use it", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default as string;
    const ov = (await import("./components/OverviewPanel.tsx?raw")).default as string;
    const mem = (await import("./components/MemorySettings.tsx?raw")).default as string;
    expect(fn(chat, ".setSessionFast(session.id, on)", 200)).toContain("toast.error(codeText(e))");
    expect(ov.match(/codeText\(e\)/g)).toHaveLength(2);
    expect(mem).toContain("toast.error(codeText(e));");
  });
});

describe("on macOS a shortcut is ⌘, never Ctrl", () => {
  it("isMod: ⌘ alone on macOS, Ctrl or ⊞ on Windows", async () => {
    const { isMod } = await import("./lib/platform");
    expect(isMod({ metaKey: true, ctrlKey: false }, true)).toBe(true);
    expect(isMod({ metaKey: false, ctrlKey: true }, true)).toBe(false);
    expect(isMod({ metaKey: true, ctrlKey: true }, true)).toBe(false);
    expect(isMod({ metaKey: false, ctrlKey: true }, false)).toBe(true);
  });

  it("isLetterKey: the letter typed, or its key on a layout without Latin letters", async () => {
    const { isLetterKey } = await import("./lib/platform");
    expect(isLetterKey({ key: "D", code: "KeyD" }, "d")).toBe(true);
    expect(isLetterKey({ key: "d", code: "KeyH" }, "d")).toBe(true); // Dvorak
    expect(isLetterKey({ key: "в", code: "KeyD" }, "d")).toBe(true); // Russian
    expect(isLetterKey({ key: "ü", code: "KeyD" }, "d")).toBe(false); // a Latin letter is itself
    expect(isLetterKey({ key: "e", code: "KeyD" }, "d")).toBe(false);
    expect(isLetterKey({ key: ".", code: "KeyD" }, "d")).toBe(false);
    expect(isLetterKey({ key: "Process", code: "KeyD" }, "d")).toBe(false);
  });

  it("no keyboard handler takes metaKey || ctrlKey any more (clicks may)", () => {
    const files = import.meta.glob(["./**/*.tsx", "./**/*.ts", "!./**/*.test.ts", "!./dev/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    for (const [path, src] of Object.entries(files)) {
      for (const line of src.split("\n")) {
        if (!/metaKey \|\| e\w*\.ctrlKey|ctrlKey \|\| e\w*\.metaKey/.test(line) || path.endsWith("lib/platform.ts")) continue;
        // a modifier-click opens a link outside: not a key binding
        expect(/onClick|href|onOpenOutside|button/.test(line), `${path}: ${line.trim()}`).toBe(true);
      }
    }
  });
});
