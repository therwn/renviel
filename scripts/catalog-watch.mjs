#!/usr/bin/env node
// Is everything the ready-made lists point at still there? The MCP directory
// (src/mcp-catalog.ts), the plugins (src/plugins-catalog.json) and the skills
// (src/skills-catalog.json).
//
//   npm run catalog-watch                    (= node scripts/catalog-watch.mjs)
//   node scripts/catalog-watch.mjs --start   also starts every server: MCP
//                                            initialize + tools/list (macOS)
//   node scripts/catalog-watch.mjs --no-fail always exit 0
//
// By hand, before a release; nothing schedules it. Read-only and without an
// account, a key or a sign-in: it reads the npm and PyPI registries, GitHub's
// public API (GITHUB_TOKEN raises its limit) and the vendors' own pages, and
// asks each remote server for its first answer. `--start` runs the packages the
// app would run, in a throwaway home, with an `open` that opens nothing, and
// ends each one after 50 s. The report goes to stdout and to
// scripts/out/catalog-watch.md (git-ignored). Exit code 1 when something needs
// a change here. The pure parts are tested by src/catalog-watch.test.ts.

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
export const QUIET_DAYS = 365;

/** what an entry runs: an npm or PyPI package, or a remote server's address */
export function sourceOf(entry) {
  const args = entry.args.filter((a) => a !== "-y");
  if (args[0] === "mcp-remote") return { kind: "remote", url: args[1] };
  const name = args[0].replace(/(?<!^)@[^/@]+$/, "");
  return { kind: entry.command === "uvx" ? "pypi" : "npm", name };
}

/** the version of the `mcp-remote` bridge the app starts (engine.rs pin_bridge) */
export const bridgeVersion = (engine) => /"mcp-remote@([\d.]+)"/.exec(engine)?.[1] ?? null;

