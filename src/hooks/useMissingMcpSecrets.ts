// Which of the MCP servers' keychain references this computer can't read
// (settings.json copied or restored from elsewhere, an item removed by hand,
// a denied prompt): Settings → MCP and the installed list show those values
// as missing instead of saved, since the server would start without them.
import { useEffect, useState } from "react";
import { api, type McpServer } from "../api";
import { mcpSecretRefs } from "@/lib/mcp-secrets";

export function useMissingMcpSecrets(servers: McpServer[]): Set<string> {
  // asked again only when the set of references changes, not per keystroke
  const key = mcpSecretRefs(servers).join("\n");
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!key) {
      setMissing(new Set());
      return;
    }
    let live = true;
    api
      .mcpSecretsMissing(key.split("\n"))
      .then((m) => live && setMissing(new Set(m)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);
  return missing;
}
