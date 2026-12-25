#!/usr/bin/env node
// A large, made-up Renviel data folder for measuring:
// many sessions with long transcripts, written in the shape store.rs reads,
// into a throwaway HOME. Nothing real is read or touched.
//
//   node scripts/big-store.mjs --home /tmp/rv-big [--sessions 300] [--mb 150] [--seed 1]
//
// Then point a measurement at it, e.g.
//   RENVIEL_BIG_HOME=/tmp/rv-big cargo test --release --manifest-path src-tauri/Cargo.toml bench_big_store -- --ignored --nocapture
// or start the debug app with HOME=/tmp/rv-big (no account: nothing is sent).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const home = arg("home");
if (!home) {
  console.error("usage: node scripts/big-store.mjs --home <throwaway dir> [--sessions 300] [--mb 150] [--seed 1]");
  process.exit(2);
}
const SESSIONS = Number(arg("sessions", 300));
const TARGET = Number(arg("mb", 150)) * 1024 * 1024;
let seed = Number(arg("seed", 1)) >>> 0 || 1;
// a small seeded generator: the same folder every time for the same flags
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

const WORDS = "the a function file test build error fix update refactor module request response cache session account provider turn handoff branch commit diff review agent model token limit stream parse render state store lock queue folder window panel route schema migration index query".split(" ");
const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(" ");
const paragraph = (chars) => {
  let s = "";
  while (s.length < chars) s += sentence(int(6, 16)) + ". ";
  return s.slice(0, chars);
};
const code = (lines) => "```ts\n" + Array.from({ length: lines }, (_, i) => `const v${i} = ${pick(WORDS)}(${int(0, 999)});`).join("\n") + "\n```";

const dir = join(home, ".renviel");
rmSync(join(dir, "sessions"), { recursive: true, force: true });
mkdirSync(join(dir, "sessions"), { recursive: true });
const providers = ["codex", "claude", "opencode", "cursor"];
const profiles = providers.map((p, i) => ({
  id: `big-${p}`,
  label: `${p} ${i + 1}`,
  provider: p,
  home_dir: join(dir, "profiles", `big-${p}`),
  account_hint: `bench-${p}@example.invalid`,
  created_at: Math.floor(Date.now() / 1000),
}));
writeFileSync(join(dir, "profiles.json"), JSON.stringify(profiles, null, 2));
writeFileSync(join(dir, "settings.json"), JSON.stringify({ usage_stats: false, onboarded: true, folders_trust_seeded: true }, null, 2));

const perSession = TARGET / SESSIONS;
const now = Math.floor(Date.now() / 1000);
let total = 0;
for (let s = 0; s < SESSIONS; s++) {
  const prof = profiles[s % profiles.length];
  const messages = [];
  let ts = now - int(0, 120) * 86400;
  let bytes = 0;
  // vary the size: some sessions are short, a few are huge
  const want = perSession * (rnd() < 0.1 ? 4 : rnd() < 0.5 ? 0.4 : 1);
  while (bytes < want && messages.length < 4000) {
    ts += int(30, 900);
    const ask = paragraph(int(40, 600));
    messages.push({ role: "user", kind: "text", text: ask, ts, provider: null, profile_label: null });
    for (let k = int(1, 8); k > 0; k--) {
      ts += int(1, 20);
      const out = paragraph(int(80, 6000));
      messages.push({ role: "tool", kind: pick(["Bash", "Read", "Edit", "Grep"]), text: sentence(int(3, 9)), ts, provider: prof.provider, profile_label: prof.label, detail: out });
      bytes += out.length + 120;
    }
    ts += int(2, 60);
    const reply = paragraph(int(200, 3000)) + (rnd() < 0.4 ? "\n\n" + code(int(5, 60)) : "");
    const files = Array.from({ length: int(0, 6) }, () => ({ path: `src/${pick(WORDS)}/${pick(WORDS)}.ts`, status: pick(["M", "M", "A", "D"]), added: int(0, 80), removed: int(0, 40) }));
    messages.push({
      role: "agent",
      kind: "text",
      text: reply,
      ts,
      provider: prof.provider,
      profile_label: prof.label,
      turn: { duration_ms: int(2000, 90000), steps: int(1, 12), tokens_in: int(1000, 90000), tokens_out: int(100, 9000), model: "gpt-6.1-sol", workdir: `/work/proj-${s % 40}`, pre: "a".repeat(40), post: "b".repeat(40), files },
    });
    bytes += ask.length + reply.length + 400;
  }
  const session = {
    id: `big-${String(s).padStart(4, "0")}`,
    title: sentence(int(3, 7)),
    workdir: `/work/proj-${s % 40}`,
    profile_id: prof.id,
    cli_session_id: null,
    messages,
    handoffs: [],
    created_at: messages[0]?.ts ?? now,
    updated_at: ts,
  };
  const text = JSON.stringify(session, null, 2);
  writeFileSync(join(dir, "sessions", `${session.id}.json`), text);
  total += text.length;
}
console.log(`${SESSIONS} sessions, ${(total / 1024 / 1024).toFixed(1)} MB in ${join(dir, "sessions")}`);
