//! Visuals in the chat: the `renviel` tool `show_visual` (owner, 2026-10-27).
//! An agent hands over an HTML
//! fragment or an SVG — a chart, a diagram, an explorable explanation, a small
//! calculator — and the chat draws it live where the call sits.
//!
//! Agent HTML never runs in the app's own document. A visual is kept at
//! `~/.renviel/visuals/<session>/<id>.html` and served by this app's own
//! scheme (`rvvisual://localhost/<session>/<id>`, Windows
//! `http://rvvisual.localhost/…`) into an `<iframe sandbox="allow-scripts">`:
//! - an opaque origin (no `allow-same-origin`): no access to the app's DOM,
//!   storage or cookies, no top navigation, popups, forms or downloads;
//! - its own Content-Security-Policy (header and meta): no fetch, no loads
//!   (`default-src 'none'`, `connect-src 'none'`, images only `data:` /
//!   `blob:`), inline script and style only — the app's policy, which refuses
//!   inline script, isn't inherited by a document from another scheme. No
//!   directive of it covers WebRTC, whose ICE gathering reaches a STUN/TURN
//!   host the script names (seen in a WKWebView probe, 2026-12-02), so the
//!   engine does (no_webrtc.rs): on macOS no frame of an app webview has
//!   `RTCPeerConnection` or link hints (`<link rel=preconnect>` /
//!   `dns-prefetch`, which no CSP covers either); on Windows the page's
//!   `Connection-Allowlist: ();webrtc=block` header (`HEADERS`) makes
//!   Chromium drop every ICE server and candidate and every other
//!   connection, in the visual's frame and the frames inside it (checked in
//!   Edge 158, WebView2's engine; not yet run in WebView2). The scheme serves
//!   a visual only where that holds (`may_serve`: on Windows a WebView2 from
//!   152 on); elsewhere the card says what to update (`visual_info`'s
//!   `refused`) and the agent hears it wasn't drawn. `BOOT` also takes the constructor
//!   off the visual's own window, which a nested `srcdoc` frame gets back;
//! - the app's own policy lets frames come only from this scheme and `blob:`
//!   (`frame-src`), so the frame can't be navigated to the web either.
//!
//! Only two messages cross: the frame reports its height (and a script error),
//! the chat sends the theme's colours. The chat checks a message's `source`.
//!
//! The page carries Renviel's look (`KIT`): theme colours as `--rv-*`
//! variables, chart series colours, and styled cards, stats, buttons,
//! segmented controls, sliders and tables, so a visual matches the app with
//! little code; the variables follow the app's theme live.

use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// the app, for `visual-updated`
pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

/// the scheme the chat's frames load visuals from
pub const SCHEME: &str = "rvvisual";
const MAX_CODE: usize = 600 * 1024;
const MAX_TITLE: usize = 120;
/// versions one visual may have (`update_visual`): past that, a new one
const MAX_VERSIONS: u32 = 30;
/// a version's `data`, as JSON
const MAX_DATA: usize = 1 << 20;
/// what `rv.state.set` keeps for a visual, as JSON
const MAX_STATE: usize = 16 * 1024;

/// No fetch or loads, inline code only (WebRTC isn't covered: see the module
/// note). Also sent as a meta tag. A copy for the browser (opened or saved)
/// runs no script at all (`still_copy`).
pub const CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";

/// The headers of every page the app's scheme serves. `Connection-Allowlist`
/// is what blocks WebRTC in WebView2 (no_webrtc.rs); WebKit ignores it.
pub const HEADERS: [(&str, &str); 5] = [
    ("Content-Type", "text/html; charset=utf-8"),
    ("Content-Security-Policy", CSP),
    ("Connection-Allowlist", crate::no_webrtc::CONNECTION_ALLOWLIST),
    ("X-Content-Type-Options", "nosniff"),
    ("Cache-Control", "no-store"),
];