/** `owner/name` of a GitHub address, else null */
export const repoOf = (url) => /^https:\/\/github\.com\/([^/]+\/[^/#?]+)/.exec(url ?? "")?.[1].replace(/\.git$/, "") ?? null;

const days = (iso, now) => Math.floor((now - Date.parse(iso)) / 86_400_000);
const drift = (text) => ({ level: "drift", text });
const note = (text) => ({ level: "note", text });
/** no answer, a refusal or a server error says nothing about the entry */
const unsure = (r) => !r.status || [401, 403, 429].includes(r.status) || r.status >= 500;

/** a registry's answer about a package */
export function packageFindings(id, src, res, now) {
  if (res.status === 404) return [drift(`${id}: the package ${src.name} is gone from ${src.kind}`)];
  if (res.status !== 200) return [note(`${id}: ${src.name} not checked (${res.status || res.error})`)];
  const b = res.body;
  const npm = src.kind === "npm";
  const version = npm ? b["dist-tags"]?.latest : b.info?.version;
  const at = npm ? b.time?.[version] : b.urls?.[0]?.upload_time_iso_8601;
  const dead = npm ? b.versions?.[version]?.deprecated : b.info?.yanked && (b.info.yanked_reason || "yanked");
  const out = [];
  if (dead) out.push(drift(`${id}: ${src.name} ${version} is deprecated: ${dead}`));
  if (at && days(at, now) > QUIET_DAYS) out.push(note(`${id}: ${src.name} had no release since ${at.slice(0, 10)}`));
  return out;
}

/** a remote server's first answer; `auth` = its sign-in server's metadata */
export function remoteFindings(id, res, noSignIn, auth) {
  if (!res.status || res.status === 429 || res.status >= 500) return [note(`${id}: not checked (${res.status || res.error})`)];
  if (res.status === 200) return noSignIn ? [] : [note(`${id}: answers without a sign-in now (noSignIn?)`)];
  if (res.status !== 401) return [drift(`${id}: the address answers ${res.status}`)];
  if (noSignIn) return [drift(`${id}: wants a sign-in now`)];
  if (auth && !auth.registration_endpoint) return [drift(`${id}: takes no new clients (no dynamic registration), mcp-remote can't sign in`)];
  return [];
}

/** a documentation page: gone, or moved to another address */
export function docsFindings(id, url, res) {
  if (res.status === 404 || res.status === 410) return [drift(`${id}: the docs page is gone: ${url}`)];
  if (unsure(res)) return [note(`${id}: docs not checked (${res.status || res.error}): ${url}`)];
  const plain = (u) => u.replace(/[#?].*$/, "").replace(/\/$/, "");
  return res.url && plain(res.url) !== plain(url) ? [note(`${id}: the docs moved to ${res.url}`)] : [];
}

export function repoFindings(name, res) {
  if (res.status === 404) return [drift(`${name}: the repository is gone`)];
  if (res.status !== 200) return [note(`${name}: repository not checked (${res.status || res.error})`)];
  const out = [];
  if (res.body.archived) out.push(drift(`${name}: the repository is archived`));
  if (res.body.full_name.toLowerCase() !== name.toLowerCase()) out.push(drift(`${name}: moved to ${res.body.full_name}`));
  return out;
}

/** the plugins a marketplace file no longer lists */
export function pluginFindings(plugins, listed) {
  const names = new Set(listed);
  return plugins.filter((p) => !names.has(p.name)).map((p) => drift(`${p.id}: not in its marketplace any more`));
}

/** a skill's SKILL.md at the pin and at its repository's newest commit */
export function skillFindings(skill, pinned, head) {
  if (pinned.status === 404) return [drift(`${skill.id}: the pinned copy can't be downloaded`)];
  if (unsure(pinned) || unsure(head)) return [note(`${skill.id}: not checked`)];
  if (head.status === 404) return [note(`${skill.id}: no longer at ${skill.path} in ${skill.repo}`)];
  return pinned.text === head.text ? [] : [{ level: "behind", text: skill.id }];
}

// ---------------------------------------------------------------- the network

async function ask(url, { json, init } = {}) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(25_000), ...init });
    const text = await r.text();
    let body;
    if (json) try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, url: r.url, headers: r.headers, text, body };
  } catch (e) {
    return { status: 0, error: e?.cause?.code ?? e?.name ?? String(e) };
  }
}

/** a few at a time; results in the order asked */
async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const HELLO = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "catalog-watch", version: "1" } } };

async function signInServer(res) {
  const meta = /resource_metadata="?([^",\s]+)/.exec(res.headers?.get("www-authenticate") ?? "")?.[1];
  const as = meta && (await ask(meta, { json: true })).body?.authorization_servers?.[0];
  if (!as) return null;
  const u = new URL(as), at = u.pathname.replace(/\/$/, "");
  for (const w of [`${u.origin}/.well-known/oauth-authorization-server${at}`, `${u.origin}${at}/.well-known/openid-configuration`]) {
    const { body } = await ask(w, { json: true });
    if (body?.token_endpoint) return body;
  }
  return null;
}

async function checkServer(e) {
  const src = sourceOf(e);
  const out = [];
  if (src.kind === "remote") {
    const res = await ask(src.url, { init: { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(HELLO) } });
    // a server that takes the person's own token (GitHub's) needs no registration
    const auth = res.status === 401 && !e.args.includes("--header") ? await signInServer(res) : null;
    out.push(...remoteFindings(e.id, res, !!e.noSignIn, auth));
  } else {
    const url = src.kind === "npm" ? `https://registry.npmjs.org/${src.name.replace("/", "%2f")}` : `https://pypi.org/pypi/${src.name}/json`;
    out.push(...packageFindings(e.id, src, await ask(url, { json: true }), Date.now()));
  }
  if (e.docs && !repoOf(e.docs)) out.push(...docsFindings(e.id, e.docs, await ask(e.docs, { init: { headers: { "user-agent": "Mozilla/5.0" } } })));
  return out;
}

