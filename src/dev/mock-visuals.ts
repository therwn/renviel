// The browser mock's visuals (dev only): the page a `show_visual` card loads,
// made from the backend's own kit (visuals.rs KIT / BOOT / CSP, read from its
// source so the two never drift), and the showcase session's sample visual.
import visualsRs from "../../src-tauri/src/visuals.rs?raw";
import chartJs from "../../src-tauri/src/visual_chart.js?raw";

const pick = (re: RegExp) => re.exec(visualsRs)?.[1] ?? "";
const KIT = pick(/const KIT: &str = r##"([\s\S]*?)"##;/);
const BOOT = pick(/const BOOT: &str = r##"([\s\S]*?)"##;/);
const CSP = pick(/pub const CSP: &str = "([^"]*)";/);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const STILL_CSP = pick(/pub const STILL_CSP: &str = "([^"]*)";/);

/** visuals.rs `defuse_tags`: every tag of its `DEFUSED` made text */
const DEFUSED = (/const DEFUSED: \[&str; \d+\] = \[([^\]]*)\];/.exec(visualsRs)?.[1] ?? "").match(/[a-z]+/g) ?? [];
const DEFUSE = new RegExp(`<(?=(?:${DEFUSED.join("|")})(?:[\\t\\n\\f\\r />]|$))`, "gi");
export const defuseTags = (html: string) => html.replace(DEFUSE, "&lt;");

/** visuals.rs `still_copy`: the drawn page in a frame that runs nothing */
export function stillCopy(title: string, html: string): string {
  if (!html.trim()) throw "visual:still";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${STILL_CSP}"><meta http-equiv="x-dns-prefetch-control" content="off"><title>${esc(title)}</title><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe sandbox="" title="${esc(title)}" srcdoc="${esc(defuseTags(html))}"></iframe></body></html>`;
}

/** visuals.rs `page`: the document a frame loads */
export function visualPage(title: string, code: string, light: boolean, data?: unknown, state?: string): string {
  const js = (k: string, j: string) => `<script>rv.${k}=${j.replace(/</g, "\\u003c")};</script>`;
  const d = (data === undefined ? "" : js("data", JSON.stringify(data))) + (state === undefined ? "" : js("_s", state));
  return `<!doctype html><html lang="en"${light ? ' class="light"' : ""}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${KIT}</style><script>${BOOT}</script><script>${chartJs}</script>${d}</head><body>${code}<div id="rv-error"></div></body></html>`;
}

/** a visual and its later versions (update_visual): what a version leaves
 *  out it takes from the one before */
export interface MockVisual {
  title: string;
  code: string;
  data?: unknown;
  later?: { code?: string; data?: unknown }[];
  /** rv.state, as JSON */
  state?: string;
}

/** visuals the mock's sessions show, by id */
export const MOCK_VISUALS = new Map<string, MockVisual>();

/** version `n` (1-based; undefined = the newest) as visuals.rs `read` gives it */
export function mockVersion(v: MockVisual, n?: number): { code: string; data?: unknown; versions: number } {
  const all = [{ code: v.code, data: v.data }, ...(v.later ?? [])];
  const k = Math.min(Math.max(n ?? all.length, 1), all.length);
  const code = all.slice(0, k).reverse().find((x) => x.code !== undefined)?.code ?? v.code;
  const data = all.slice(0, k).reverse().find((x) => x.data !== undefined)?.data;
  return { code, data, versions: all.length };
}

// written the way an agent would with the chart helper (visual_chart.js)
MOCK_VISUALS.set("vis-tests", {
  title: "Test süreleri",
  code: `<div class="rv-grid">
<div class="rv-card"><h3>Test süreleri</h3><div id="bars"></div></div>
<div class="rv-card"><h3>Son 7 çalıştırma</h3><div id="runs"></div></div>
<div class="rv-card"><h3>Kapsam</h3><div class="rv-meter rv-ok" style="--rv-v:86%"><i></i></div><p class="rv-muted">%86 satır kapsamı</p>
<ol class="rv-steps"><li class="rv-done">Testler</li><li class="rv-done">Yayın</li><li>Duyuru</li></ol></div>
<div class="rv-note">Yeni doğrulayıcı kuralı <kbd>pkce</kbd> testlerinde kapsanıyor. <button id="ask">pkce neden yavaş?</button></div>
</div>
<script>
rv.bar("#bars", { data: [{ suite: "pkce", ms: 1900 }, { suite: "oauth", ms: 1100 }, { suite: "session", ms: 600 }, { suite: "email", ms: 300 }], x: "suite", y: "ms", format: "dur", height: 200 });
document.getElementById("ask").onclick = () => rv.send("pkce paketi neden 1,9 sn sürüyor? Hızlandırmanın yolunu göster.");
rv.line("#runs", { data: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ run: "#" + n, unit: 2.1 + Math.sin(n) * 0.4, e2e: 5.2 + Math.cos(n) * 0.8 })), x: "run", y: ["unit", "e2e"], height: 200 });
</script>`,
});