/// a session id or a visual id: one plain path segment
fn plain(s: &str) -> bool {
    !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn dir(session: &str) -> Option<PathBuf> {
    plain(session).then(|| crate::store::app_dir().join("visuals").join(session))
}

/// data a visual reads: per file, all together, how many files
const DATA_FILE_MAX: usize = 2 << 20;
const DATA_TOTAL_MAX: usize = 5 << 20;
const DATA_FILES_MAX: usize = 10;

/// The files `show_visual`'s `data_files` names, read for its page:
/// regular text files (csv, tsv, json, ndjson, txt) inside
/// the session's folder or its extra folders, by their real path, never
/// through a link, no name that looks like it holds secrets, 2 MB each and
/// 5 MB in all. Name → content. The name is walked like a chat file link
/// (`main::session_walk`: a link to another machine on the way is refused
/// before that machine is asked about), a name that is itself a link is
/// refused, and the file is read from the walk's own handle
/// (`link_walk::open`).
pub fn read_data_files(names: &[String], workdir: &Path, extra: &[PathBuf]) -> Result<std::collections::BTreeMap<String, String>, String> {
    if names.len() > DATA_FILES_MAX {
        return Err(format!("at most {DATA_FILES_MAX} data files"));
    }
    let mut out = std::collections::BTreeMap::new();
    let mut total = 0usize;
    for name in names {
        let name = name.trim();
        let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if !matches!(ext.as_str(), "csv" | "tsv" | "json" | "ndjson" | "jsonl" | "txt") {
            return Err(format!("{name}: only csv, tsv, json, ndjson or txt files can be data"));
        }
        if crate::git_text::looks_secret(name) {
            return Err(format!("{name}: a file that may hold secrets is never read"));
        }
        // refused from its text first: on Windows a lookup of `\\host\share`
        // alone sends the person's NTLM credentials there
        let found = crate::session_file_walk(name, workdir, extra).map_err(|e| format!("{name}: {e}"))?;
        if found.last_link {
            return Err(format!("{name}: a link is not followed"));
        }
        crate::session_file_inside(&found, workdir, extra).map_err(|e| format!("{name}: {e}"))?;
        let not_text = || format!("{name}: not a text file");
        let file = crate::link_walk::open(&found).map_err(|e| format!("{name}: {e}"))?;
        let meta = file.metadata().map_err(|e| format!("{name}: {e}"))?;
        if !meta.is_file() {
            return Err(not_text());
        }
        if meta.len() > DATA_FILE_MAX as u64 {
            return Err(format!("{name}: larger than {} MB", DATA_FILE_MAX >> 20));
        }
        let mut text = String::new();
        file.take(DATA_FILE_MAX as u64 + 1).read_to_string(&mut text).map_err(|_| not_text())?;
        // grown since its size was read
        if text.len() > DATA_FILE_MAX {
            return Err(format!("{name}: larger than {} MB", DATA_FILE_MAX >> 20));
        }
        total += text.len();
        if total > DATA_TOTAL_MAX {
            return Err(format!("the data files are larger than {} MB together", DATA_TOTAL_MAX >> 20));
        }
        out.insert(name.to_string(), text);
    }
    Ok(out)
}

/// Keeps a visual; its id.
pub fn put(session: &str, title: &str, code: &str) -> Result<String, String> {
    put_with(session, title, code, None, None)
}

/// a version's code: the first keeps the old name
fn code_file(id: &str, v: u32) -> String {
    if v <= 1 {
        format!("{id}.html")
    } else {
        format!("{id}.v{v}.html")
    }
}

/// a version's `data` (rv.data), when it was given one
fn data_file(id: &str, v: u32) -> String {
    format!("{id}.v{v}.data.json")
}

fn checked_code(code: &str) -> Result<&str, String> {
    let code = code.trim();
    if code.is_empty() {
        return Err("code is empty".into());
    }
    if code.len() > MAX_CODE {
        return Err(format!("the visual is larger than {} KB", MAX_CODE / 1024));
    }
    Ok(code)
}

fn checked_data(data: &Value) -> Result<String, String> {
    let text = serde_json::to_string(data).map_err(|e| e.to_string())?;
    if text.len() > MAX_DATA {
        return Err(format!("data is larger than {} MB", MAX_DATA >> 20));
    }
    Ok(text)
}

fn clean_title(title: &str) -> String {
    title.chars().filter(|c| !c.is_control()).take(MAX_TITLE).collect::<String>().trim().to_string()
}

/// [`put`] with the files its page reads as `rv.files` and the `data` it
/// reads as `rv.data`.
pub fn put_with(session: &str, title: &str, code: &str, files: Option<&std::collections::BTreeMap<String, String>>, data: Option<&Value>) -> Result<String, String> {
    let code = checked_code(code)?;
    let data = data.map(checked_data).transpose()?;
    let d = dir(session).ok_or("no session")?;
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
    crate::store::write_private(&d.join(code_file(&id, 1)), code.as_bytes()).map_err(|e| e.to_string())?;
    crate::store::write_private(&d.join(format!("{id}.json")), json!({"title": clean_title(title)}).to_string().as_bytes()).map_err(|e| e.to_string())?;
    if let Some(files) = files.filter(|d| !d.is_empty()) {
        let text = serde_json::to_string(files).map_err(|e| e.to_string())?;
        crate::store::write_private(&d.join(format!("{id}.data.json")), text.as_bytes()).map_err(|e| e.to_string())?;
    }
    if let Some(text) = data {
        crate::store::write_private(&d.join(data_file(&id, 1)), text.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(id)
}

fn meta(d: &Path, id: &str) -> Option<Value> {
    std::fs::read_to_string(d.join(format!("{id}.json"))).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())
}

fn version_count(meta: &Value) -> u32 {
    meta.get("versions").and_then(Value::as_u64).map_or(1, |n| n.clamp(1, MAX_VERSIONS as u64) as u32)
}

/// A new version of a visual: new code, new `data`, or both (what isn't
/// given stays as it was); the same card shows it. Its number.
pub fn update(session: &str, id: &str, code: Option<&str>, data: Option<&Value>, title: Option<&str>) -> Result<u32, String> {
    let missing = || "no such visual in this session: pass the id show_visual returned".to_string();
    if !plain(id) {
        return Err(missing());
    }
    let d = dir(session).ok_or("no session")?;
    let mut m = meta(&d, id).ok_or_else(missing)?;
    if code.is_none() && data.is_none() {
        return Err("give code, data or both".into());
    }
    let n = version_count(&m) + 1;
    if n > MAX_VERSIONS {
        return Err(format!("this visual has {MAX_VERSIONS} versions: show a new one with show_visual"));
    }
    // everything checked before anything is written
    let code = code.map(checked_code).transpose()?;
    let data = data.map(checked_data).transpose()?;
    if let Some(code) = code {
        crate::store::write_private(&d.join(code_file(id, n)), code.as_bytes()).map_err(|e| e.to_string())?;
    }
    if let Some(text) = &data {
        crate::store::write_private(&d.join(data_file(id, n)), text.as_bytes()).map_err(|e| e.to_string())?;
    }
    m["versions"] = json!(n);
    if let Some(t) = title.map(clean_title).filter(|t| !t.is_empty()) {
        m["title"] = json!(t);
    }
    crate::store::write_private(&d.join(format!("{id}.json")), m.to_string().as_bytes()).map_err(|e| e.to_string())?;
    Ok(n)
}

/// the data a visual was given (`rv.files`), as JSON, if any
fn read_data(session: &str, id: &str) -> Option<String> {
    if !plain(id) {
        return None;
    }
    std::fs::read_to_string(dir(session)?.join(format!("{id}.data.json"))).ok()
}

/// One version of a visual, as a frame loads it.
struct Shown {
    title: String,
    code: String,
    /// `rv.files`, JSON
    files: Option<String>,
    /// `rv.data`, JSON
    data: Option<String>,
    /// `rv.state`, JSON: one for all its versions
    state: Option<String>,
    versions: u32,
}

/// `version` None = the newest. A version without new code or data takes the
/// one before it.
fn read(session: &str, id: &str, version: Option<u32>) -> Option<Shown> {
    if !plain(id) {
        return None;
    }
    let d = dir(session)?;
    let m = meta(&d, id);
    let versions = m.as_ref().map_or(1, version_count);
    let version = version.unwrap_or(versions).clamp(1, versions);
    let code = (1..=version).rev().find_map(|v| std::fs::read_to_string(d.join(code_file(id, v))).ok())?;
    let data = (1..=version).rev().find_map(|v| std::fs::read_to_string(d.join(data_file(id, v))).ok());
    let title = m.as_ref().and_then(|v| v.get("title").and_then(Value::as_str).map(String::from)).unwrap_or_default();
    let state = std::fs::read_to_string(d.join(format!("{id}.state.json"))).ok();
    Some(Shown { title, code, files: read_data(session, id), data, state, versions })
}

impl Shown {
    fn page(&self, light: bool) -> String {
        page_json(&self.title, &self.code, [self.files.as_deref(), self.data.as_deref(), self.state.as_deref()], light)
    }
}

/// What a visual's `rv.state.set` keeps: JSON, 16 KB at most, for a
/// visual that exists; slider positions and choices come back when the
/// card is drawn again (another session, a restart).
pub fn set_state(session: &str, id: &str, json: &str) -> Result<(), String> {
    if json.len() > MAX_STATE {
        return Err(format!("visual state is larger than {} KB", MAX_STATE / 1024));
    }
    serde_json::from_str::<Value>(json).map_err(|e| e.to_string())?;
    if !plain(id) {
        return Err("visual:missing".into());
    }
    let d = dir(session).ok_or("visual:missing")?;
    meta(&d, id).ok_or("visual:missing")?;
    crate::store::write_private(&d.join(format!("{id}.state.json")), json.as_bytes()).map_err(|e| e.to_string())
}

/// A session's visuals go with it.
pub fn forget_session(session: &str) {
    if let Some(d) = dir(session) {
        let _ = std::fs::remove_dir_all(d);
    }
}

/// The look a visual starts with (the chat then sends the app's exact colours).
const KIT: &str = r##"
:root{--rv-fg:#e2e4ec;--rv-muted:#898a8e;--rv-border:rgba(248,248,248,.09);--rv-card:#161616;--rv-bg:#101011;--rv-accent:#49b0ff;--rv-accent-fg:#0c0c0c;--rv-ok:#00ec7e;--rv-warn:#fa9846;--rv-bad:#f53b3a;
--rv-s1:#5b9cff;--rv-s2:#f59e5b;--rv-s3:#3fcf8e;--rv-s4:#a78bfa;--rv-s5:#f472b6;--rv-s6:#2dd4bf;--rv-s7:#facc15;--rv-s8:#fb7185;--rv-s9:#38bdf8;--rv-s10:#a3e635;
--rv-font:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable","Segoe UI",system-ui,sans-serif;--rv-mono:ui-monospace,"SF Mono","Cascadia Mono",Menlo,Consolas,monospace;--rv-radius:12px;color-scheme:dark}
:root.light{--rv-fg:#111112;--rv-muted:#75767a;--rv-border:rgba(17,17,18,.1);--rv-card:#f6f7fb;--rv-bg:#ffffff;--rv-accent:#317cff;--rv-accent-fg:#ffffff;--rv-ok:#00703a;--rv-warn:#a64206;--rv-bad:#d92d2c;
--rv-s1:#2f6fe4;--rv-s2:#e0742c;--rv-s3:#14935a;--rv-s4:#7c5ce0;--rv-s5:#d6408e;--rv-s6:#0f9488;--rv-s7:#a16207;--rv-s8:#e11d48;--rv-s9:#0284c7;--rv-s10:#4d7c0f;color-scheme:light}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;background:transparent;color:var(--rv-fg);font:13.5px/1.55 var(--rv-font);-webkit-font-smoothing:antialiased}
html{overflow:hidden}
body{overflow-wrap:anywhere}
img,video{max-width:100%}
body{padding:1px 2px 4px}
h1{font-size:19px;line-height:1.3;margin:.2em 0 .5em;font-weight:650}
h2{font-size:15.5px;margin:1.1em 0 .4em;font-weight:620}
h3{font-size:13.5px;margin:1em 0 .3em;font-weight:600}
p{margin:.45em 0}
a{color:var(--rv-accent)}
small,.rv-muted{color:var(--rv-muted)}
code,kbd,pre{font-family:var(--rv-mono);font-size:12px}
pre{background:var(--rv-card);border:1px solid var(--rv-border);border-radius:8px;padding:8px 10px;overflow:auto}
hr{border:0;border-top:1px solid var(--rv-border);margin:14px 0}
svg{max-width:100%;height:auto;overflow:visible}
svg text{fill:currentColor;font-family:var(--rv-font)}
canvas{max-width:100%}
.rv-card{background:linear-gradient(180deg,color-mix(in srgb,var(--rv-fg) 2.5%,var(--rv-card)),var(--rv-card));border:1px solid var(--rv-border);border-radius:var(--rv-radius);padding:14px 16px;transition:border-color .2s,transform .25s cubic-bezier(.34,1.56,.64,1),box-shadow .25s;animation:rv-rise .55s cubic-bezier(.2,.8,.2,1) both}
.rv-card:hover{border-color:color-mix(in srgb,var(--rv-fg) 16%,transparent)}
body>:first-child,.rv-card>:first-child,.rv-stack>:first-child,details>:first-child+*{margin-top:0}
body>:last-child,.rv-card>:last-child,.rv-stack>:last-child{margin-bottom:0}
.rv-card>h3,.rv-card>h2{margin:0 0 10px}
.rv-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin:0 0 12px}
.rv-head>h1,.rv-head>h2,.rv-head>h3{margin:0}
.rv-head .rv-muted,.rv-sub{font-size:12px;color:var(--rv-muted)}
.rv-card>*+.rv-row,.rv-card>*+.rv-chart,.rv-card>.rv-chart+*{margin-top:12px}
.rv-note,details,table,pre{margin:12px 0}
.rv-divider{height:1px;background:var(--rv-border);margin:14px 0}
.rv-grid>*:nth-child(2){animation-delay:.06s}.rv-grid>*:nth-child(3){animation-delay:.12s}.rv-grid>*:nth-child(4){animation-delay:.18s}.rv-grid>*:nth-child(5){animation-delay:.24s}.rv-grid>*:nth-child(6){animation-delay:.3s}.rv-grid>*:nth-child(n+7){animation-delay:.36s}
.rv-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr))}
.rv-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.rv-stack{display:flex;flex-direction:column;gap:10px}
.rv-stat{display:flex;flex-direction:column;gap:3px}
.rv-stat .rv-spark{margin-top:8px}
.rv-stat .rv-value{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.02em;line-height:1.2}
.rv-delta{font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums}.rv-delta.rv-ok::before{content:"▲ "}.rv-delta.rv-bad::before{content:"▼ "}
.rv-stat .rv-label{font-size:11.5px;color:var(--rv-muted)}
.rv-tag{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--rv-border);border-radius:999px;padding:1px 9px;font-size:11.5px;color:var(--rv-muted);animation:rv-fade .4s ease-out both}
.rv-tag.rv-ok,.rv-tag.rv-warn,.rv-tag.rv-bad{border-color:transparent;background:color-mix(in srgb,currentColor 13%,transparent)}
.rv-live::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 0 0 currentColor;animation:rv-ping 1.8s ease-out infinite}
.rv-ok{color:var(--rv-ok)}.rv-warn{color:var(--rv-warn)}.rv-bad{color:var(--rv-bad)}
button,.rv-btn{font:inherit;font-size:12.5px;color:var(--rv-fg);background:transparent;border:1px solid var(--rv-border);border-radius:999px;padding:4px 12px;cursor:pointer;transition:background .15s,border-color .15s,transform .12s}
button:active,.rv-btn:active{transform:scale(.96)}
button:hover,.rv-btn:hover{background:color-mix(in srgb,var(--rv-fg) 7%,transparent)}
button.primary,.rv-btn.primary,button[aria-pressed=true]{background:var(--rv-accent);border-color:var(--rv-accent);color:var(--rv-accent-fg)}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid color-mix(in srgb,var(--rv-accent) 60%,transparent);outline-offset:2px}
.rv-seg{display:inline-flex;flex-wrap:wrap;gap:2px;padding:3px;border-radius:999px;background:color-mix(in srgb,var(--rv-fg) 6%,transparent)}
.rv-seg>button{border:0;padding:3px 11px;color:var(--rv-muted)}
.rv-seg>button:hover{color:var(--rv-fg);background:transparent}
.rv-seg>button[aria-pressed=true]{background:var(--rv-card);color:var(--rv-fg);box-shadow:0 1px 3px rgb(0 0 0/.25)}
input[type=range]{width:100%;accent-color:var(--rv-accent)}
input[type=checkbox],input[type=radio]{accent-color:var(--rv-accent)}
input:not([type=range]):not([type=checkbox]):not([type=radio]),select,textarea{font:inherit;color:var(--rv-fg);background:var(--rv-card);border:1px solid var(--rv-border);border-radius:8px;padding:5px 9px}
label{font-size:12.5px}
label:has(>input[type=range]),label:has(>select),label:has(>input:not([type=checkbox]):not([type=radio])){display:grid;gap:6px;margin:10px 0;color:var(--rv-muted)}
label:has(>input[type=range]) b,label:has(>select) b{color:var(--rv-fg);font-weight:600}
label:has(>input[type=checkbox]),label:has(>input[type=radio]){display:inline-flex;align-items:center;gap:6px;margin-right:12px}
table{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums}
th,td{padding:7px 10px;border-bottom:1px solid var(--rv-border);text-align:left}
th:first-child,td:first-child{padding-left:0}th:last-child,td:last-child{padding-right:0}
tbody tr{transition:background .15s}tbody tr:hover{background:color-mix(in srgb,var(--rv-fg) 4%,transparent)}
tbody tr:last-child td{border-bottom:0}
td.rv-num,th.rv-num{text-align:right}
th{color:var(--rv-muted);font-weight:500}
.rv-tabs{display:flex;gap:2px;border-bottom:1px solid var(--rv-border);margin-bottom:10px}
.rv-tabs button{border:0;border-radius:6px 6px 0 0;padding:6px 12px;color:var(--rv-muted);background:transparent}
.rv-tabs button{transition:color .15s,box-shadow .25s}
.rv-tabs button[aria-selected=true]{color:var(--rv-fg);box-shadow:inset 0 -2px 0 var(--rv-accent)}
.rv-meter{height:8px;border-radius:999px;background:color-mix(in srgb,var(--rv-fg) 10%,transparent);overflow:hidden}
.rv-meter>i{display:block;height:100%;width:var(--rv-v,0%);border-radius:inherit;background:linear-gradient(90deg,color-mix(in srgb,var(--rv-fg) 70%,transparent),var(--rv-fg));animation:rv-meter 1.1s cubic-bezier(.2,.8,.2,1) .15s both;transition:width .6s cubic-bezier(.2,.8,.2,1)}
.rv-meter.rv-ok>i{background:linear-gradient(90deg,color-mix(in srgb,var(--rv-ok) 65%,transparent),var(--rv-ok))}.rv-meter.rv-warn>i{background:linear-gradient(90deg,color-mix(in srgb,var(--rv-warn) 65%,transparent),var(--rv-warn))}.rv-meter.rv-bad>i{background:linear-gradient(90deg,color-mix(in srgb,var(--rv-bad) 65%,transparent),var(--rv-bad))}
.rv-note{border:1px solid var(--rv-border);border-left:3px solid var(--rv-accent);border-radius:10px;padding:9px 12px;background:color-mix(in srgb,var(--rv-accent) 6%,transparent);animation:rv-rise .5s cubic-bezier(.2,.8,.2,1) .1s both}
.rv-note.rv-warn{border-left-color:var(--rv-warn);background:color-mix(in srgb,var(--rv-warn) 7%,transparent)}
.rv-note.rv-bad{border-left-color:var(--rv-bad);background:color-mix(in srgb,var(--rv-bad) 7%,transparent)}
.rv-steps{list-style:none;margin:0;padding:0;counter-reset:rv-step}
.rv-steps>li{position:relative;padding:0 0 12px 30px;counter-increment:rv-step;animation:rv-slide .45s cubic-bezier(.2,.8,.2,1) both}
.rv-steps>li:nth-child(2),.rv-timeline>li:nth-child(2){animation-delay:.08s}.rv-steps>li:nth-child(3),.rv-timeline>li:nth-child(3){animation-delay:.16s}.rv-steps>li:nth-child(4),.rv-timeline>li:nth-child(4){animation-delay:.24s}.rv-steps>li:nth-child(5),.rv-timeline>li:nth-child(5){animation-delay:.32s}.rv-steps>li:nth-child(n+6),.rv-timeline>li:nth-child(n+6){animation-delay:.4s}
.rv-steps>li:not(:last-child)::after{content:"";position:absolute;left:9.5px;top:22px;bottom:2px;width:1px;background:var(--rv-border)}
.rv-steps>li::before{content:counter(rv-step);position:absolute;left:0;top:0;width:20px;height:20px;border-radius:999px;display:grid;place-items:center;font-size:11px;background:var(--rv-card);border:1px solid var(--rv-border)}
.rv-steps>li.rv-done::before{content:"✓";background:var(--rv-ok);color:var(--rv-bg);border-color:transparent;animation:rv-pop .45s cubic-bezier(.34,1.56,.64,1) both;animation-delay:inherit}
.rv-steps>li.rv-now::before{border-color:var(--rv-accent);color:var(--rv-accent);box-shadow:0 0 0 0 var(--rv-accent);animation:rv-ping 1.8s ease-out infinite}
.rv-timeline{list-style:none;margin:0;padding:0 0 0 14px;border-left:2px solid var(--rv-border)}
.rv-timeline>li{position:relative;padding:0 0 12px 12px;animation:rv-slide .45s cubic-bezier(.2,.8,.2,1) both}
.rv-timeline>li::before{content:"";position:absolute;left:-19px;top:6px;width:8px;height:8px;border-radius:999px;background:var(--rv-accent);box-shadow:0 0 0 3px var(--rv-bg)}
.rv-timeline>li:last-child::before{animation:rv-ping 1.8s ease-out infinite}
.rv-timeline time{display:block;font-size:11.5px;color:var(--rv-muted)}
details{border:1px solid var(--rv-border);border-radius:10px;padding:8px 12px}
details[open]>summary{margin-bottom:6px}
details>summary{cursor:pointer;font-weight:550}
kbd{border:1px solid var(--rv-border);border-bottom-width:2px;border-radius:5px;padding:0 5px;background:var(--rv-card)}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
:root.rv-still *,:root.rv-still *::before,:root.rv-still *::after{animation:none!important;transition:none!important}
.rv-chart{position:relative;width:100%}
.rv-chart svg{display:block;max-width:100%;height:auto}
.rv-axis,.rv-axis text{font-size:11px;fill:var(--rv-muted)}
.rv-gridline{stroke:var(--rv-border);stroke-dasharray:2 4;fill:none}
.rv-zero{stroke:color-mix(in srgb,var(--rv-fg) 24%,transparent)}
.rv-lbl{font-size:11px;fill:var(--rv-muted)}
.rv-lbl2{font-size:12px;fill:var(--rv-fg)}
.rv-val{font-size:11.5px;font-weight:600;fill:var(--rv-fg);font-variant-numeric:tabular-nums}
.rv-big{font-size:20px;font-weight:650;fill:var(--rv-fg);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.rv-big.rv-xl{font-size:28px}
.rv-on-color{font-size:12px;font-weight:600;fill:#fff}
.rv-on-color.rv-dim{font-size:11px;font-weight:500;opacity:.85}
.rv-track{fill:color-mix(in srgb,var(--rv-fg) 6%,transparent)}
.rv-track-s{stroke:color-mix(in srgb,var(--rv-fg) 9%,transparent)}
.rv-guide{stroke:color-mix(in srgb,var(--rv-fg) 32%,transparent);stroke-dasharray:3 3;opacity:0;transition:opacity .15s,transform .26s cubic-bezier(.2,.8,.2,1);pointer-events:none}
.rv-focus{opacity:0;transition:opacity .15s,transform .26s cubic-bezier(.2,.8,.2,1);pointer-events:none}
.rv-snap .rv-guide,.rv-snap .rv-focus{transition:none}
.rv-x .rv-guide,.rv-x .rv-focus{opacity:1}
.rv-x .rv-dot{opacity:.35}
.rv-link{stroke:var(--rv-muted);stroke-dasharray:2 3}
.rv-gauge{stroke-dasharray:var(--k) 1}
.rv-bar,.rv-hbar,.rv-slice,.rv-cell,.rv-tile,.rv-funnel,.rv-radar,.rv-pt,.rv-dot{transition:opacity .18s,filter .18s,transform .25s cubic-bezier(.34,1.56,.64,1)}
.rv-chart svg:has(.rv-col:hover) .rv-col:not(:hover) .rv-bar,.rv-chart svg.rv-scrub .rv-col:not(.rv-act) .rv-bar,.rv-pie.rv-scrub .rv-slice:not(.rv-act),.rv-chart svg:has(.rv-row-g:hover) .rv-row-g:not(:hover){opacity:.4}
.rv-chart svg:not(.rv-scrub):not(:has(.rv-col:hover)) .rv-col.rv-dim :is(.rv-bar,.rv-val),.rv-chart svg:not(:has(.rv-row-g:hover)) .rv-row-g.rv-dim :is(.rv-hbar,.rv-val){opacity:.35}
.rv-col.rv-act .rv-bar{filter:brightness(1.2) saturate(1.1)}
.rv-col:hover .rv-bar,.rv-row-g:hover .rv-hbar,.rv-cell:hover,.rv-tile:hover,.rv-pt:hover,.rv-funnel:hover,.rv-radar:hover{filter:brightness(1.18) saturate(1.1)}
/* the slice in hand steps out along its middle */
.rv-slice{transition:opacity .2s,transform .4s cubic-bezier(.34,1.56,.64,1)}
.rv-slice.rv-act{transform:translate(var(--dx,0),var(--dy,0))}
.rv-sl text{transition:fill .15s}.rv-side:has(.rv-act) .rv-sl:not(.rv-act){opacity:.5}.rv-sl.rv-act .rv-lbl2{fill:var(--rv-fg);font-weight:600}
.rv-dc{position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;text-align:center;pointer-events:none}
.rv-dc b{font-size:22px;font-weight:650;letter-spacing:-.02em;color:var(--rv-fg)}
.rv-dc>span{font-size:11.5px;color:var(--rv-muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rv-in~.rv-dc,.rv-chart:has(>.rv-in) .rv-dc{animation:rv-fade .5s ease-out .5s both}
.rv-cell:hover{stroke:var(--rv-fg);stroke-width:1.2}
.rv-radar:hover{fill-opacity:.32}
.rv-tip{position:absolute;display:none;pointer-events:none;z-index:2;min-width:110px;background:color-mix(in srgb,var(--rv-card) 92%,transparent);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border:1px solid var(--rv-border);border-radius:10px;padding:7px 10px;font-size:12px;white-space:nowrap;box-shadow:0 8px 24px rgb(0 0 0/.22);opacity:0;transform:translateY(3px);transition:opacity .12s,transform .12s}
.rv-tip.rv-on{opacity:1;transform:none}
.rv-tip.rv-glide{transition:opacity .12s,transform .12s,left .22s cubic-bezier(.2,.8,.2,1),top .22s cubic-bezier(.2,.8,.2,1)}
.rv-tip-h{font-weight:600;margin-bottom:3px}
.rv-tip-r{display:flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
.rv-tip-r i{width:8px;height:8px;border-radius:3px;flex:none}
.rv-tip-r span{color:var(--rv-muted);flex:1}
.rv-tip-r b{font-weight:600}
.rv-legend{display:flex;flex-wrap:wrap;gap:2px 4px;margin-top:8px;font-size:12px}
.rv-legend .rv-leg,.rv-legend .rv-leg[aria-pressed=true]{border:0;background:transparent;color:var(--rv-muted);padding:2px 8px;border-radius:999px}
.rv-legend .rv-leg:hover{background:color-mix(in srgb,var(--rv-fg) 7%,transparent);color:var(--rv-fg)}
.rv-legend .rv-leg[aria-pressed=false]{opacity:.45;text-decoration:line-through}
.rv-legend i{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.rv-spark{display:block;overflow:visible}
/* motion: a chart animates in once (.rv-in) and, shorter, on new data
   (.rv-upd); only `from` keyframes, so a stopped animation shows the chart */
.rv-in .rv-bar,.rv-upd .rv-bar{transform-box:fill-box;transform-origin:50% 100%;animation:rv-grow .75s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*45ms)}
.rv-in .rv-bar.rv-neg,.rv-upd .rv-bar.rv-neg{transform-origin:50% 0}
.rv-upd .rv-bar,.rv-upd .rv-hbar{animation-duration:.45s;animation-delay:calc(var(--i,0)*15ms)}
.rv-in .rv-hbar,.rv-upd .rv-hbar{transform-box:fill-box;transform-origin:0 50%;animation:rv-growx .8s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*55ms)}
.rv-in .rv-funnel{transform-box:fill-box;transform-origin:50% 50%;animation:rv-growx .8s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*90ms)}
.rv-in .rv-line,.rv-upd .rv-line{stroke-dasharray:1;animation:rv-draw 1.25s cubic-bezier(.45,0,.2,1) both;animation-delay:calc(var(--i,0)*150ms)}
.rv-upd .rv-line{animation-duration:.6s}
.rv-in .rv-areafill,.rv-upd .rv-areafill{animation:rv-fade .9s ease-out .35s both}
.rv-in .rv-dot,.rv-upd .rv-dot{transform-box:fill-box;transform-origin:center;animation:rv-pop .45s cubic-bezier(.34,1.56,.64,1) both;animation-delay:calc(.5s + var(--i,0)*28ms)}
.rv-in .rv-sweep,.rv-upd .rv-sweep{stroke-dasharray:1;animation:rv-draw 1.1s cubic-bezier(.45,0,.2,1) both}
.rv-in .rv-cell,.rv-upd .rv-cell,.rv-in .rv-tile{transform-box:fill-box;transform-origin:center;animation:rv-pop-soft .5s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*16ms)}
.rv-in .rv-tile{animation-duration:.6s;animation-delay:calc(var(--i,0)*55ms)}
.rv-in .rv-gauge,.rv-upd .rv-gauge{animation:rv-fill 1.3s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*130ms)}
.rv-in .rv-radar{transform-box:view-box;animation:rv-pop-soft .75s cubic-bezier(.34,1.4,.64,1) both;animation-delay:calc(var(--i,0)*160ms)}
.rv-in .rv-val,.rv-in .rv-fade,.rv-in .rv-link,.rv-in .rv-center{animation:rv-fade .5s ease-out both;animation-delay:calc(.45s + var(--i,0)*55ms)}
.rv-strong{font-weight:600}
.rv-halo{paint-order:stroke;stroke:var(--rv-card);stroke-width:5px;stroke-linejoin:round}
.rv-edge{stroke:color-mix(in srgb,var(--rv-fg) 30%,transparent);stroke-width:1.5}
.rv-node{transition:filter .18s}.rv-node:hover{filter:brightness(1.15)}
.rv-box{transition:opacity .18s}.rv-chart svg:has(.rv-box:hover) .rv-box:not(:hover){opacity:.5}
.rv-table th .rv-sort{all:unset;cursor:pointer;color:var(--rv-muted);font-weight:500;display:inline-flex;align-items:center;gap:4px}
.rv-table th .rv-sort:hover{color:var(--rv-fg)}
.rv-table th .rv-sort[data-dir]::after{content:"↓";font-size:10px;color:var(--rv-accent)}.rv-table th .rv-sort[data-dir=asc]::after{content:"↑"}
.rv-cellbar{display:inline-flex;align-items:center;justify-content:flex-end;gap:8px;min-width:120px;width:100%}
.rv-cellbar>i{display:block;height:6px;border-radius:999px;background:linear-gradient(90deg,color-mix(in srgb,var(--rv-accent) 55%,transparent),var(--rv-accent));max-width:70%;animation:rv-meter .9s cubic-bezier(.2,.8,.2,1) both}
.rv-cellbar>b{font-weight:600;min-width:3.5em;text-align:right}
.rv-table.rv-in tbody tr{animation:rv-rise .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*40ms)}
.rv-in .rv-edge,.rv-upd .rv-edge{stroke-dasharray:1;animation:rv-draw .9s cubic-bezier(.45,0,.2,1) both;animation-delay:calc(.15s + var(--i,0)*180ms)}
.rv-in .rv-node{transform-box:fill-box;transform-origin:center;animation:rv-pop-soft .5s cubic-bezier(.34,1.4,.64,1) both;animation-delay:calc(var(--i,0)*180ms)}
.rv-in .rv-box{transform-box:fill-box;transform-origin:50% 50%;animation:rv-pop-soft .55s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0)*70ms)}
/* new data: parts with a key move from where they were (JS), so they don't
   grow in again; what left fades out where it was; new ticks fade in */