// ------------------------------------------------------------------- --start

/** one server, started the way the app starts it */
function start(e, home, path) {
  return new Promise((done) => {
    const env = Object.fromEntries(Object.entries(e.env).map(([k, v]) => [k, v || (e.setup?.find((f) => f.key === k)?.required ? `${e.setup.find((f) => f.key === k).valuePrefix ?? ""}not-a-key` : "")]));
    const p = spawn(e.command, e.args.map((a) => a.replace("{dir}", home).replace(/(?<!\$)\{\w+\}/g, "contoso")), {
      cwd: home, detached: true, env: { HOME: home, PATH: path, TMPDIR: tmpdir(), LANG: "en_US.UTF-8", ...env },
    });
    let out = "", err = "", over = false;
    const end = (level, text) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      const kill = (sig) => { try { process.kill(-p.pid, sig); } catch { /* gone */ } };
      kill("SIGTERM");
      // answered only once it is gone: npx shares its folder with the next one
      setTimeout(() => { kill("SIGKILL"); done({ level, text: `${e.id}: ${text}` }); }, 700);
    };
    const last = () => err.trim().split("\n").filter((l) => !l.startsWith("npm ")).pop()?.slice(0, 160) ?? "";
    const timer = setTimeout(() => end("drift", `no answer in 50 s. ${last()}`), 50_000);
    const send = (m) => p.stdin.write(`${JSON.stringify(m)}\n`);
    p.on("error", (x) => end("drift", `didn't start (${x.code})`));
    // a made-up key is refused at start by a server that checks it there
    p.on("exit", (c) => end(e.setup?.some((f) => f.required && f.secret) ? "note" : "drift", `ended (${c}) before listing its tools. ${last()}`));
    p.stdin.on("error", () => {});
    p.stderr.on("data", (d) => { err += d; if (/Please authorize this client/.test(err)) end("ok", "asks for the sign-in"); });
    p.stdout.on("data", (d) => {
      out += d;
      for (let i; (i = out.indexOf("\n")) >= 0; ) {
        const line = out.slice(0, i);
        out = out.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.error) return end("drift", `refused: ${m.error.message}`);
        if (m.id === 1) { send({ jsonrpc: "2.0", method: "notifications/initialized" }); send({ jsonrpc: "2.0", id: 2, method: "tools/list" }); }
        if (m.id === 2) end("ok", `${m.result?.tools?.length ?? 0} tools`);
      }
    });
    send(HELLO);
  });
}

