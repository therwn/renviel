// Browser-mock side of rewind.rs and merge_back.rs: a session with three turns
// and a plan, a fork of it, and the four commands. `?demo` / `?usage` seed
// the two sessions; `?rewind=since` marks a file as edited after the last turn.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Msg = Record<string, any>;
type Sess = Record<string, any>;

const ROOT = "/tmp/rewind-demo";

export function rewindDemo(base: Sess, t0: number, who: (id: string) => { provider: string; label: string }): Sess[] {
  const p = who("p2");
  const reply = (text: string, ts: number, files: Msg[]) => ({
    role: "agent", kind: "text", text, ts, provider: p.provider, profile_label: p.label,
    turn: { duration_ms: 38_000, steps: 3, tokens_in: 21_000, tokens_out: 900, workdir: ROOT, pre: "a", post: "b", files },
  });
  const user = (text: string, ts: number) => ({ role: "user", kind: "text", text, ts });
  const plan = (ts: number) => ({
    role: "plan", kind: "plan", text: "1/4", ts,
    detail: JSON.stringify([
      { text: "Add the settings route", status: "completed" },
      { text: "Store the theme per user", status: "in_progress" },
      { text: "Write the migration", status: "pending" },
      { text: "Cover it with tests", status: "pending" },
    ]),
  });
  const messages = [
    user("Add a settings page with a theme switch", t0 - 3000),
    reply("Added the settings page and its route.", t0 - 2950, [
      { path: "src/pages/settings.tsx", status: "A", added: 80, removed: 0 },
      { path: "src/routes.ts", status: "M", added: 2, removed: 0 },
    ]),
    user("Save the theme per user", t0 - 2800),
    plan(t0 - 2790),
    reply("The theme is saved on the user record. Next: the migration.", t0 - 2700, [
      { path: "src/db/user.ts", status: "M", added: 12, removed: 3 },
      { path: "src/pages/settings.tsx", status: "M", added: 6, removed: 2 },
    ]),
    user("Now switch the whole app to the new theme tokens", t0 - 2500),
    reply("Switched every component to the new tokens.", t0 - 2400, [
      { path: "src/styles.css", status: "M", added: 120, removed: 96 },
      { path: "src/theme.ts", status: "A", added: 40, removed: 0 },
      { path: "src/old-theme.ts", status: "D", added: 0, removed: 33 },
    ]),
  ];
  const rw1 = {
    ...structuredClone(base),
    id: "rw1",
    title: "Settings page with a theme switch",
    profile_id: "p2",
    workdir: ROOT,
    worktree: null,
    extra_dirs: [],
    cli_session_id: "rw-thread",
    last_model: null,
    messages,
    created_at: t0 - 3000,
    updated_at: t0 - 2400,
  };
  const rw2 = {
    ...structuredClone(rw1),
    id: "rw2",
    title: "Settings page with a theme switch ⑂",
    forked_from: "rw1",
    cli_session_id: "rw-fork-thread",
    messages: [
      ...structuredClone(messages.slice(0, 2)),
      user("Try a dropdown instead of the switch", t0 - 2000),
      { role: "tool", kind: "command", text: "npm test -- settings", ts: t0 - 1990, tool: { ok: true, exit_code: 0 } },
      reply("The theme is now a dropdown with three options. Tests pass.", t0 - 1950, [
        { path: "src/pages/settings.tsx", status: "M", added: 18, removed: 9 },
      ]),
    ],
    created_at: t0 - 2100,
    updated_at: t0 - 1950,
  };
  return [rw1, rw2];
}

function laterFiles(s: Sess, index: number) {
  const files = new Map<string, Msg>();
  let turns = 0;
  (s.messages as Msg[]).forEach((m, i) => {
    if (i < index || !m.turn || m.turn.reverted || m.kind === "second") return;
    turns++;
    for (const f of m.turn.files ?? []) {
      const prev = files.get(f.path);
      if (prev?.status === "A" && f.status === "D") files.delete(f.path);
      else files.set(f.path, { ...f, status: prev?.status === "A" ? "A" : f.status });
    }
  });
  return { files: [...files.values()], turns };
}

