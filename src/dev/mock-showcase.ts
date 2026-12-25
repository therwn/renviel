// The browser mock's showcase (`?demo` / `?usage`): one session that holds
// every kind of row the chat draws — a user request, the thinking disclosure,
// the steps, a plan, an answer with code, a table and "[n]" citation chips,
// its sources, deploy cards (live, failed, no outcome), a second opinion and
// the context meter — plus a live turn ("vitrin" / "showcase" in a message)
// that streams the same pieces one after another, with an approval card in
// the middle. DEV only: the mock is never in a release bundle.

type Rec = Record<string, unknown>;

export const SHOWCASE_ID = "showcase";
const DIR = "/tmp/vitrin";

/** A message that asks for the live showcase turn. */
export const isShowcasePrompt = (prompt: string) => /\b(vitrin|showcase)\b/i.test(prompt);

const SOURCES = [
  { url: "https://datatracker.ietf.org/doc/html/rfc7636", title: "RFC 7636: Proof Key for Code Exchange" },
  { url: "https://developers.cloudflare.com/workers/runtime-apis/web-crypto/", title: "Web Crypto · Cloudflare Workers docs" },
  { url: "https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest", title: "SubtleCrypto: digest() · MDN" },
];

const ANSWER = `PKCE doğrulaması artık RFC 7636'nın istediği gibi çalışıyor [1]: \`code_verifier\` 43–128 karakter ve yalnızca izin verilen harflerden oluşmalı, \`code_challenge\` da onun SHA-256 özetinin base64url hali.

### Ne değişti

- **Doğrulama** \`src/auth/pkce.ts\` içinde: Workers'ın Web Crypto'su ile özet alınıyor [2], Node'un \`crypto\` modülü kullanılmıyor.
- **Süre**: on dakikadan eski kodlar reddediliyor.
- **Testler**: üç yeni durum, 42 testin hepsi geçti.

\`\`\`ts
export async function challengeOf(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const hash = await crypto.subtle.digest("SHA-256", data); // [3]
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\\+/g, "-")
    .replace(/\\//g, "_")
    .replace(/=+$/, "");
}
\`\`\`

| Durum | Önce | Sonra |
| --- | --- | --- |
| Kısa doğrulayıcı (42 karakter) | kabul | **ret** |
| Süresi geçmiş kod | kabul | **ret** |
| Doğru çift | kabul | kabul |

Özet hesabı \`digest()\` ile yapılıyor [3]; yayın Cloudflare'de, adres aşağıdaki kartta.

Akışın kısa bir çizimi ("Burada göster" onu sohbetin içinde çizer):

\`\`\`svg
<svg viewBox="0 0 360 60" width="360" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="16" width="96" height="28" rx="6" fill="#5b9cff"/><text x="52" y="35" font-size="12" text-anchor="middle" fill="#fff">verifier</text><path d="M104 30h40" stroke="#888" stroke-width="2"/><rect x="148" y="16" width="96" height="28" rx="6" fill="#f59e5b"/><text x="196" y="35" font-size="12" text-anchor="middle" fill="#fff">SHA-256</text><path d="M248 30h40" stroke="#888" stroke-width="2"/><rect x="292" y="16" width="64" height="28" rx="6" fill="#3fcf8e"/><text x="324" y="35" font-size="12" text-anchor="middle" fill="#fff">ok</text></svg>
\`\`\``;

const DEPLOY_OUT = [
  " ⛅️ wrangler 4.42.0",
  "Total Upload: 38.21 KiB / gzip: 9.87 KiB",
  "Uploaded renviel-auth (2.31 sec)",
  "Deployed renviel-auth triggers (0.84 sec)",
  "  https://renviel-auth.vitrin.workers.dev",
  "Current Version ID: 6c1f0a2e-91b4-4d1e-a3f7-0b9d5e7c2a18",
].join("\n");

const REASONING = [
  "Önce mevcut ara katmanı okumalıyım: doğrulayıcının uzunluğu hiç kontrol edilmiyor gibi.",
  "RFC 7636 doğrulayıcıyı 43–128 karakterle sınırlıyor, izin verilen harfler de belli.",
  "Workers ortamında Node'un crypto modülü yok; özet için crypto.subtle.digest kullanmak gerekiyor.",
  "Testleri çalıştırıp sonra yayına almadan önce onay isteyeceğim.",
].join(" ");