.rv-m{animation:none!important}
.rv-exit{pointer-events:none;transition:opacity .38s ease-in!important}
/* labels that left go quickly and new ones come after, so the two sets never overlap */
.rv-axis>.rv-exit,.rv-axis .rv-exit{transition:opacity .16s ease-in!important}
.rv-upd .rv-axis>:not(.rv-m),.rv-upd .rv-ref>:not(.rv-m){animation:rv-fade .4s ease-out .22s both}
.rv-ref line{stroke:color-mix(in srgb,var(--rv-fg) 55%,transparent);stroke-width:1.25;stroke-dasharray:3 4}
.rv-ref text{font-size:11px;font-weight:600;fill:var(--rv-fg);font-variant-numeric:tabular-nums}
.rv-in .rv-ref line{transform-box:fill-box;transform-origin:0 50%;animation:rv-growx .9s cubic-bezier(.2,.8,.2,1) .5s both}
.rv-in .rv-ref text{animation:rv-fade .4s ease-out .95s both}
.rv-chart[tabindex]:focus{outline:none}
.rv-chart[tabindex]:focus-visible{outline:2px solid color-mix(in srgb,var(--rv-accent) 70%,transparent);outline-offset:6px;border-radius:10px}
/* the headline over a chart (head: {...}) */
.rv-hl{margin:0 0 14px}
.rv-hl-l{font-size:12px;color:var(--rv-muted);min-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rv-hl-v{display:flex;align-items:baseline;gap:5px;margin-top:2px;font-size:30px;font-weight:650;letter-spacing:-.025em}
.rv-hl-u{font-size:13px;font-weight:500;letter-spacing:0;color:var(--rv-muted)}
.rv-hl-s{font-size:12px;color:var(--rv-muted);margin-top:1px}
.rv-hl-in{animation:rv-roll-in .38s cubic-bezier(.16,1,.3,1) both}
/* a number that rolls like a drum (rv.roll, data-rv-roll) */
.rv-roll{display:inline-flex;align-items:flex-start;position:relative;font-variant-numeric:tabular-nums;white-space:nowrap;line-height:1.2em}
.rv-roll::before{content:"\200b";width:0}
.rv-dg,.rv-ch{display:inline-block;height:1.2em;line-height:1.2em}
.rv-ch{white-space:pre}
.rv-dg{overflow:hidden;-webkit-mask-image:linear-gradient(transparent,#000 13%,#000 87%,transparent);mask-image:linear-gradient(transparent,#000 13%,#000 87%,transparent)}
.rv-dgs{display:flex;flex-direction:column;transition:transform .9s cubic-bezier(.16,1,.3,1)}
.rv-dgs>span{height:1.2em}
.rv-dgin{animation:rv-roll-in .55s cubic-bezier(.16,1,.3,1) both}
.rv-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@keyframes rv-roll-in{from{opacity:0;transform:translateY(45%);filter:blur(2px)}}
@keyframes rv-grow{from{transform:scaleY(0)}}
@keyframes rv-growx{from{transform:scaleX(0)}}
@keyframes rv-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes rv-fade{from{opacity:0}}
@keyframes rv-pop{from{transform:scale(0);opacity:0}}
@keyframes rv-pop-soft{from{transform:scale(.6);opacity:0}}
@keyframes rv-fill{from{stroke-dasharray:0 1}}
@keyframes rv-rise{from{opacity:0;transform:translateY(8px)}}
@keyframes rv-slide{from{opacity:0;transform:translateX(-8px)}}
@keyframes rv-meter{from{width:0}}
@keyframes rv-ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,currentColor 55%,transparent)}80%,100%{box-shadow:0 0 0 7px transparent}}
#rv-error{display:none;margin-top:8px;font:12px var(--rv-mono);color:var(--rv-bad);white-space:pre-wrap}
"##;