/** The four commands; undefined = not one of them. */
export function mockRewind(cmd: string, a: Record<string, any>, byId: (id: string) => Sess, sessions: Sess[]): unknown {
  switch (cmd) {
    case "rewind_preview": {
      const s = byId(a.sessionId);
      if (s.messages[a.index]?.role !== "user") throw "rewind:not-a-request";
      const { files, turns } = laterFiles(s, a.index);
      // ?rewind=since: the first file was edited after the last turn and the
      // last one between two of the turns
      const warn = new URLSearchParams(location.search).get("rewind") === "since";
      const since = warn && files[0] ? [files[0].path] : [];
      const between = warn && turns > 1 && files.length > 1 ? [files[files.length - 1].path] : [];
      return {
        folders: files.length ? [{ workdir: s.workdir, files, total: files.length, changed_since: since, between }] : [],
        turns,
        elsewhere: 0,
        untracked: 0,
      };
    }
    case "rewind_session": {
      const s = byId(a.sessionId);
      if (s.messages.length !== a.seen) throw "rewind:changed";
      const req = s.messages[a.index];
      if (req?.role !== "user") throw "rewind:not-a-request";
      if (a.mode !== "conversation") {
        const { files } = laterFiles(s, a.index);
        (s.messages as Msg[]).forEach((m, i) => {
          if (i >= a.index && m.turn) m.turn.reverted = true;
        });
        if (files.length && a.mode === "code") s.pending_note = `Note: the user rewound the code (${files.map((f) => f.path).join(", ")}).`;
      }
      if (a.mode === "code") return { session: structuredClone(s) };
      s.messages = s.messages.slice(0, a.index);
      s.cli_session_id = null;
      return { session: structuredClone(s), request: { text: req.text, attachments: req.attachments ?? [] } };
    }
    case "seed_session_from": {
      const s = byId(a.sessionId);
      const row = s.messages[a.index];
      if (row?.role !== "plan") throw "this message holds no plan";
      const items = JSON.parse(row.detail ?? "[]") as { text: string }[];
      const fresh = {
        ...structuredClone(s),
        id: `plan-${Date.now()}`,
        title: `Plan: ${s.title}`,
        messages: [],
        cli_session_id: null,
        forked_from: null,
        handoffs: [],
        seed_context: `[Plan] Implement this plan:\n${items.map((i, k) => `${k + 1}. ${i.text}`).join("\n")}`,
        created_at: Math.floor(Date.now() / 1000),
        updated_at: Math.floor(Date.now() / 1000),
      };
      sessions.unshift(fresh);
      return structuredClone(fresh);
    }
    case "merge_back_note": {
      const f = byId(a.forkId);
      const parent = sessions.find((x) => x.id === f.forked_from);
      if (!parent) throw "merge:no-parent";
      let k = 0;
      while (k < f.messages.length && k < parent.messages.length && f.messages[k].ts === parent.messages[k].ts && f.messages[k].text === parent.messages[k].text) k++;
      const rest = (f.messages as Msg[]).slice(k);
      if (!rest.some((m) => m.role === "user")) throw "merge:nothing";
      const reqs = rest.filter((m) => m.role === "user").map((m) => `- ${m.text}`);
      const last = [...rest].reverse().find((m) => m.role === "agent");
      return {
        parent: parent.id,
        note: [
          `[From a fork] A fork of this conversation ("${f.title}") did more work. What happened there:`,
          "Requests in the fork:",
          ...reqs,
          last ? `Its last reply: ${last.text}` : "",
          "Check the files before relying on it.",
        ].filter(Boolean).join("\n"),
      };
    }
  }
  return undefined;
}
