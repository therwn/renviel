// "show image" in a mock prompt: a tool call that gives back pictures, the
// way Claude's Read of a PNG / Codex's view_image do (agent_images.rs). The
// plain browser has no asset protocol, so the copies' paths are drawn here
// and convertFileSrc answers them with data URLs.

const DIR = "/Users/demo/.renviel/attachments/agent-images";

/** Two copies of a session's pictures, as the backend names them (sha256). */
export function mockImagePaths(sid: string): string[] {
  const safe = sid.replace(/[^A-Za-z0-9_-]/g, "_");
  return [`${DIR}/${safe}/${"1".repeat(64)}.png`, `${DIR}/${safe}/${"2".repeat(64)}.png`];
}

function draw(kind: number): string {
  const c = document.createElement("canvas");
  [c.width, c.height] = kind === 0 ? [640, 400] : [300, 520];
  const g = c.getContext("2d");
  if (!g) return "";
  const grad = g.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, kind === 0 ? "#38bdf8" : "#a78bfa");
  grad.addColorStop(1, kind === 0 ? "#a78bfa" : "#f472b6");
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "rgba(255,255,255,.85)";
  g.fillRect(24, 24, c.width - 48, 36);
  g.font = "20px sans-serif";
  g.fillStyle = "#111";
  g.fillText(kind === 0 ? "localhost:5173 — screenshot" : "phone layout", 36, 49);
  return c.toDataURL("image/png");
}

/** Mock image paths → data URLs; other paths keep the mock's own answer. */
export function installMockImages() {
  const w = window as unknown as { __TAURI_INTERNALS__?: { convertFileSrc?: (p: string, proto?: string) => string } };
  const internals = w.__TAURI_INTERNALS__;
  if (!internals) return;
  const prev = internals.convertFileSrc;
  const cache = new Map<string, string>();
  internals.convertFileSrc = (p: string, proto = "asset") => {
    if (p.startsWith(DIR + "/")) {
      const kind = p.endsWith(`${"1".repeat(64)}.png`) ? 0 : 1;
      if (!cache.has(p)) cache.set(p, draw(kind));
      return cache.get(p)!;
    }
    if (prev) return prev(p, proto);
    throw new Error("no asset protocol");
  };
}