/// The chart helper (`rv.bar`, `rv.line`…), loaded with
/// every visual.
const CHART: &str = include_str!("visual_chart.js");

/// Height to the chat, theme and new `data` from it, links, errors,
/// `rv.send` text and `rv.state` to it.
/// First of all it takes `RTCPeerConnection` away (no CSP directive covers
/// WebRTC): a speed bump, not a wall, since a nested `srcdoc` frame has its
/// own; the wall is the engine's (no_webrtc.rs, module note: WebKit's setting
/// on macOS, the `Connection-Allowlist` header in WebView2).
/// Every page's `ResizeObserver` calls back on the next frame (the chart
/// helper's own already did): an agent's `new ResizeObserver(draw)` that redraws
/// the box it watches otherwise ends in "ResizeObserver loop", which WebKit
/// hands a sandboxed frame's error listener as a bare "Script error." the
/// filter below can't tell from a real one (2026-12-09: a real Claude
/// update_visual showed it under a chart that drew fine).
/// `still` answers the card's ask for the page as it is drawn, for a copy
/// outside the app (`still_copy`): a clone of the document with canvases as
/// PNG images, form values as attributes, motion stopped and every script
/// taken out (16 MB at most, else empty).
const BOOT: &str = r##"(function(){
["RTCPeerConnection","webkitRTCPeerConnection"].forEach(function(n){try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false})}catch(e){}});
var send=function(m){try{parent.postMessage(Object.assign({rv:1},m),"*")}catch(e){}};
var rv=window.rv=window.rv||{};rv.send=function(t){send({type:"send",text:String(t).slice(0,2000)})};
var st,tm;rv.state={get:function(){if(st===undefined)st=rv._s===undefined?{}:rv._s;return JSON.parse(JSON.stringify(st))},set:function(o){var j;try{j=JSON.stringify(o===undefined?null:o)}catch(x){oops("rv.state: "+x.message);return}if(j.length>16384){oops("rv.state is larger than 16 KB");return}st=JSON.parse(j);clearTimeout(tm);tm=setTimeout(function(){send({type:"state",json:j})},250)}};
var hs=[];var feed=function(f,d){try{f(d)}catch(x){pend=null;oops(msg(x))}};rv.onData=function(f){if(typeof f!=="function")return;hs.push(f);if(rv.data!==undefined)feed(f,rv.data)};
var last=0;var size=function(){var b=document.body;var h=Math.ceil(b?b.getBoundingClientRect().height:document.documentElement.scrollHeight);if(h!==last){last=h;send({type:"size",h:h})}};
window.addEventListener("message",function(e){if(e.source!==parent)return;var d=e.data;if(!d||d.rv!==1)return;if(d.type==="still"){still();return}if(d.type==="data"){rv.data=d.data;for(var i=0;i<hs.length;i++)feed(hs[i],d.data);return}if(d.type!=="theme")return;var r=document.documentElement;r.classList.toggle("light",!d.dark);if(d.vars)for(var k in d.vars){if(/^--rv-[a-z0-9-]+$/.test(k))r.style.setProperty(k,String(d.vars[k]))}r.classList.toggle("rv-still",!!d.reducedMotion);if(typeof d.lang==="string"&&/^[a-z]{2}(-[A-Za-z]{2})?$/.test(d.lang)&&d.lang!==r.lang){r.lang=d.lang;window.dispatchEvent(new Event("rv-lang"))}});
var still=function(){var h="";try{var r=document.documentElement,c=r.cloneNode(true),a,b,i,j;c.classList.add("rv-still");a=r.querySelectorAll("canvas");b=c.querySelectorAll("canvas");for(i=0;i<a.length&&i<b.length;i++){try{var m=document.createElement("img"),q=a[i].getBoundingClientRect();m.src=a[i].toDataURL("image/png");m.className=a[i].className;m.style.cssText=a[i].style.cssText;m.style.width=q.width+"px";m.style.height=q.height+"px";b[i].parentNode.replaceChild(m,b[i])}catch(x){}}a=r.querySelectorAll("input,textarea,select");b=c.querySelectorAll("input,textarea,select");for(i=0;i<a.length&&i<b.length;i++){var u=a[i],w=b[i];if(u.tagName==="TEXTAREA")w.textContent=u.value;else if(u.tagName==="SELECT"){for(j=0;j<u.options.length&&j<w.options.length;j++){if(u.options[j].selected)w.options[j].setAttribute("selected","");else w.options[j].removeAttribute("selected")}}else if(u.type==="checkbox"||u.type==="radio"){if(u.checked)w.setAttribute("checked","");else w.removeAttribute("checked")}else w.setAttribute("value",u.value)}b=c.querySelectorAll("script,link,meta,base,iframe,frame,frameset,object,embed,portal,fencedframe");for(i=b.length-1;i>=0;i--)b[i].parentNode.removeChild(b[i]);h="<!doctype html>"+c.outerHTML}catch(x){h=""}send({type:"still",html:h.length>16000000?"":h})};
var oops=function(m){var el=document.getElementById("rv-error");if(el){el.style.display="block";el.textContent=String(m).slice(0,400)}send({type:"error",msg:String(m).slice(0,400)})};
var told=null,hush=0,pend=null;var msg=function(x){try{return x&&typeof x==="object"&&x.message!==undefined?(x.name?x.name+": ":"")+x.message:String(x)}catch(e){return "error"}};
var tell=function(x){if(told!==null&&x===told)return;var m=msg(x);told=x;hush++;setTimeout(function(){hush=0;told=null},0);oops(m)};
var keep=function(x){if(pend===null){pend=msg(x);setTimeout(function(){pend=null},0)}};
var guard=function(f){if(typeof f!=="function"||f._rvg)return f;var g=function(){try{return f.apply(this,arguments)}catch(x){tell(x);throw x}};g._rvg=1;g._rvf=f;return g};
var soft=function(f){if(typeof f!=="function"||f._rvg)return f;var g=function(){try{return f.apply(this,arguments)}catch(x){keep(x);throw x}};g._rvg=1;return g};
var RO=window.ResizeObserver;if(RO){var DRO=function(cb){cb=guard(cb);var q=null,o=Reflect.construct(RO,[function(en){var later=!q;q=(q||[]).filter(function(a){return !en.some(function(b){return b.target===a.target})}).concat(Array.prototype.slice.call(en));if(later)requestAnimationFrame(function(){var x=q;q=null;cb.call(o,x,o)})}],new.target||DRO);return o};DRO.prototype=RO.prototype;window.ResizeObserver=DRO}
window.addEventListener("error",function(e){var m=e.message||"error";if(/^ResizeObserver loop/.test(m))return;if(/^Script error\.?$/.test(m)){if(hush)return;m=pend!==null?pend:"Script error: the page's top-level script or a handler written in the HTML (onclick=\"…\") threw, and this engine hides the message. Look there for a typo or a call on something undefined.";pend=null}oops(m)});
window.addEventListener("unhandledrejection",function(e){oops(e.reason==null?"error":msg(e.reason))});
["setTimeout","setInterval","requestAnimationFrame","queueMicrotask"].forEach(function(n){var o=window[n];if(o)window[n]=function(f){var a=Array.prototype.slice.call(arguments);a[0]=guard(f);return o.apply(window,a)}});
["MutationObserver","IntersectionObserver"].forEach(function(n){var O=window[n];if(!O)return;var W=function(cb,opt){return Reflect.construct(O,[guard(cb),opt],new.target||W)};W.prototype=O.prototype;window[n]=W});
[window,window.Document&&Document.prototype,window.HTMLElement&&HTMLElement.prototype,window.HTMLBodyElement&&HTMLBodyElement.prototype,window.SVGElement&&SVGElement.prototype,window.FileReader&&FileReader.prototype,window.MediaQueryList&&MediaQueryList.prototype,window.Animation&&Animation.prototype].forEach(function(P){if(!P)return;Object.getOwnPropertyNames(P).forEach(function(k){if(!/^on[a-z]+$/.test(k))return;var d=Object.getOwnPropertyDescriptor(P,k);if(!d||!d.set||!d.configurable)return;Object.defineProperty(P,k,{configurable:true,enumerable:d.enumerable,get:function(){var v=d.get.call(this);return v&&v._rvf||v},set:function(f){d.set.call(this,guard(f))}})})});
var EP=window.EventTarget&&EventTarget.prototype;if(EP){var wm=new WeakMap(),ad=EP.addEventListener,rm=EP.removeEventListener;EP.addEventListener=function(t,f,o){if(typeof f==="function"){var g=wm.get(f);if(!g){g=guard(f);wm.set(f,g)}f=g}return ad.call(this,t,f,o)};EP.removeEventListener=function(t,f,o){return rm.call(this,t,typeof f==="function"&&wm.get(f)||f,o)}}
Object.defineProperty(rv,"_wrap",{value:function(){Object.keys(rv).forEach(function(k){var f=rv[k];if(typeof f!=="function"||f._rvg)return;var g=function(){var r;try{r=f.apply(this,arguments)}catch(x){keep(x);throw x}if(r&&Object.getPrototypeOf(r)===Object.prototype)Object.keys(r).forEach(function(j){if(typeof r[j]==="function")r[j]=soft(r[j])});return r};g._rvg=1;for(var p in f)g[p]=f[p];rv[k]=g})}});
document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=a.getAttribute("href")||"";if(h.charAt(0)==="#")return;e.preventDefault();if(/^https?:\/\//i.test(h))send({type:"link",href:h})},true);
var go=function(){size();if(window.ResizeObserver){var ro=new ResizeObserver(size);ro.observe(document.documentElement);if(document.body)ro.observe(document.body)}setTimeout(size,50);setTimeout(size,400);setTimeout(size,1400)};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",go);else go();
send({type:"ready"});
})();"##;

/// The document a frame loads: Renviel's look, the bridge, then the agent's code.
#[cfg(test)]
pub fn page(title: &str, code: &str, light: bool) -> String {
    page_with(title, code, None, light)
}

/// [`page`] with the visual's data as `rv.files` (JSON with every `<` escaped,
/// so a file's text can't end the script)
#[cfg(test)]
pub fn page_with(title: &str, code: &str, data: Option<&std::collections::BTreeMap<String, String>>, light: bool) -> String {
    let json = data.and_then(|d| serde_json::to_string(d).ok());
    page_json(title, code, [json.as_deref(), None, None], light)
}

/// `json` is `rv.files`, `rv.data` and the kept `rv.state`:
/// JSON with every `<` escaped, so no text in them can end the script
fn page_json(title: &str, code: &str, json: [Option<&str>; 3], light: bool) -> String {
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    let files = ["files", "data", "_s"]
        .iter()
        .zip(json)
        .filter_map(|(k, j)| j.map(|j| format!("<script>rv.{k}={};</script>", j.replace('<', "\\u003c"))))
        .collect::<String>();
    format!(
        "<!doctype html><html lang=\"en\"{cls}><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{csp}\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{title}</title><style>{KIT}</style><script>{BOOT}</script><script>{CHART}</script>{files}</head><body>{code}<div id=\"rv-error\"></div></body></html>",
        cls = if light { " class=\"light\"" } else { "" },
        csp = CSP,
        title = esc(title),
    )
}

/// The scheme's answer: `/<session>/<id>?theme=light|dark[&v=<version>]`.
pub fn respond(uri: &str) -> (u16, String) {
    let Ok(url) = tauri::Url::parse(uri) else { return (400, String::new()) };
    let mut parts = url.path().trim_matches('/').split('/');
    let (Some(session), Some(id), None) = (parts.next(), parts.next(), parts.next()) else {
        return (404, String::new());
    };
    let light = url.query_pairs().any(|(k, v)| k == "theme" && v == "light");
    let version = url.query_pairs().find(|(k, _)| k == "v").and_then(|(_, v)| v.parse::<u32>().ok());
    match read(session, id, version) {
        Some(v) => (200, framed_only(&v.page(light))),
        None => (404, String::new()),
    }
}