const plan = (done: number) =>
  JSON.stringify([
    { text: "Ara katmanı oku", status: done > 0 ? "completed" : "in_progress" },
    { text: "Doğrulayıcı ve özet kontrolünü ekle", status: done > 1 ? "completed" : done === 1 ? "in_progress" : "pending" },
    { text: "Testleri çalıştır", status: done > 2 ? "completed" : done === 2 ? "in_progress" : "pending" },
    { text: "Cloudflare'e yayınla", status: done > 3 ? "completed" : done === 3 ? "in_progress" : "pending" },
  ]);

/** The showcase session, ready to unshift into the mock's list. */
export function showcaseSession(base: Rec, t0: number, profile: { id: string; provider: string; label: string }, second: { provider: string; label: string }): Rec {
  const who = { provider: profile.provider, profile_label: profile.label };
  const at = (s: number) => t0 - s;
  const messages: Rec[] = [
    {
      role: "system",
      kind: "info",
      ts: at(900),
      text:
        "Test: bu oturum sohbetteki her öğeyi gösterir: düşünme bölmesi, adımlar, plan, kod ve tablo, kaynak çipleri ve kaynaklar, yayın kartları, ikinci görüş ve bağlam göstergesi. Canlı akış için \"vitrin\" yazıp gönderin: düşünme, adımlar, onay kartı ve yayın kartı sırayla akar.",
    },
    { role: "user", kind: "text", ts: at(890), text: "Workers'taki PKCE doğrulamasını RFC'ye göre düzelt, testleri çalıştır ve Cloudflare'e yayınla." },
    { role: "reasoning", kind: "text", ts: at(888), text: REASONING },
    { role: "tool", kind: "Read", text: "src/auth/pkce.ts", ts: at(874) },
    { role: "plan", kind: "plan", text: "4/4", ts: at(872), detail: plan(4) },
    {
      role: "tool",
      kind: "Edit",
      text: "src/auth/pkce.ts",
      ts: at(860),
    },
    {
      role: "tool",
      kind: "WebSearch",
      text: '{"query":"workers web crypto sha-256 base64url"}',
      ts: at(852),
      tool: { id: "vs-ws", ok: true, sources: SOURCES.slice(1) },
    },
    {
      role: "tool",
      kind: "command",
      text: "npm test",
      ts: at(840),
      tool: { id: "vs-test", ok: true, exit_code: 0, duration_ms: 3_400, output: "✓ pkce › rejects a short verifier\n✓ pkce › rejects an expired code\n✓ pkce › accepts the right pair\nTests: 42 passed, 42 total" },
    },
    // a command whose output is a table: "Show as a chart" draws it (lib/table-chart.ts)
    {
      role: "tool",
      kind: "command",
      text: "npx vitest bench --reporter=table",
      ts: at(839),
      tool: { id: "vs-bench", ok: true, exit_code: 0, duration_ms: 2_100, output: "name          ops_sec   mean_ms\nverifyPkce    48210     0.021\nhashSha256    31877     0.031\nbase64url     120400    0.008\nparseCookie   88300     0.011\n" },
    },
    // an agent's visual (show_visual): the card loads its page from the mock (mock-visuals.ts)
    {
      role: "tool",
      kind: "mcp__renviel__show_visual",
      text: JSON.stringify({ title: "Test süreleri" }),
      ts: at(838),
      tool: { id: "vs-visual", ok: true, output: `Shown in the chat (renviel-visual:${SHOWCASE_ID}/vis-tests) titled "Test süreleri"` },
    },
    {
      role: "tool",
      kind: "command",
      text: "npx wrangler deploy",
      ts: at(826),
      tool: { id: "vs-deploy", ok: true, exit_code: 0, duration_ms: 3_150, output: DEPLOY_OUT },
    },
    {
      role: "agent",
      kind: "text",
      ts: at(820),
      text: ANSWER,
      ...who,
      turn: {
        duration_ms: 70_000,
        steps: 6,
        tokens_in: 38_400,
        tokens_out: 2_100,
        tokens_cached: 31_000,
        model: "claude-sonnet-5-5",
        cost_usd: 0.0412,
        workdir: DIR,
        sources: [SOURCES[0]],
        files: [
          { path: "src/auth/pkce.ts", status: "M", added: 18, removed: 4 },
          { path: "test/pkce.test.ts", status: "A", added: 36, removed: 0 },
          // a chart the turn made: a picture under the answer, its page opens in the browser
          { path: "docs/pkce-latency.svg", status: "A", added: 12, removed: 0 },
          { path: "docs/pkce-latency.html", status: "A", added: 30, removed: 0 },
        ],
      },
    },
    { role: "agent", kind: "second", ts: at(700), provider: second.provider, profile_label: second.label, text: "İkinci görüş: değişiklik doğru görünüyor. Süre kontrolünün saat kaymasına karşı birkaç saniye pay bırakması iyi olur." },
    { role: "user", kind: "text", ts: at(600), text: "Bir de Vercel ve Netlify önizlemelerini dene." },
    { role: "reasoning", kind: "text", ts: at(598), text: "İki ayrı yayın komutu çalıştıracağım; Vercel'de oturum açık olmayabilir." },
    {
      role: "tool",
      kind: "command",
      text: "npx vercel --prod",
      ts: at(590),
      tool: { id: "vs-vercel", ok: false, exit_code: 1, duration_ms: 1_900, output: "Vercel CLI 48.2.0\nError: No existing credentials found. Please run `vercel login` or pass \"--token\"" },
    },
    // a CLI that reports no outcome for its calls (no id): the card says so
    { role: "tool", kind: "Bash", text: "netlify deploy --dir dist", ts: at(580) },
    {
      role: "agent",
      kind: "text",
      ts: at(575),
      text: "Vercel yayını oturum açılmadığı için durdu: `vercel login` çalıştırmanız gerekiyor. Netlify komutu çalıştı ama bu CLI sonucunu bildirmedi; taslak adresi Netlify panelinden kontrol edin.",
      ...who,
      turn: { duration_ms: 24_000, steps: 2, tokens_in: 41_000, tokens_out: 380, tokens_cached: 38_000, model: "claude-sonnet-5-5", cost_usd: 0.0061, workdir: DIR },
    },
  ];
  return {
    ...structuredClone(base),
    id: SHOWCASE_ID,
    title: "Sohbet öğeleri vitrini",
    profile_id: profile.id,
    workdir: DIR,
    worktree: null,
    cli_session_id: "showcase-thread",
    last_model: "claude-sonnet-5-5",
    // the context ring: 71% of a 200k window
    context_used: 142_000,
    context_window: 200_000,
    messages,
    created_at: t0 - 900,
    updated_at: t0 + 1,
  };
}

