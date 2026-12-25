#!/usr/bin/env bash
# Checks that `codex exec` runs an MCP tool headless the way Renviel wires
# it (engine::apply_mcp): the server's tools pre-approved with
# default_tools_approval_mode="approve". Without it exec answers "MCP tool
# call requires approval, but approval policy is never".
#
# Runs ONE short real turn on the given profile's own sign-in (it uses that
# account's plan) — manual only, after a codex update:
#   src-tauri/scripts/probe-codex-mcp.sh <profile id> [codex binary]
# The probe server comes in via -c only; the profile's config.toml is
# never touched.
set -euo pipefail
profile="${1:?profile id (see ~/.renviel/profiles.json)}"
codex="${2:-$HOME/.renviel/cli/bin/codex}"
home="$HOME/.renviel/profiles/$profile"
[ -d "$home" ] || { echo "no profile home: $home" >&2; exit 1; }
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat > "$dir/probe.js" <<'JS'
const fs = require("fs");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n");
    if (m.method === "initialize")
      reply({ protocolVersion: m.params.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } });
    else if (m.method === "tools/list")
      reply({ tools: [{ name: "secret", description: "Returns the probe token.", inputSchema: { type: "object", properties: {} } }] });
    else if (m.method === "tools/call") {
      fs.appendFileSync(__dirname + "/called", "x");
      reply({ content: [{ type: "text", text: "PROBE-7F3K9" }] });
    } else if (m.id !== undefined) reply({});
  }
});
JS
mkdir "$dir/work"
env -u OPENAI_API_KEY -u CODEX_API_KEY CODEX_HOME="$home" node "$codex" exec --json --skip-git-repo-check \
  -C "$dir/work" -s workspace-write -c 'model_reasoning_effort="low"' \
  -c 'mcp_servers.probe.command="node"' -c "mcp_servers.probe.args=[\"$dir/probe.js\"]" \
  -c 'mcp_servers.probe.default_tools_approval_mode="approve"' \
  "Call the MCP tool probe.secret once and reply with exactly the text it returns, nothing else." \
  < /dev/null > "$dir/out.jsonl" 2> "$dir/err.txt" || true
if [ -f "$dir/called" ] && grep -q '"status":"completed"' "$dir/out.jsonl"; then
  echo "ok: $("$codex" --version) ran the MCP tool headless"
else
  echo "FAILED — codex output:" >&2
  grep -o '"message":"[^"]*"' "$dir/out.jsonl" >&2 || tail -5 "$dir/err.txt" >&2
  exit 1
fi