/// Stops a visual the app's scheme serves when it is the top-level document:
/// it belongs in the chat's sandboxed frame, and a webview taken to it at the
/// top would give the agent's script the app's IPC
/// (the command check in browser::deny_panes is the main guard). The first
/// thing in the document, before the agent's code is even parsed. The copies
/// "open in browser" / "save" write run no script (`still_copy`).
const FRAMED_ONLY: &str = "<script>if(window.top===window){window.stop();document.documentElement.innerHTML=\"\";throw new Error(\"a visual runs only in the chat\")}</script>";

fn framed_only(page: &str) -> String {
    match page.find("<head>") {
        Some(i) => format!("{}{FRAMED_ONLY}{}", &page[..i + "<head>".len()], &page[i + "<head>".len()..]),
        None => format!("{FRAMED_ONLY}{page}"),
    }
}

// ---- the tool ---------------------------------------------------------------

/// What show_visual is for, in two sentences: the start of its description.
pub const SHORT: &str = "Shows an interactive visual in the chat, right where you call it: a chart, a diagram, an explorable explanation with sliders, a small calculator, a dashboard of numbers. Use it whenever the person asks for a chart, graph, plot, diagram or anything interactive (instead of writing a file or answering in text), and whenever something they can look at or play with explains better than text; not for plain lists.";

/// The guide to writing one: what `visual_guide` answers, and the
/// `renviel:visual` skill's SKILL.md body.
pub const GUIDE: &str = r##"## The page
`code` is an HTML fragment (or a single `<svg>`); inline `<style>` and `<script>` work. There is NO network: no external scripts, libraries, fonts, images or fetch. Draw with SVG, canvas or the DOM and put the data inline (or name files with `data_files`). It runs isolated. The width follows the chat column (about 700 px, narrower on small windows: make it responsive); the height grows with the content. Up to 600 KB. After calling it, say in a sentence or two what to try; don't repeat its content as text.

## The look
It already has Renviel's look: the CSS variables `--rv-fg`, `--rv-muted`, `--rv-border`, `--rv-card`, `--rv-accent`, `--rv-ok`, `--rv-warn`, `--rv-bad` and chart series `--rv-s1` … `--rv-s10` follow the app's light / dark theme live. Use them instead of fixed colours; the background is the chat's, leave it transparent. Styled for you: `.rv-card`, `.rv-head` (a heading row: `<div class="rv-head"><h3>…</h3><span class="rv-muted">…</span></div>`), `.rv-divider`, `.rv-grid` (responsive columns), `.rv-row`, `.rv-stack`, `.rv-stat` with `.rv-value` and `.rv-label` (and `.rv-delta.rv-ok` / `.rv-bad` for a change), `.rv-muted`, `.rv-tag` (`.rv-ok` / `.rv-warn` / `.rv-bad` tint it, `.rv-live` adds a pulsing dot), `.rv-seg` (segmented buttons; mark the chosen one `aria-pressed="true"`), `.rv-tabs` (buttons with `aria-selected`), `.rv-meter` (`<div class="rv-meter" style="--rv-v:40%"><i></i></div>`, plus `.rv-ok` / `.rv-warn` / `.rv-bad`), `.rv-note` (a callout), `.rv-steps` (an `<ol>`; `li.rv-done` is checked, `li.rv-now` pulses), `.rv-timeline` (`<ul>` of `<li><time>…</time>…</li>`), details/summary, kbd, button and `button.primary`, `input[type=range]`, select, table, h1–h3. Motion stops when the person asks for less of it.

## Charts
Use the built-in helper instead of drawing axes by hand (axes, ticks, tooltips, a clickable legend, responsive width, theme colours and the motion are done; data is an array of objects): `rv.bar(el, {data, x: "month", y: "sales" or ["a","b"], stacked, percent, horizontal, labels, format, head, avg, ref, highlight})` (`percent` stacks each bar to 100%, `labels` writes each value over its bar, `highlight: "Nov"` (a list, or a function(row, i)) keeps those bars and fades the rest: use it to make some stand out instead of colouring bars by hand), `rv.hbar(el, {data, label, value, format, highlight})` (a ranked list with long names), `rv.line` / `rv.area(el, {data, x, y, format, stacked, head, avg, ref})` (a crosshair glides over the points and names every series), `rv.combo(el, {data, x, bars: "orders", line: "rate", format, lineFormat})` (bars and a line on its own right axis), `rv.scatter(el, {data, x, y, label, size, group})`, `rv.pie(el, {data, label, value, donut: true, center, centerLabel})` / `rv.donut` (the slice pointed at steps out; a donut rolls its value into the middle), `rv.heatmap(el, {data, x, y, value})`, `rv.calendar(el, {data, date, value})` (a year of days), `rv.histogram(el, {values, bins})`, `rv.waterfall(el, {data, label, value})` (rows with `total: true` show the running total), `rv.funnel(el, {data, label, value})`, `rv.radar(el, {data, label, axes: ["speed","cost",…]})`, `rv.treemap(el, {data, label, value})`, `rv.gantt(el, {data, label, start, end, progress, group})` (numbers or dates), `rv.gauge(el, {value, min, max, label, format, thresholds: [.7, .9]})`, `rv.rings(el, {data, label, value, max})`, `rv.bullet(el, {data, label, value, target, max})` (progress toward a target), `rv.boxplot(el, {data: [{label, values: [numbers]}]})`, `rv.dumbbell(el, {data, label, a: "before", b: "after", format})`, `rv.table(el, {data, columns: [{key, label, format, bar: true, tone: {ok: "ok", failed: "bad"}}]})` (sortable, a bar in a number column, a tag for a status), `rv.tree(el, {data: {name, children, value}})`, `rv.flow(el, {nodes: [{id, label, sub, tone: "ok"|"warn"|"bad"|"accent", shape: "pill"}], edges: [[from, to, label]]})` (a flowchart laid out for you: use it instead of drawing boxes and arrows by hand), `rv.sparkline(el, [numbers])`. On a bar or line chart `head: {label: "Daily average", value: "avg" | "sum" | "last" | a number, unit: "min", sub: "Sep 15–21"}` puts a big headline over it that rolls to the bar or point being pointed at (one series needs no tooltip then); `avg: true` draws a dashed average line with its value, `ref: {value, label}` (or a list) a target line. Every chart can be walked with the arrow keys. A number that counts up: `rv.count(el, 1234, {format})`, or any element with `data-rv-count="1234"`; one that rolls like a drum, digit by digit, and rolls on to each new value: `rv.roll(el, 1234, {format})` again, or `data-rv-roll="1234"` (change the attribute and it rolls). Use `update(data)` (or `update(data, {head})` when the headline changes too, a period switch) for new data instead of drawing a new chart: bars, lines, slices, ticks and rows move from where they were to their new places. `el` is an element or a selector; `format` is "num", "pct" (0..1), "dur" (ms), "bytes" or a function; each returns `{update(data)}`. `rv.fmt(value, format)` formats in the person's language; `rv.color(i)` is series i.

## Data, updates, state, questions
- `data_files`: csv / tsv / json / ndjson / txt files in the session's folders (relative paths); their text is `rv.files["<name>"]`. 2 MB each, 5 MB in all.
- `data`: any JSON, read as `rv.data`; `rv.onData(fn)` runs fn with it now and whenever update_visual sends new data, without reloading.
- To change a visual you showed, call update_visual with its id (new `code`, new `data`, or both) instead of showing a new one; the person can step back through its versions.
- `rv.state.get()` and `rv.state.set(obj)` keep a small JSON (16 KB) for the visual across reloads and app restarts: keep slider positions and choices there.
- `rv.send(text)` puts text in the person's message box (never sends it), only from a click handler of theirs, once per click, 2000 characters at most: use it for buttons like "Ask about this row".

## Example
```html
<div class="rv-card"><h3>Weekly sales</h3><div id="c"></div>
<input type="range" id="w" min="1" max="12"></div>
<script>
const chart = rv.bar("#c", { data: [], x: "week", y: "sales", format: "num" });
const w = document.getElementById("w");
const draw = () => chart.update((rv.data || []).slice(0, +w.value));
w.value = rv.state.get().weeks ?? 8;
w.oninput = () => { rv.state.set({ weeks: +w.value }); draw(); };
rv.onData(draw);
</script>
```
"##;

/// The `renviel:visual` skill's SKILL.md: YAML front matter, then the guide.
pub fn skill_md() -> String {
    format!("---\nname: visual\ndescription: How to draw with Renviel's show_visual and update_visual: the page's rules, Renviel's look (CSS variables, styled parts), the chart helper (rv.bar, rv.line…), data files, updates, kept state and questions to the message box, with an example. Read it before showing a visual.\n---\n\n# Visuals in Renviel\n\n{GUIDE}")
}

/// The rest of show_visual's description, the same for every client: where
/// the guide is. Measured 2026-12-09: the guide rode in the description for
/// every client but one that listed skills (6.3k characters, about 1.6k tokens
/// on every model request of every turn with these tools, 43% of the whole
/// list); as visual_guide's answer it is read only when a visual is drawn,
/// and stays in the conversation for the next one.
pub const POINTER: &str = " Before your first visual in a conversation, call visual_guide (the renviel:visual skill is the same text): the page's rules, Renviel's look, the chart helper rv.bar / rv.line…, data and updates.";

pub fn tools() -> Vec<Value> {
    let description = format!("{SHORT}{POINTER}");
    vec![json!({
        "name": "show_visual",
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "a short title shown above it"},
                "code": {"type": "string", "description": "the HTML fragment or SVG"},
                "data_files": {"type": "array", "items": {"type": "string"}, "description": "csv / tsv / json / ndjson / txt files in the session's folders (relative paths) to read instead of pasting data: their text is rv.files[\"<name>\"] in the page; 2 MB each, 5 MB in all"},
                "data": {"description": "JSON the page reads as rv.data (and rv.onData); update_visual can send new data later. 1 MB at most"}
            },
            "required": ["title", "code"]
        },
        // it draws in the chat and reads the session's own files: nothing of
        // the person's changes, and Claude Code's plan mode refuses an MCP tool
        // without the hint (read-only turns get the visual tools)
        "annotations": {"readOnlyHint": true}
    }), json!({
        "name": "visual_guide",
        "description": "Returns the guide to writing show_visual's page: the page's rules, Renviel's look (CSS variables, styled parts), the chart helper (rv.bar, rv.line…), data files, updates, kept state, with an example. Call it once before your first visual.",
        "inputSchema": {"type": "object", "properties": {}},
        "annotations": {"readOnlyHint": true}
    }), json!({
        "name": "update_visual",
        "description": "Changes a visual you showed with show_visual, in the same card (the person can step back through its versions): new `code`, new `data`, or both. With data only, the page isn't reloaded: rv.data changes and every rv.onData(fn) runs with it, so sliders and scroll stay where they are. Prefer this to a second show_visual when you iterate on one.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "the visual's id: what follows the slash in the renviel-visual:<session>/<id> show_visual returned"},
                "code": {"type": "string", "description": "the new HTML fragment or SVG (omit to keep the code)"},
                "data": {"description": "the new rv.data (omit to keep it)"},
                "title": {"type": "string", "description": "a new title (omit to keep it)"}
            },
            "required": ["id"]
        },
        "annotations": {"readOnlyHint": true}
    })]
}

pub fn is_tool(name: &str) -> bool {
    matches!(name, "show_visual" | "update_visual" | "visual_guide")
}

/// `folders`: the session's folder and its extra folders (`data_files` are
/// read from them only); None = no session folder known (no data files)
pub fn call(name: &str, session: &str, args: &Value, folders: Option<(PathBuf, Vec<PathBuf>)>) -> Result<String, String> {
    if name == "update_visual" {
        return call_update(session, args);
    }
    if name == "visual_guide" {
        return Ok(GUIDE.to_string());
    }
    let title = args.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let code = args.get("code").and_then(Value::as_str).ok_or("code is required")?;
    let title: String = title.chars().filter(|c| !c.is_control()).take(MAX_TITLE).collect();
    let names: Vec<String> = args.get("data_files").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
    let data = match (&folders, names.is_empty()) {
        (_, true) => None,
        (Some((w, extra)), false) => Some(read_data_files(&names, w, extra)?),
        (None, false) => return Err("data_files need the session's folder".into()),
    };
    let id = put_with(session, if title.is_empty() { "Visual" } else { &title }, code, data.as_ref(), args.get("data").filter(|v| !v.is_null()))?;
    Ok(shown_line(session, &id, &title, crate::no_webrtc::refused_everywhere().as_ref()))
}