async function startAll(entries, bridge) {
  const home = mkdtempSync(join(tmpdir(), "catalog-watch-"));
  try {
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "open"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "open"), 0o755);
    const path = [bin, dirname(process.execPath), join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");
    // the bridge at the app's own version: without one, two npx starts of a
    // package at once break each other's copy
    const as = (e) => ({ ...e, args: e.args.map((a) => (a === "mcp-remote" ? `mcp-remote@${bridge}` : a)) });
    return await pool(entries, 6, (e) => start(as(e), home, path));
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

// ------------------------------------------------------------------ the report

async function loadServers() {
  const { transform } = await import("esbuild");
  const { code } = await transform(readFileSync(join(repo, "src/mcp-catalog.ts"), "utf8"), { loader: "ts", format: "esm" });
  const dir = mkdtempSync(join(tmpdir(), "catalog-watch-"));
  try {
    writeFileSync(join(dir, "catalog.mjs"), code);
    return (await import(pathToFileURL(join(dir, "catalog.mjs")).href)).MCP_CATALOG;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(args = process.argv.slice(2)) {
  const read = (f) => JSON.parse(readFileSync(join(repo, "src", f), "utf8"));
  const servers = await loadServers();
  const plugins = read("plugins-catalog.json");
  const skills = read("skills-catalog.json");
  const gh = process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const raw = (r, ref, path) => ask(`https://raw.githubusercontent.com/${r}/${ref}/${path}`);
  const markets = { anthropic: ".claude-plugin/marketplace.json", openai: ".agents/plugins/marketplace.json" };

  const bridge = bridgeVersion(readFileSync(join(repo, "src-tauri/src/engine.rs"), "utf8"));

  const repos = [...new Set([
    ...servers.map((e) => repoOf(e.docs)).filter(Boolean),
    ...Object.values(plugins.markets).map((m) => m.repo),
    ...Object.values(skills.sources).map((s) => s.repo),
  ])];
  const [mcp, repoRows, plug, skill] = await Promise.all([
    pool(servers, 8, checkServer),
    pool(repos, 6, async (r) => repoFindings(r, await ask(`https://api.github.com/repos/${r}`, { json: true, init: { headers: gh } }))),
    pool(Object.entries(plugins.markets), 2, async ([id, m]) => {
      const res = await raw(m.repo, "HEAD", markets[id]);
      const listed = res.status === 200 ? JSON.parse(res.text).plugins.map((p) => p.name) : null;
      return listed ? pluginFindings(plugins.plugins.filter((p) => p.market === id), listed) : [note(`${m.repo}: its plugin list was not read (${res.status || res.error})`)];
    }),
    pool(skills.skills, 12, async (s) => skillFindings(s, ...(await Promise.all([raw(s.repo, s.commit, `${s.path}/SKILL.md`), raw(s.repo, "HEAD", `${s.path}/SKILL.md`)])))),
  ]);
  // GitHub's limit without a token: one line, not one per repository
  const limited = repoRows.flat().filter((f) => / not checked \((403|429)\)$/.test(f.text));
  const repoFound = repoRows.flat().filter((f) => !limited.includes(f));
  if (limited.length) repoFound.push(note(`${limited.length} of ${repos.length} not checked: GitHub's limit without a token (GITHUB_TOKEN=$(gh auth token))`));
  const started = args.includes("--start") ? await startAll(servers, bridge) : null;

  const lines = [`# Ready-made lists, ${new Date().toISOString().slice(0, 10)}`, ""];
  const section = (title, rows) => {
    const said = rows.filter((f) => f.level !== "behind");
    const behind = rows.filter((f) => f.level === "behind");
    lines.push(`## ${title}`, "");
    for (const f of said) lines.push(`- ${f.level === "drift" ? "**CHANGE** " : f.level === "note" ? "note: " : ""}${f.text}`);
    if (behind.length) lines.push(`- note: ${behind.length} with a newer SKILL.md upstream: ${behind.map((f) => f.text).join(", ")}`);
    if (!rows.length) lines.push("Nothing to say.");
    lines.push("");
  };
  const newest = await ask("https://registry.npmjs.org/mcp-remote/latest", { json: true });
  if (newest.body?.version && newest.body.version !== bridge) mcp.push([note(`mcp-remote ${newest.body.version} is out, the app starts ${bridge} (engine.rs MCP_REMOTE)`)]);
  section(`MCP servers (${servers.length})`, mcp.flat());
  section(`Repositories (${repos.length})`, repoFound);
  section(`Plugins (${plugins.plugins.length}, checked ${plugins.checked})`, plug.flat());
  section(`Skills (${skills.skills.length}, checked ${skills.checked})`, skill.flat());
  if (started) section("Started, up to the key or the sign-in", started);
  const bad = [mcp, repoFound, plug, skill, started ?? []].flat(2).filter((f) => f.level === "drift").length;
  lines.push(bad ? `${bad} to change.` : "Nothing to change.", "", "Not covered: anything behind a key or a sign-in, and whether a text here still describes the thing well.", "");

  const text = lines.join("\n");
  process.stdout.write(text);
  const outDir = join(here, "out");
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "catalog-watch.md"), text);
  return bad && !args.includes("--no-fail") ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });
}