/** The live showcase turn: thinking that streams, a plan that moves, a test
 *  run with output, a web search, an approval card before the deploy, the
 *  deploy card going from "Deploying…" to live, then an answer with citation
 *  chips. The rows it leaves are the same kinds the static part shows. */
export async function showcaseTurn(d: {
  sid: string;
  session: Rec & { messages: Rec[]; workdir: string; context_used?: number | null; context_window?: number | null };
  profile: { provider: string; label: string };
  agentEvent: (sid: string, e: unknown) => Promise<unknown>;
  askApproval: (sid: string, e: Rec) => Promise<string>;
  sleep: (ms: number) => Promise<unknown>;
  stopped: () => boolean;
  /** clears the running mark and sends `done` */
  finish: (ok: boolean) => Promise<void>;
}) {
  const { sid, session, agentEvent: ev, sleep } = d;
  const now = () => Math.floor(Date.now() / 1000);
  const start = now();
  await ev(sid, { type: "context", used: session.context_used ?? 142_000, window: session.context_window ?? 200_000 });
  // 1. the thinking, a few words at a time
  for (const w of REASONING.split(/(?<= )/)) {
    await ev(sid, { type: "reasoning_delta", text: w });
    await sleep(70);
    if (d.stopped()) return d.finish(false);
  }
  await sleep(300);
  // 2. the plan, then the steps
  await ev(sid, { type: "plan", items: JSON.parse(plan(1)) });
  await ev(sid, { type: "tool", name: "Read", detail: "src/auth/pkce.ts", body: null });
  await sleep(600);
  await ev(sid, { type: "tool_start", id: "lv-ws", name: "WebSearch", detail: '{"query":"workers web crypto sha-256 base64url"}' });
  await sleep(700);
  await ev(sid, { type: "sources", id: "lv-ws", items: SOURCES.slice(1) });
  await ev(sid, { type: "tool_end", id: "lv-ws", ok: true, duration_ms: 700 });
  await ev(sid, { type: "plan", items: JSON.parse(plan(2)) });
  await ev(sid, { type: "turn_usage", input: 21_000, output: 420, estimated: false });
  await ev(sid, { type: "tool_start", id: "lv-test", name: "command", detail: "npm test" });
  const tests = ["✓ pkce › rejects a short verifier", "✓ pkce › rejects an expired code", "✓ pkce › accepts the right pair", "Tests: 42 passed, 42 total"];
  for (const line of tests) {
    await sleep(350);
    await ev(sid, { type: "tool_output", id: "lv-test", delta: `${line}\n` });
  }
  await ev(sid, { type: "tool_end", id: "lv-test", ok: true, exit_code: 0, duration_ms: 1_400 });
  await ev(sid, { type: "plan", items: JSON.parse(plan(3)) });
  if (d.stopped()) return d.finish(false);
  // 3. a go-ahead before it publishes anything
  const answer = await d.askApproval(sid, {
    kind: "command",
    title: "npx wrangler deploy",
    body: "npx wrangler deploy",
    cwd: session.workdir,
    reason: "Düzeltilmiş çalışanı Cloudflare'e yayınlamak için.",
  });
  const deployed = answer !== "decline";
  if (deployed) {
    await ev(sid, { type: "tool_start", id: "lv-deploy", name: "command", detail: "npx wrangler deploy" });
    for (const line of DEPLOY_OUT.split("\n")) {
      await sleep(600);
      await ev(sid, { type: "tool_output", id: "lv-deploy", delta: `${line}\n` });
    }
    await ev(sid, { type: "tool_end", id: "lv-deploy", ok: true, exit_code: 0, duration_ms: 3_600, output: DEPLOY_OUT });
    await ev(sid, { type: "plan", items: JSON.parse(plan(4)) });
  }
  await ev(sid, { type: "turn_usage", input: 38_400, output: 900, cached: 31_000, estimated: true });
  // 4. the answer, streamed; its "[n]" marks become chips once it is stored
  const text = deployed ? ANSWER : `${ANSWER.split("\n\n").slice(0, -1).join("\n\n")}\n\nYayını onaylamadığınız için çalışan yayınlanmadı.`;
  for (const [i, w] of text.split(/(?<= )/).entries()) {
    await ev(sid, { type: "text_delta", text: w });
    await sleep(i < 40 ? 45 : 18);
  }
  await ev(sid, { type: "context", used: 168_000, window: session.context_window ?? 200_000 });
  await sleep(300);
  const ts = now();
  session.messages.push(
    { role: "reasoning", kind: "text", ts: start, text: REASONING },
    { role: "tool", kind: "Read", text: "src/auth/pkce.ts", ts: start + 6 },
    { role: "plan", kind: "plan", text: deployed ? "4/4" : "3/4", ts: start + 7, detail: plan(deployed ? 4 : 3) },
    { role: "tool", kind: "WebSearch", text: '{"query":"workers web crypto sha-256 base64url"}', ts: start + 8, tool: { id: "lv-ws", ok: true, duration_ms: 700, sources: SOURCES.slice(1) } },
    { role: "tool", kind: "command", text: "npm test", ts: start + 9, tool: { id: "lv-test", ok: true, exit_code: 0, duration_ms: 1_400, output: tests.join("\n") } },
    ...(deployed ? [{ role: "tool", kind: "command", text: "npx wrangler deploy", ts: ts - 1, tool: { id: "lv-deploy", ok: true, exit_code: 0, duration_ms: 3_600, output: DEPLOY_OUT } }] : []),
    {
      role: "agent",
      kind: "text",
      ts,
      text,
      provider: d.profile.provider,
      profile_label: d.profile.label,
      turn: {
        duration_ms: (ts - start) * 1000,
        steps: deployed ? 5 : 4,
        tokens_in: 38_400,
        tokens_out: 2_100,
        tokens_cached: 31_000,
        model: "claude-sonnet-5-5",
        cost_usd: 0.0412,
        workdir: session.workdir,
        sources: [SOURCES[0]],
      },
    }
  );
  session.context_used = 168_000;
  await d.finish(true);
}