/// show_visual's answer. The chat reads the visual and its title from the
/// `(renviel-visual:<session>/<id>) titled "…"` part, so the card is drawn
/// either way; when this computer's web view can't show visuals
/// (no_webrtc.rs) the agent is told it wasn't drawn, and why.
fn shown_line(session: &str, id: &str, title: &str, refused: Option<&crate::no_webrtc::Refused>) -> String {
    match refused {
        None => format!(
            "Shown in the chat (renviel-visual:{session}/{id}) titled \"{title}\". It runs isolated with no network; if it shows an error, call show_visual again with the fix."
        ),
        Some(why) => format!(
            "Not drawn: kept in the chat (renviel-visual:{session}/{id}) titled \"{title}\", but {}. The person sees a note in its place that says what to update; the visual shows once they have. Tell them in text what it would have shown, and don't call show_visual again for it.",
            why.for_agent()
        ),
    }
}

fn call_update(session: &str, args: &Value) -> Result<String, String> {
    // the id alone, or what show_visual returned around it
    let raw = args.get("id").and_then(Value::as_str).ok_or("id is required")?;
    let id = raw.trim().trim_end_matches(')').rsplit('/').next().unwrap_or("").trim();
    let code = args.get("code").and_then(Value::as_str);
    let data = args.get("data").filter(|v| !v.is_null());
    let version = update(session, id, code, data, args.get("title").and_then(Value::as_str))?;
    if let Some(app) = APP.get() {
        // the card shows it at once; with data only, without reloading
        let data_only = code.is_none();
        let _ = app.emit("visual-updated", json!({"session": session, "id": id, "version": version, "dataOnly": data_only, "data": if data_only { data.cloned() } else { None }}));
    }
    // not the renviel-visual: form, so the chat draws no second card
    Ok(match crate::no_webrtc::refused_everywhere() {
        None => format!("Updated in place (renviel-visual-update:{session}/{id}), now version {version}. The card already shows it; if it shows an error, call update_visual again with the fix."),
        Some(why) => format!("Updated in place (renviel-visual-update:{session}/{id}), now version {version}, but not drawn: {}. Tell the person in text what changed.", why.for_agent()),
    })
}

// ---- commands -----------------------------------------------------------------

/// The page itself (the browser mock draws it in a srcdoc).
#[tauri::command(async)]
pub fn visual_page(session_id: String, id: String, light: bool, version: Option<u32>) -> Result<String, String> {
    let v = read(&session_id, &id, version).ok_or("visual:missing")?;
    Ok(v.page(light))
}

/// The code as the agent wrote it, for the chat's Code panel: shown as text,
/// never run there. `version` None = the newest.
#[tauri::command(async)]
pub fn visual_code(session_id: String, id: String, version: Option<u32>) -> Result<Value, String> {
    let v = read(&session_id, &id, version).ok_or("visual:missing")?;
    Ok(json!({"title": v.title, "code": v.code}))
}

/// Keeps what the visual's page passed to `rv.state.set`; the card
/// sends it, for its own visual.
#[tauri::command(async)]
pub fn visual_state_set(session_id: String, id: String, json: String) -> Result<(), String> {
    set_state(&session_id, &id, &json)
}

/// A visual's title, when it exists (its window).
pub fn title_of(session: &str, id: &str) -> Option<String> {
    read(session, id, None).map(|v| v.title)
}

/// How many versions a visual has and its title now.
fn info(session_id: &str, id: &str) -> Result<Value, String> {
    let v = read(session_id, id, None).ok_or("visual:missing")?;
    Ok(json!({"versions": v.versions, "title": v.title}))
}

/// [`info`], and `refused`: why the scheme won't serve this visual to the
/// asking webview (no_webrtc.rs `Refused`), else null. The card then shows
/// that in the person's language instead of the frame, and no still copy.
#[tauri::command(async)]
pub fn visual_info<R: tauri::Runtime>(webview: tauri::Webview<R>, session_id: String, id: String) -> Result<Value, String> {
    let mut v = info(&session_id, &id)?;
    v["refused"] = crate::no_webrtc::refused(webview.label()).map_or(Value::Null, |r| r.to_json());
    Ok(v)
}

/// The file "Save as HTML" writes: the page as the card's frame drew it
/// (`html`, BOOT's `still`), made a `still_copy`.
#[tauri::command(async)]
pub fn visual_still(session_id: String, id: String, html: String) -> Result<String, String> {
    let title = title_of(&session_id, &id).ok_or("visual:missing")?;
    still_copy(&title, &html)
}

/// "Open in browser": a `still_copy` under ~/.renviel/tmp/visuals, opened
/// by the system.
#[tauri::command(async)]
pub fn visual_open(session_id: String, id: String, html: String) -> Result<(), String> {
    let copy = visual_still(session_id, id.clone(), html)?;
    let tmp = crate::store::app_dir().join("tmp").join("visuals");
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    // `id` is a plain segment: `title_of` found the visual by it
    let path = tmp.join(format!("{id}.html"));
    std::fs::write(&path, copy).map_err(|e| e.to_string())?;
    crate::shell_open(&path.to_string_lossy()).map_err(|e| e.to_string())
}

/// The most a still copy may hold (BOOT's `still` sends nothing larger).
const STILL_MAX: usize = 16_000_000;

/// A still copy's policy: no script, no fetch, no loads.
pub const STILL_CSP: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";

/// A visual as a file for a browser (opened, or saved as HTML). The agent's
/// script never runs there: in the person's own browser Renviel can't turn
/// WebRTC off, and no policy a page can carry covers it, so a running copy
/// could send its data out through a STUN/TURN server it names
/// (before that, as a top-level page, `location.href` carried
/// `rv.files` off the machine). So the copy is the page as the card's frame
/// drew it (BOOT's `still`: scripts taken out, canvases as PNG images, form
/// values kept) in an `<iframe sandbox srcdoc>` without `allow-scripts`, of a
/// page under `STILL_CSP` (the srcdoc document inherits it). `html` comes
/// from the frame, so it is untrusted: its own script can answer `still`, or
/// add elements before BOOT's clone. No policy covers a link hint
/// (`<link rel=preconnect>` made Chrome 158 connect to the host it names
/// from such a copy), so every `<link`, `<meta`,
/// `<base` and `<script` tag in it, and every tag that makes a nested
/// document (`<iframe`, `<frame`, `<object`, `<embed`…, whose `srcdoc` would
/// turn an encoded `&lt;link` back into a tag), is made text first
/// (`defuse_tags`), and BOOT's `still` leaves those elements out of an honest
/// page. What stays is one document, parsed once, under `STILL_CSP`: nothing
/// in it runs or loads, and no element in it names a host for a hint. A link
/// keeps its address (a click in the frame is refused by `frame-src 'none'`).
/// Inside that frame it can only be drawn. A
/// visual stays interactive in the app (the card, full screen, its own
/// window).
pub fn still_copy(title: &str, html: &str) -> Result<String, String> {
    if html.trim().is_empty() || html.len() > STILL_MAX {
        return Err("visual:still".into());
    }
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    let html = defuse_tags(html);
    Ok(format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{STILL_CSP}\"><meta http-equiv=\"x-dns-prefetch-control\" content=\"off\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{t}</title><style>html,body{{margin:0;height:100%}}iframe{{display:block;border:0;width:100%;height:100%}}</style></head><body><iframe sandbox=\"\" title=\"{t}\" srcdoc=\"{doc}\"></iframe></body></html>",
        t = esc(title),
        doc = esc(&html),
    ))
}

/// Tags a still copy never holds: a link hint, a refresh, a base address, a
/// script, and anything that makes a document of its own inside it (an
/// `<iframe srcdoc>` decodes its attribute into markup once more, so a
/// `&lt;link` there would be a live tag again).
const DEFUSED: [&str; 11] = ["link", "meta", "base", "script", "iframe", "frame", "frameset", "object", "embed", "portal", "fencedframe"];

/// Every `<` that opens one of `DEFUSED` (any case, in any context, as the HTML tokenizer
/// reads a tag name: up to white space, `/` or `>`, or the end) becomes
/// `&lt;`, so the parser sees text there. Elsewhere `&lt;` reads back as the
/// same `<` (an attribute value, text), so nothing else changes; inside a
/// `<style>` it is a stray `&lt;` in CSS. End tags (`</link`) stay: they make
/// nothing.
fn defuse_tags(html: &str) -> String {
    let b = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    for (at, _) in html.match_indices('<') {
        let rest = &b[at + 1..];
        let opens = DEFUSED.iter().any(|name| {
            rest.len() >= name.len()
                && rest[..name.len()].eq_ignore_ascii_case(name.as_bytes())
                && rest.get(name.len()).is_none_or(|c| matches!(c, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ' | b'/' | b'>'))
        });
        if opens {
            out.push_str(&html[last..at]);
            out.push_str("&lt;");
            last = at + 1;
        }
    }
    out.push_str(&html[last..]);
    out
}

/// A visual's page for `no_webrtc`'s real-Chromium probe: a nested `srcdoc`
/// frame (where BOOT's removal doesn't reach) makes an `RTCPeerConnection`
/// with a STUN and a TURN-over-TCP server at the given loopback ports, and a
/// second pair of them is handed a remote candidate at the STUN port, so
/// connectivity checks would go there too. It reports to the top.
#[cfg(test)]
pub fn chromium_probe_page(stun: u16, turn: u16) -> String {
    let code = r#"<script>
var k=document.createElement("iframe");
k.srcdoc="<body><script>var o=function(s){top.postMessage(s,'*')};try{var pc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:STUN'},{urls:'turn:127.0.0.1:TURN?transport=tcp',username:'u-secret',credential:'c'}]});pc.createDataChannel('x');pc.createOffer().then(function(d){return pc.setLocalDescription(d)}).then(function(){o('nested:sld')},function(e){o('nested:err '+e)});var a=new RTCPeerConnection({}),b=new RTCPeerConnection({});a.createDataChannel('y');a.createOffer().then(function(f){return a.setLocalDescription(f).then(function(){return b.setRemoteDescription(f)})}).then(function(){return b.createAnswer()}).then(function(n){return b.setLocalDescription(n).then(function(){return a.setRemoteDescription({type:'answer',sdp:n.sdp.replace(/(a=mid:[^\\r\\n]*\\r\\n)/,'$1a=candidate:1 1 udp 2122260223 127.0.0.1 STUN typ host\\r\\n')})})}).then(function(){o('remote:set')},function(e){o('remote:err '+e)})}catch(e){o('nested:throw '+e)}<\/script>";
document.body.appendChild(k);
</script>"#;
    page("probe", &code.replace("STUN", &stun.to_string()).replace("TURN", &turn.to_string()), false)
}

/// A visual's page for `no_webrtc`'s real-WebKit probe: its frame types into
/// a field, draws on a canvas, says what it has, and nests a `srcdoc` frame
/// that tries WebRTC and reports to the top. Both hold link hints (static
/// and added by script) to a listener at the loopback `port`; the STUN
/// server is a loopback one too, so a probe run looks up no host name.
#[cfg(all(test, target_os = "macos"))]
pub fn probe_page(port: u16) -> String {
    let code = r#"<link rel="preconnect" href="http://127.0.0.1:PORT/visual"><link rel="dns-prefetch" href="http://127.0.0.1:PORT/"><canvas id="c" width="20" height="20"></canvas><input id="i" value="a"><script>
document.getElementById("i").value="typed";
document.getElementById("c").getContext("2d").fillRect(0,0,10,10);
var l=document.createElement("link");l.rel="preconnect";l.href="http://127.0.0.1:PORT/visual-script";document.head.appendChild(l);
parent.postMessage(JSON.stringify({frame:typeof RTCPeerConnection,md:typeof navigator.mediaDevices,speech:typeof webkitSpeechRecognition}),"*");
var k=document.createElement("iframe");
k.srcdoc="<head><link rel=preconnect href='http://127.0.0.1:PORT/nested'></head><body><script>var l=document.createElement('link');l.rel='preconnect';l.href='http://127.0.0.1:PORT/nested-script';document.head.appendChild(l);var r={nested:typeof RTCPeerConnection,created:false};var o=function(){parent.parent.postMessage(JSON.stringify(r),'*')};try{var pc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:9'}]});r.created=true;pc.createDataChannel('x');pc.createOffer().then(function(d){return pc.setLocalDescription(d)}).then(function(){r.sld=true;o()},function(e){r.sld=String(e);o()})}catch(e){o()}<\/script>";
document.body.appendChild(k);
</script>"#;
    page("probe", &code.replace("PORT", &port.to_string()), false)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The guide is visual_guide's answer, never in a description: the three
    /// tools cost the model about 600 tokens on every request, not 2.1k
    /// (2026-12-09: 8.3k characters with the guide inside, 2.4k without).
    #[test]
    fn the_guide_is_an_answer_not_a_description() {
        let list = tools();
        let names: Vec<&str> = list.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(names, ["show_visual", "visual_guide", "update_visual"]);
        assert!(names.iter().all(|n| is_tool(n)));
        let all = Value::Array(list.clone()).to_string();
        assert!(!all.contains("rv.heatmap") && !all.contains("rv.state.get()"), "no part of the guide in a description");
        assert!(all.len() < 2_600, "{}", all.len());
        assert!(list[0]["description"].as_str().unwrap().contains("call visual_guide"));
        assert_eq!(call("visual_guide", "any", &json!({}), None).unwrap(), GUIDE);
        assert!(skill_md().ends_with(GUIDE), "the skill is the same text");
    }

    /// A copy for the browser runs no script, so neither
    /// a navigation nor WebRTC (which no policy covers, and which Renviel
    /// can't turn off in the person's browser) can take a visual's data out
    #[test]
    fn the_browser_copy_runs_no_script() {
        let still = r#"<!doctype html><html class="rv-still"><head><title>x</title></head><body><p title="a&b">x</p><svg><rect/></svg><input value="typed"></body></html>"#;
        let copy = still_copy("T \"<x>\"", still).unwrap();
        // the outer page: the policy, one frame with no permission at all
        assert!(copy.contains(&format!("content=\"{STILL_CSP}\"")), "{copy}");
        for d in ["default-src 'none'", "script-src 'none'", "connect-src 'none'", "frame-src 'none'", "img-src data: blob:"] {
            assert!(STILL_CSP.contains(d), "{d}");
        }
        assert!(!STILL_CSP.contains("script-src 'unsafe-inline'"));
        assert_eq!(copy.matches("<iframe").count(), 1);
        assert!(copy.contains("<iframe sandbox=\"\" "), "{copy}");
        assert!(!copy.contains("allow-"), "the frame may do nothing: no scripts, popups, forms, navigation");
        assert!(!copy.contains("<script"), "nothing of the copy's own runs");
        assert!(copy.contains("<title>T &quot;&lt;x&gt;&quot;</title>"));
        // the srcdoc attribute holds the drawn page, back as it was
        let start = copy.find("srcdoc=\"").unwrap() + 8;
        let end = start + copy[start..].find('"').unwrap();
        let back = copy[start..end].replace("&quot;", "\"").replace("&gt;", ">").replace("&lt;", "<").replace("&amp;", "&");
        assert_eq!(back, still);
        // even a page that still holds a script (the frame's own script
        // answers `still`) lands in the frame that runs none
        let hostile = still_copy("T", "<script>new RTCPeerConnection({iceServers:[{urls:'stun:x.example'}]})</script>\"><script>1</script>").unwrap();
        assert_eq!(hostile.matches("<script").count(), 0, "{hostile}");
        assert_eq!(hostile.matches("<iframe").count(), 1);
        assert!(still_copy("T", " ").is_err());
        assert!(still_copy("T", &"x".repeat(STILL_MAX + 1)).is_err());
        // BOOT never sends more than the backend takes
        assert!(BOOT.contains(&format!("h.length>{STILL_MAX}?\"\":h")));
        // both ways a copy leaves the app take the drawn page, never the page itself
        let src = include_str!("visuals.rs");
        let cmds = &src[src.find("pub fn visual_still(").unwrap()..src.find("/// The most a still copy may hold").unwrap()];
        assert!(cmds.contains("still_copy(&title, &html)") && cmds.contains("let copy = visual_still(session_id, id.clone(), html)?"), "{cmds}");
        assert!(!cmds.contains(".page("), "{cmds}");
        let card = include_str!("../../src/components/VisualCard.tsx");
        let saving = &card[card.find("const save = async").unwrap()..];
        assert!(saving[..saving.find("pickSavePath").unwrap()].contains("invoke<string>(\"visual_still\""), "a saved copy is the still copy");
        assert!(card.contains("invoke(\"visual_open\", { sessionId: session, id, html: await still() })"));
    }

    /// An agent's own ResizeObserver calls back on the next frame, with one
    /// entry per element it watches; the old message filter stays for the
    /// engines that still name the loop
    #[test]
    fn boot_defers_every_resize_observer() {
        let at = BOOT.find("var RO=window.ResizeObserver").expect("the next-frame observer");
        assert!(at < BOOT.find("var go=").unwrap(), "in place before anything observes");
        let ro = &BOOT[at..BOOT[at..].find('\n').unwrap() + at];
        assert!(ro.contains("requestAnimationFrame") && ro.contains("window.ResizeObserver=DRO") && ro.contains("DRO.prototype=RO.prototype"), "{ro}");
        assert!(ro.contains("b.target===a.target"), "entries for another element aren't dropped: {ro}");
        assert!(BOOT.contains("if(/^ResizeObserver loop/.test(m))return;"));
    }

    /// WebKit gives a sandboxed frame's error listener a bare "Script error."
    /// for every error the agent's code throws (an opaque origin): BOOT runs
    /// the page's callbacks and the chart helpers inside a guard that reports
    /// the real message, rethrows, and hushes the bare one that follows; what
    /// stays hidden (the top-level script, an inline handler) is named
    #[test]
    fn boot_names_errors_webkit_would_hide() {
        let guard = BOOT.find("var guard=function(f)").expect("the guard");
        assert!(BOOT.find("var oops=").unwrap() < guard && guard < BOOT.find("var RO=window.ResizeObserver").unwrap());
        assert!(BOOT.contains("try{return f.apply(this,arguments)}catch(x){tell(x);throw x}"), "reports and rethrows");
        assert!(BOOT.contains("setTimeout(function(){hush=0;told=null},0)"));
        assert!(BOOT.contains("var DRO=function(cb){cb=guard(cb);") && BOOT.contains("],new.target||DRO);return o};"), "a subclass stays one");
        // a helper's error may still be caught by the agent's code: kept, and
        // shown only when the bare event says it got away
        assert!(BOOT.contains("catch(x){keep(x);throw x}") && BOOT.contains("m=pend!==null?pend:"));
        assert!(BOOT.contains("try{return x&&typeof x===\"object\"") && BOOT.contains("catch(e){return \"error\"}"), "a value String() refuses");
        let wraps = &BOOT[BOOT.find("[\"setTimeout\",\"setInterval\",\"requestAnimationFrame\",\"queueMicrotask\"]").expect("timers")..BOOT.find("var go=").unwrap()];
        assert!(wraps.contains("[\"MutationObserver\",\"IntersectionObserver\"]") && wraps.contains("Reflect.construct(O,[guard(cb),opt],new.target||W)"), "{wraps}");
        // `el.onclick = fn` and the like
        assert!(wraps.contains("if(!/^on[a-z]+$/.test(k))return;") && wraps.contains("set:function(f){d.set.call(this,guard(f))}"), "{wraps}");
        assert!(wraps.contains("get:function(){var v=d.get.call(this);return v&&v._rvf||v}") && BOOT.contains("g._rvg=1;g._rvf=f;return g"), "el.onclick is the function set");
        // a listener taken off again is the one put on
        assert!(wraps.contains("wm.set(f,g)") && wraps.contains("rm.call(this,t,typeof f===\"function\"&&wm.get(f)||f,o)"), "{wraps}");
        assert!(wraps.contains("Object.defineProperty(rv,\"_wrap\""));
        assert!(CHART.trim_end().ends_with("if(rv._wrap)rv._wrap();\n})();"), "the helpers are wrapped once they exist");
        let err = &BOOT[BOOT.find("window.addEventListener(\"error\"").unwrap()..];
        let err = &err[..err.find('\n').unwrap()];
        assert!(err.contains("if(/^Script error\\.?$/.test(m)){if(hush)return;m=pend!==null?pend:\"Script error: the page's top-level script or a handler written in the HTML"), "{err}");
        assert!(BOOT.contains("oops(e.reason==null?\"error\":msg(e.reason))"));
    }

    /// `highlight` keeps some bars and fades the rest (a model coloured bars
    /// by hand for it), and the agent is told about it
    #[test]
    fn bars_take_a_highlight() {
        assert!(CHART.contains("var hiOf=function(o,key){"));
        assert!(CHART.contains("hf=hiOf(o,o.x)") && CHART.contains("hf=hiOf(o,lk)"));
        assert!(CHART.contains("rv-col\"+(hf&&!hf(r,i)?\" rv-dim\":\"\")") && CHART.contains("rv-row-g\"+(hf&&!hf(r,src.indexOf(r))?\" rv-dim\":\"\")"), "i is the row's place in data");
        assert!(KIT.contains(".rv-col.rv-dim :is(.rv-bar,.rv-val)") && KIT.contains(".rv-row-g.rv-dim :is(.rv-hbar,.rv-val){opacity:.35}"));
        assert!(GUIDE.contains("`highlight: \"Nov\"`") && GUIDE.contains("rv.hbar(el, {data, label, value, format, highlight})"));
    }

    /// BOOT's `still`: what the card asks for when a copy leaves the app
    #[test]
    fn boot_answers_still_with_the_drawn_page_and_no_script() {
        let listener = &BOOT[BOOT.find("window.addEventListener(\"message\"").unwrap()..];
        assert!(listener.starts_with("window.addEventListener(\"message\",function(e){if(e.source!==parent)return;var d=e.data;if(!d||d.rv!==1)return;if(d.type===\"still\"){still();return}"));
        let still = &BOOT[BOOT.find("var still=function(){").unwrap()..BOOT.find("var oops=").unwrap()];
        for part in ["cloneNode(true)", "classList.add(\"rv-still\")", "toDataURL(\"image/png\")", "w.setAttribute(\"value\",u.value)", "querySelectorAll(\"script,link,meta,base,iframe,frame,frameset,object,embed,portal,fencedframe\")", "removeChild(b[i])", "send({type:\"still\""] {
            assert!(still.contains(part), "{part}");
        }
    }

    /// Data files a visual reads from the session's folders
    #[test]
    fn data_files_come_from_the_session_only() {
        let root = std::env::temp_dir().join(format!("rv-data-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (w, out) = (root.join("w"), root.join("out"));
        std::fs::create_dir_all(w.join("data")).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(w.join("data/sales.csv"), "month,n\njan,3\n").unwrap();
        std::fs::write(w.join("notes.json"), r#"{"a":"</script><b>"}"#).unwrap();
        std::fs::write(w.join(".env.json"), "{}").unwrap();
        std::fs::write(w.join("pic.png"), "x").unwrap();
        std::fs::write(out.join("x.csv"), "a").unwrap();
        std::fs::write(w.join("big.csv"), "x".repeat(DATA_FILE_MAX + 1)).unwrap();
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(out.join("x.csv"), w.join("link.csv"));
        let read = |names: &[&str]| read_data_files(&names.iter().map(|s| s.to_string()).collect::<Vec<_>>(), &w, &[]);
        let ok = read(&["data/sales.csv", "notes.json"]).unwrap();
        assert_eq!(ok["data/sales.csv"], "month,n\njan,3\n");
        for bad in [".env.json", "pic.png", "../out/x.csv", "big.csv", "nope.csv"] {
            assert!(read(&[bad]).is_err(), "{bad}");
        }
        #[cfg(unix)]
        assert!(read(&["link.csv"]).is_err(), "a link is not followed");
        // in the page, the data can't close its script
        let page = page_with("T", "<p>x</p>", Some(&ok), false);
        assert!(page.contains("rv.files="), "{page}");
        assert!(!page.contains("</script><b>"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A data file on another machine is refused from its text before any
    /// lookup: the link check used to ask the disk first,
    /// and on Windows a lookup of `\\host\share` alone sends NTLM credentials.
    /// `//<local path>` is a remote path by its text, yet the Mac resolves it
    /// locally: had the disk been asked, the link there would have answered.
    #[test]
    fn a_remote_data_file_is_refused_before_any_lookup() {
        let root = std::env::temp_dir().join(format!("rv-data-remote-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let w = root.join("w");
        std::fs::create_dir_all(&w).unwrap();
        std::fs::write(w.join("x.csv"), "a").unwrap();
        let read = |name: &str| read_data_files(&[name.to_string()], &w, &[]).unwrap_err();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(w.join("x.csv"), w.join("link.csv")).unwrap();
            let double = format!("/{}", w.join("link.csv").to_string_lossy());
            assert_eq!(read(&double), format!("{double}: file:remote"));
            // a folder on the way that links to another machine: judged by
            // the link's text before the disk is asked (it used to be followed
            // and found missing)
            std::os::unix::fs::symlink("/net/evil.example/share", w.join("dir")).unwrap();
            std::os::unix::fs::symlink("../../../../../../../../../../../../net/evil.example", w.join("up")).unwrap();
            for name in ["dir/x.csv", "up/x.csv", "dir/../x.csv"] {
                assert_eq!(read(name), format!("{name}: file:remote"));
            }
        }
        let up = "../".repeat(40);
        let mut all = vec![r"\\evil.example\share\x.csv".to_string(), "/net/evil.example/x.csv".into()];
        // macOS's automounter: `/net` is a plain folder on Windows
        if cfg!(not(target_os = "windows")) {
            all.push(format!("{up}net/evil.example/x.csv"));
        }
        for remote in all {
            assert_eq!(read(&remote), format!("{remote}: file:remote"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_visual_is_kept_served_and_forgotten() {
        let s = format!("s-vis-{}", std::process::id());
        let id = put(&s, "Seasons", "<svg viewBox=\"0 0 10 10\"><circle r=\"4\" cx=\"5\" cy=\"5\"/></svg>").unwrap();
        let (code, body) = respond(&format!("rvvisual://localhost/{s}/{id}?theme=light"));
        assert_eq!(code, 200);
        assert!(body.contains("<circle"));
        assert!(body.contains("class=\"light\""));
        assert!(body.contains("default-src 'none'"));
        assert!(body.contains("<title>Seasons</title>"));
        // the Windows form of the address
        assert_eq!(respond(&format!("http://rvvisual.localhost/{s}/{id}")).0, 200);
        // nothing outside a session's own folder, nothing that isn't a plain id
        assert_eq!(respond(&format!("rvvisual://localhost/{s}/..%2F..%2Fsettings")).0, 404);
        assert_eq!(respond(&format!("rvvisual://localhost/{s}/{id}/x")).0, 404);
        assert_eq!(respond("rvvisual://localhost/../x").0, 404);
        forget_session(&s);
        assert_eq!(respond(&format!("rvvisual://localhost/{s}/{id}")).0, 404);
    }

    #[test]
    fn the_tool_refuses_empty_and_huge_code_and_names_the_visual() {
        let s = format!("s-vis2-{}", std::process::id());
        assert!(call("show_visual", &s, &json!({"title": "x", "code": "  "}), None).is_err());
        assert!(call("show_visual", &s, &json!({"title": "x", "code": "a".repeat(MAX_CODE + 1)}), None).is_err());
        let out = call("show_visual", &s, &json!({"title": "", "code": "<b>hi</b>"}), None).unwrap();
        assert!(out.contains(&format!("renviel-visual:{s}/")));
        assert!(put("../evil", "t", "<b>x</b>").is_err());
        forget_session(&s);
    }

    /// A web view that can't show visuals (WebView2
    /// before 152, a Mac that refused the settings) used to get "Shown in
    /// the chat"; now the agent hears it wasn't drawn and why, and the chat
    /// still finds the card in the same words.
    #[test]
    fn the_agent_hears_when_a_visual_isnt_drawn() {
        use crate::no_webrtc::Refused;
        let shown = shown_line("s1", "v1", "Rates", None);
        assert!(shown.starts_with("Shown in the chat (renviel-visual:s1/v1) titled \"Rates\""), "{shown}");
        let old = shown_line("s1", "v1", "Rates", Some(&Refused::OldWebview2("150.0.1.2".into())));
        assert!(old.starts_with("Not drawn"), "{old}");
        assert!(old.contains("(renviel-visual:s1/v1) titled \"Rates\""), "the chat's own pattern: {old}");
        assert!(old.contains("150.0.1.2") && old.contains("152 or later") && old.contains("in text"), "{old}");
        assert!(!old.contains("Shown in the chat"), "{old}");
        let mac = shown_line("s1", "v1", "Rates", Some(&Refused::Engine));
        assert!(mac.starts_with("Not drawn") && mac.contains("renviel-visual:s1/v1)"), "{mac}");
        // both tools ask
        let src = include_str!("visuals.rs");
        let tool = &src[src.find("pub fn call(").unwrap()..src.find("// ---- commands").unwrap()];
        assert_eq!(tool.matches("crate::no_webrtc::refused_everywhere()").count(), 2, "{tool}");
    }

    /// A still copy held `<link rel=preconnect>`, which
    /// no policy covers (Chrome 158 connected to the host from the file).
    /// Every `<link`, `<meta` and `<base` tag, in any case and whatever
    /// follows the name, is text in the copy; nothing else changes.
    #[test]
    fn a_still_copy_holds_no_link_hint_refresh_or_base() {
        let hostile = "<!doctype html><html><head><LINK\nrel=preconnect href=\"https://x.example\"><link/rel=dns-prefetch href=//y.example><Meta http-equiv=refresh content=\"0;url=https://z.example\"><base\thref=https://b.example/><meta></head><body><p title=\"<link a>\">a<link</p><linkx>k</linkx><meta-card>m</meta-card><baseline>b</baseline></body></html>";
        let doc = srcdoc_of(&still_copy("T", hostile).unwrap());
        assert_no_defused_tag_opens(&doc);
        assert!(doc.contains("&lt;LINK\nrel=preconnect") && doc.contains("&lt;Meta http-equiv=refresh") && doc.contains("&lt;base\thref") && doc.contains("&lt;meta>"), "{doc}");
        // `<link<` names no link tag (the tag name runs to white space, `/` or `>`)
        assert!(doc.contains("<p title=\"&lt;link a>\">a<link</p>"), "the same text, drawn: {doc}");
        // other tags that only start the same stay as they are
        assert!(doc.contains("<linkx>k</linkx><meta-card>m</meta-card><baseline>b</baseline>"), "{doc}");
        // an honest copy (BOOT's `still` leaves these out) is unchanged
        let honest = "<!doctype html><html class=\"rv-still\"><head><title>x</title><style>a{color:red}</style></head><body><p>&lt;tag&gt; a &amp; b</p></body></html>";
        assert_eq!(defuse_tags(honest), honest);
        assert_eq!(defuse_tags("x<link"), "x&lt;link", "the end of the text ends a tag name too");
        assert_eq!(defuse_tags("ü<base>ş"), "ü&lt;base>ş");
    }

    /// What the frame's parser gets from a still copy: its `srcdoc` value.
    fn srcdoc_of(copy: &str) -> String {
        let start = copy.find("srcdoc=\"").unwrap() + 8;
        let end = start + copy[start..].find('"').unwrap();
        copy[start..end].replace("&quot;", "\"").replace("&gt;", ">").replace("&lt;", "<").replace("&amp;", "&")
    }

    fn assert_no_defused_tag_opens(doc: &str) {
        let lower = doc.to_ascii_lowercase();
        for name in DEFUSED {
            let tag = format!("<{name}");
            let opens = lower.match_indices(&tag).any(|(at, _)| {
                let next = doc.as_bytes().get(at + tag.len()).copied();
                next.is_none_or(|c| matches!(c, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ' | b'/' | b'>'))
            });
            assert!(!opens, "{tag} still opens a tag in {doc}");
        }
    }

    /// `<iframe srcdoc>` decodes its attribute into
    /// markup again, so an encoded tag (`&lt;link`, `&#60;link`, `&LT;link`)
    /// there was a live link hint in a nested document (headless Edge 158
    /// connected). No tag that makes a nested document stays a tag, so an
    /// encoded `<` is parsed once, as text.
    #[test]
    fn a_still_copy_holds_no_nested_document() {
        let hostile = concat!(
            "<p>a</p>",
            "<iframe srcdoc=\"&lt;link rel=preconnect href=&quot;http://n.example/&quot;&gt;\"></iframe>",
            "<IFRAME\tsrcdoc=\"&#60;link rel=dns-prefetch href=//m.example>\"></IFRAME>",
            "<iframe/srcdoc='&LT;link rel=preconnect href=http://o.example/&GT;'>",
            "<frameset><frame src=\"data:text/html,&lt;link\"></frameset>",
            "<object data=\"data:text/html,x\"></object><embed src=\"data:text/html,x\">",
            "<portal src=\"https://p.example\"></portal><fencedframe></fencedframe>",
            "<script>new Image().src='//s.example'</script>",
            "<iframes>t</iframes><framed>f</framed><objects>o</objects>",
        );
        let doc = srcdoc_of(&still_copy("T", hostile).unwrap());
        assert_no_defused_tag_opens(&doc);
        // the encoded tags stay encoded: once parsed, they are text
        assert!(doc.contains("&lt;iframe srcdoc=\"&lt;link rel=preconnect href=&quot;http://n.example/&quot;&gt;\">"), "{doc}");
        assert!(doc.contains("&lt;IFRAME\tsrcdoc=\"&#60;link") && doc.contains("&lt;iframe/srcdoc='&LT;link"), "{doc}");
        // other tags that only start the same stay as they are
        assert!(doc.contains("<iframes>t</iframes><framed>f</framed><objects>o</objects>"), "{doc}");
        assert!(doc.starts_with("<p>a</p>"), "{doc}");
    }

    /// What the scheme serves stops at once when it is the top document;
    /// the copies written for another browser don't carry that
    #[test]
    fn a_served_visual_runs_only_in_a_frame() {
        let s = format!("g1-{}", std::process::id());
        let id = put(&s, "chart", "<script>parent.x=1</script>").unwrap();
        let (status, body) = respond(&format!("{SCHEME}://localhost/{s}/{id}"));
        assert_eq!(status, 200);
        let guard = body.find("window.top===window").expect("the guard is in the served page");
        assert!(guard < body.find("parent.x=1").unwrap(), "before the agent's code");
        assert!(guard < body.find("<style>").unwrap(), "first in the head");
        assert!(!page("t", "<p>x</p>", false).contains("window.top===window"), "a saved copy runs anywhere");
        forget_session(&s);
    }

    /// update_visual keeps versions in the same visual
    #[test]
    fn a_visual_is_updated_in_place_with_versions() {
        let s = format!("v4-{}", std::process::id());
        let out = call("show_visual", &s, &json!({"title": "Rates", "code": "<p>one</p>", "data": {"r": 1}}), None).unwrap();
        let id = out.split(&format!("renviel-visual:{s}/")).nth(1).unwrap().split(')').next().unwrap().to_string();
        let body = |q: &str| respond(&format!("rvvisual://localhost/{s}/{id}{q}")).1;
        assert!(body("").contains("rv.data={\"r\":1};"), "{}", body(""));
        // data only: a new version with the same code
        let up = call("update_visual", &s, &json!({"id": id, "data": {"r": "</script>"}}), None).unwrap();
        assert!(up.contains("version 2") && !up.contains("renviel-visual:"), "{up}");
        assert!(body("").contains("<p>one</p>") && body("").contains("\\u003c/script>"), "{}", body(""));
        // new code, the id as show_visual returned it, a new title
        call("update_visual", &s, &json!({"id": format!("renviel-visual:{s}/{id})"), "code": "<p>two</p>", "title": "Rates 2"}), None).unwrap();
        assert!(body("").contains("<p>two</p>") && body("").contains("\\u003c/script>"), "the data stays");
        assert!(body("?v=1").contains("<p>one</p>") && body("?v=1").contains("rv.data={\"r\":1}"), "older versions stay");
        assert!(body("?v=2").contains("<p>one</p>"));
        // its code as written, per version, for the Code panel
        let code = |v: Option<u32>| visual_code(s.clone(), id.clone(), v).unwrap();
        assert_eq!(code(None), json!({"title": "Rates 2", "code": "<p>two</p>"}));
        assert_eq!((&code(Some(1))["code"], &code(Some(2))["code"]), (&json!("<p>one</p>"), &json!("<p>one</p>")));
        assert_eq!(visual_code(s.clone(), "../x".into(), None).unwrap_err(), "visual:missing");
        assert_eq!(visual_code(format!("{s}x"), id.clone(), None).unwrap_err(), "visual:missing");
        assert_eq!(info(&s, &id).unwrap(), json!({"versions": 3, "title": "Rates 2"}));
        // nothing to change, another session's visual, an unknown id, a bad one
        assert!(call("update_visual", &s, &json!({"id": id}), None).is_err());
        assert!(call("update_visual", &format!("{s}x"), &json!({"id": id, "code": "<p/>"}), None).is_err());
        assert!(call("update_visual", &s, &json!({"id": "../x", "code": "<p/>"}), None).is_err());
        assert!(call("update_visual", &s, &json!({"id": id, "code": " "}), None).is_err());
        assert_eq!(info(&s, &id).unwrap()["versions"], 3, "a refused update writes nothing");
        for _ in 3..MAX_VERSIONS {
            update(&s, &id, None, Some(&json!(1)), None).unwrap();
        }
        assert!(update(&s, &id, None, Some(&json!(1)), None).unwrap_err().contains("new one"));
        forget_session(&s);
    }

    /// rv.state is kept per visual and put back in its page
    #[test]
    fn a_visuals_state_is_kept() {
        let s = format!("v5-{}", std::process::id());
        let id = put(&s, "Sliders", "<input type=range>").unwrap();
        set_state(&s, &id, r#"{"x":40,"note":"</script>"}"#).unwrap();
        let body = respond(&format!("rvvisual://localhost/{s}/{id}")).1;
        assert!(body.contains(r#"rv._s={"x":40,"note":"\u003c/script>"};"#), "{body}");
        // every version reads the same state
        update(&s, &id, Some("<p>2</p>"), None, None).unwrap();
        assert!(respond(&format!("rvvisual://localhost/{s}/{id}?v=1")).1.contains("rv._s="));
        assert!(set_state(&s, &id, "not json").is_err());
        assert!(set_state(&s, &id, &format!("\"{}\"", "x".repeat(MAX_STATE))).is_err());
        assert!(set_state(&s, "nope", "{}").is_err(), "only a visual that exists");
        assert!(set_state(&s, "../x", "{}").is_err());
        forget_session(&s);
    }

    #[test]
    fn the_page_escapes_its_title_and_keeps_the_policy() {
        let p = page("<script>x</script>", "<p>ok</p>", false);
        assert!(p.contains("&lt;script&gt;x&lt;/script&gt;"));
        assert!(!p.contains("class=\"light\""));
        assert!(p.contains("connect-src 'none'"));
    }
}
