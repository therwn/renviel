//! Signing in to a service through OpenCode or Pi without a terminal.
//!
//! Both CLIs hold accounts of other services, and their own sign-in is a list
//! in a terminal. Renviel shows that list itself and hands the choice to the
//! CLI, which does the signing in and keeps what comes of it in its own file:
//!
//! - **OpenCode**: its own local server (`opencode serve`, documented), on the
//!   loopback behind a password made for this run. `GET /provider` and
//!   `/provider/auth` name the services, `/provider/{id}/oauth/*` runs a browser
//!   sign-in, `PUT /auth/{id}` stores a key.
//! - **Pi**: `pi auth login <service>` needs a terminal, so it gets one nobody
//!   sees (a pty); the page and the code it prints are shown in the window.
//!
//! Renviel never takes an authorization code or a token. A key the person types
//! goes from the form to the CLI and is stored nowhere else. What needs more
//! than a page or one key (a company's own address, a cloud project) isn't in
//! the list: the CLI's own terminal sign-in is still there for it.
//!
//! A running sign-in is an entry of `main::headless_logins` like every other,
//! so a retry, a cancel, deleting the account and quitting the app all stop it.

use crate::model::{self, Profile, Provider, Settings};
use crate::{account_hint, engine, headless_logins, installer, kill_tree, kill_tree_hard, login_fingerprint, open_in_browser, term_cli};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const CANCELLED: &str = "sign-in-cancelled";
/// How long a person may take in the browser, for every sign-in: a password
/// reset or a second factor takes a while, and the services' codes last 15.
pub(crate) const WAIT: Duration = Duration::from_secs(15 * 60);
/// For a CLI to come up and say its first words. Long, as it can be cancelled:
/// on a busy Windows machine Pi took over a minute to print anything
/// (2026-12-24), and 45 s ended the sign-in as "the page couldn't be opened".
const START: Duration = Duration::from_secs(150);

/// A service as the window lists it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Service {
    pub id: String,
    pub name: String,
    /// signs in on a page of the service
    pub web: bool,
    /// takes an API key
    pub key: bool,
    /// the key belongs to a flat-rate plan, nothing is billed per token
    pub plan: bool,
    /// the key works only with "Allow API-key billing" on
    pub switch: bool,
    /// what the account holds of it already ("web" or "key"): both go by one
    /// id, so signing in the other way replaces it
    pub has: Option<&'static str>,
}

/// What the CLI's own file holds, by service: a sign-in or a key. Their kind
/// only, never what is in them.
fn held(auth: &std::path::Path) -> HashMap<String, &'static str> {
    let v: Value = std::fs::read(auth).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    v.as_object().into_iter().flatten().map(|(id, c)| (id.clone(), if c["type"] == "oauth" { "web" } else { "key" })).collect()
}

/// A page to sign in on. `code`: what the person types or compares there.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WebPage {
    pub url: String,
    pub code: Option<String>,
    /// the page is open already (a code is shown first, then the page)
    pub opened: bool,
}

struct Account {
    profile: Profile,
    settings: Settings,
    bin: PathBuf,
    /// this request's number (`main::ask_login`): a cancel makes it stale
    asked: u64,
}

fn account(app: &AppHandle, id: &str) -> Result<Account, String> {
    let asked = headless_logins(|_| crate::ask_login(id));
    let state = app.state::<crate::AppState>();
    let store = state.store.lock().unwrap();
    let profile = store.profile(id).ok_or("profile not found")?;
    let bin = engine::resolve_binary(profile.provider, &store.settings)
        .filter(|b| installer::node_gap(b).is_none())
        .ok_or_else(|| format!("cli-missing:{}", profile.provider.as_str()))?;
    Ok(Account { profile, settings: store.settings.clone(), bin, asked })
}

/// The services this account can sign in to.
#[tauri::command(async)]
pub fn service_login_list(app: AppHandle, id: String) -> Result<Vec<Service>, String> {
    let a = account(&app, &id)?;
    let (mut list, auth) = match a.profile.provider {
        Provider::OpenCode => (opencode::list(&a)?, "opencode/auth.json"),
        Provider::Pi => (pi::services(), "auth.json"),
        _ => return Err("no services".into()),
    };
    let home = a.profile.home_dir.clone().unwrap_or_else(|| a.profile.provider.default_home());
    let held = held(&home.join(auth));
    for s in &mut list {
        s.has = held.get(&s.id).copied();
    }
    Ok(list)
}

/// Starts a browser sign-in; `login-status` says how it ended.
#[tauri::command(async)]
pub fn service_login_web(app: AppHandle, id: String, service: String) -> Result<WebPage, String> {
    let a = account(&app, &id)?;
    let done = move |ok: bool| {
        let _ = app.emit("login-status", json!({ "id": id, "ok": ok }));
    };
    match a.profile.provider {
        Provider::OpenCode => opencode::web(&a, &service, done),
        Provider::Pi => pi::web(&a, &service, done),
        _ => Err("no services".into()),
    }
}

/// Hands an API key to the CLI, which stores it.
#[tauri::command(async)]
pub fn service_login_key(app: AppHandle, id: String, service: String, key: String) -> Result<(), String> {
    let key = clean_key(&key).ok_or("bad key")?;
    let a = account(&app, &id)?;
    match a.profile.provider {
        Provider::OpenCode => opencode::key(&a, &service, &key),
        Provider::Pi => pi::key(&a, &service, &key),
        _ => Err("no services".into()),
    }
}

/// A key as pasted: no space around it, none inside, nothing a terminal reads
/// as a command.
fn clean_key(key: &str) -> Option<String> {
    let k = key.trim();
    (!k.is_empty() && k.len() <= 8192 && !k.chars().any(|c| c.is_whitespace() || c.is_control())).then(|| k.to_string())
}

/// Service ids go into a URL's path and a command line.
fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && !id.starts_with('-') && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) && !id.contains("..")
}

/// The code in "Enter code: A9F3-C840".
fn code_in(text: &str) -> Option<String> {
    let at = text.to_ascii_lowercase().find("code:")? + "code:".len();
    let code = text[at..].split_whitespace().next()?.trim_matches(|c: char| !c.is_ascii_alphanumeric());
    let fits = (4..=16).contains(&code.len()) && code.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-');
    fits.then(|| code.to_string())
}

/// Opens the page at once, or leaves it to the person when there is a code to
/// see first.
fn page(url: &str, code: Option<String>) -> Result<WebPage, String> {
    if !url.starts_with("https://") {
        return Err("not a web page".into());
    }
    let opened = code.is_none() && !cfg!(test) && open_in_browser(url).is_ok();
    Ok(WebPage { url: url.into(), code, opened })
}

fn is_current(profile: &str, attempt: u64) -> bool {
    headless_logins(|m| m.get(profile).is_some_and(|(a, _)| *a == attempt))
}

/// Ends the attempt; false when another took its place (or it was cancelled).
fn release(profile: &str, attempt: u64) -> bool {
    headless_logins(|m| {
        let mine = m.get(profile).is_some_and(|(a, _)| *a == attempt);
        if mine {
            m.remove(profile);
        }
        mine
    })
}

mod opencode {
    use super::*;

    /// One account's `opencode serve`, alive while its services are on screen.
    #[derive(Clone)]
    struct Server {
        attempt: u64,
        pid: u32,
        url: String,
        password: String,
        /// a browser sign-in runs on it: another one gets a new server (the
        /// first may hold a callback port)
        busy: bool,
        /// the services with a page → which of their methods, and its answers
        web: HashMap<String, (usize, Value)>,
    }

    static SERVERS: Mutex<Option<HashMap<String, Server>>> = Mutex::new(None);

    fn servers<R>(f: impl FnOnce(&mut HashMap<String, Server>) -> R) -> R {
        f(SERVERS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
    }

    impl Server {
        fn call(&self, method: &str, path: &str, body: Option<Value>, timeout: Duration) -> Result<(u16, Value), String> {
            use base64::Engine as _;
            // the loopback, whatever proxy the machine has
            let agent: ureq::Agent = ureq::Agent::config_builder().proxy(None).http_status_as_error(false).timeout_global(Some(timeout)).build().into();
            let auth = base64::engine::general_purpose::STANDARD.encode(format!("opencode:{}", self.password));
            let req = ureq::http::Request::builder()
                .method(method)
                .uri(format!("{}{path}", self.url))
                .header("authorization", format!("Basic {auth}"))
                .header("content-type", "application/json")
                .body(body.map(|b| b.to_string()).unwrap_or_default())
                .map_err(|e| e.to_string())?;
            let res = agent.run(req).map_err(|e| e.to_string())?;
            let status = res.status().as_u16();
            // every service with every model: 9 MB in 1.19
            let text = res.into_body().into_with_config().limit(64 << 20).read_to_string().map_err(|e| e.to_string())?;
            Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
        }

        fn get(&self, path: &str) -> Result<Value, String> {
            match self.call("GET", path, None, Duration::from_secs(40))? {
                (200, v) => Ok(v),
                (s, _) => Err(format!("opencode answered {s}")),
            }
        }

        fn stop(&self, profile: &str) -> bool {
            let mine = release(profile, self.attempt);
            if mine {
                kill_tree(self.pid);
            }
            mine
        }
    }

    fn start(a: &Account) -> Result<Server, String> {
        use std::process::Stdio;
        let home = a.profile.home_dir.clone().unwrap_or_else(|| a.profile.provider.default_home());
        std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
        let password = uuid::Uuid::new_v4().simple().to_string();
        let mut cmd = engine::base_std_command(&a.bin);
        engine::no_console_window_std(&mut cmd);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // kill_tree signals the group
        }
        // --pure: no plugin of the person's own runs for a sign-in
        cmd.args(["serve", "--port", "0", "--hostname", "127.0.0.1", "--pure"]);
        for op in engine::cli_env_ops(&a.profile, &a.settings) {
            match op {
                engine::EnvOp::Set(k, v) => cmd.env(k, v),
                engine::EnvOp::Remove(k) => cmd.env_remove(k),
            };
        }
        cmd.env("OPENCODE_SERVER_PASSWORD", &password).env_remove("OPENCODE_SERVER_USERNAME");
        engine::pin_to_app_dir(&mut cmd);
        if let Some((k, v)) = engine::batch_launch_guard(&a.bin) {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let cli_use = installer::use_cli(a.profile.provider)?;
        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        let pid = child.id();
        let Some(attempt) = crate::register_login(&a.profile.id, a.asked, pid) else {
            kill_tree_hard(pid);
            let _ = child.kill();
            let _ = child.wait();
            return Err(CANCELLED.into());
        };
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let out = child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>);
        let err = child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>);
        for s in [out, err].into_iter().flatten() {
            let tx = tx.clone();
            std::thread::spawn(move || {
                for line in crate::lossy_lines::lines(s) {
                    let _ = tx.send(line); // read to the end: a full pipe would stop it
                }
            });
        }
        drop(tx);
        // the one that reaps it, whatever ends it
        let profile = a.profile.id.clone();
        std::thread::spawn(move || {
            let _cli_use = cli_use;
            let until = Instant::now() + WAIT + Duration::from_secs(60);
            // (a browser sign-in that runs on it has its own limit: ended here
            // instead, nothing said so and the window waited for good)
            let busy = || servers(|m| m.get(&profile).is_some_and(|s| s.attempt == attempt && s.busy));
            while is_current(&profile, attempt) && (Instant::now() < until || busy()) && matches!(child.try_wait(), Ok(None)) {
                std::thread::sleep(Duration::from_millis(250));
            }
            release(&profile, attempt);
            servers(|m| {
                if m.get(&profile).is_some_and(|s| s.attempt == attempt) {
                    m.remove(&profile);
                }
            });
            if matches!(child.try_wait(), Ok(None)) {
                kill_tree(pid);
                std::thread::sleep(Duration::from_millis(800));
                // (the npm launcher outlives a polite stop)
                kill_tree_hard(pid);
                let _ = child.kill();
            }
            let _ = child.wait();
        });
        let until = Instant::now() + START;
        let url = loop {
            match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(line) => {
                    if let Some(u) = address(&line) {
                        break u;
                    }
                }
                Err(_) => {
                    if release(&a.profile.id, attempt) {
                        kill_tree(pid);
                    }
                    return Err("opencode didn't start".into());
                }
            }
        };
        // keep reading: the server logs as it goes
        std::thread::spawn(move || while rx.recv().is_ok() {});
        let server = Server { attempt, pid, url, password, busy: false, web: HashMap::new() };
        servers(|m| m.insert(a.profile.id.clone(), server.clone()));
        Ok(server)
    }

    /// "opencode server listening on http://127.0.0.1:4096"
    pub(super) fn address(line: &str) -> Option<String> {
        let at = line.find("http://127.0.0.1:")?;
        let url: String = line[at..].chars().take_while(|c| !c.is_whitespace()).collect();
        let port = url.rsplit(':').next()?;
        port.parse::<u16>().is_ok().then_some(url)
    }

    fn ready(a: &Account) -> Result<Server, String> {
        let open = servers(|m| m.get(&a.profile.id).cloned()).filter(|s| !s.busy && is_current(&a.profile.id, s.attempt));
        open.map_or_else(|| start(a), Ok)
    }

    fn methods(a: &Account, s: &mut Server) -> Result<Value, String> {
        let auth = s.get("/provider/auth")?;
        s.web = web_methods(&auth);
        let web = s.web.clone();
        servers(|m| {
            if let Some(x) = m.get_mut(&a.profile.id) {
                x.web = web;
            }
        });
        Ok(auth)
    }

    pub fn list(a: &Account) -> Result<Vec<Service>, String> {
        let mut s = ready(a)?;
        let auth = methods(a, &mut s)?;
        Ok(services(&s.get("/provider")?, &auth))
    }

    pub fn web(a: &Account, service: &str, done: impl FnOnce(bool) + Send + 'static) -> Result<WebPage, String> {
        let mut s = ready(a)?;
        if s.web.is_empty() {
            methods(a, &mut s)?;
        }
        let (method, inputs) = s.web.get(service).cloned().ok_or("no page for this service")?;
        let id = a.profile.id.clone();
        servers(|m| {
            if let Some(x) = m.get_mut(&id) {
                x.busy = true;
            }
        });
        let begun = s.call("POST", &format!("/provider/{service}/oauth/authorize"), Some(json!({ "method": method, "inputs": inputs })), Duration::from_secs(40));
        // cancelled while the page was fetched: it must not open now
        let begun = begun.and_then(|b| if is_current(&id, s.attempt) { Ok(b) } else { Err(CANCELLED.into()) });
        let opened = match begun {
            // "code": the person would paste an authorization code into Renviel
            Ok((200, v)) if v["method"] == "auto" => page(v["url"].as_str().unwrap_or(""), code_in(v["instructions"].as_str().unwrap_or(""))),
            Ok((status, _)) => Err(format!("opencode answered {status}")),
            Err(e) => Err(e),
        };
        let opened = match opened {
            Ok(p) => p,
            Err(e) => {
                s.stop(&id);
                return Err(e);
            }
        };
        let (profile, before, service) = (a.profile.clone(), login_fingerprint(&a.profile), service.to_string());
        std::thread::spawn(move || {
            let answer = s.call("POST", &format!("/provider/{service}/oauth/callback"), Some(json!({ "method": method })), WAIT);
            let ok = matches!(answer, Ok((200, _))) && holds(&profile, &service) || login_fingerprint(&profile).is_some_and(|f| Some(f) != before);
            if s.stop(&id) {
                done(ok);
            }
        });
        Ok(opened)
    }

    pub fn key(a: &Account, service: &str, key: &str) -> Result<(), String> {
        if !id_ok(service) {
            return Err("unknown service".into());
        }
        let s = ready(a)?;
        let put = s.call("PUT", &format!("/auth/{service}"), Some(json!({ "type": "api", "key": key })), Duration::from_secs(20));
        s.stop(&a.profile.id);
        match put? {
            (200, _) if holds(&a.profile, service) => Ok(()),
            (status, _) => Err(format!("opencode answered {status}")),
        }
    }

    /// whether the account's own file names the service now
    fn holds(p: &Profile, service: &str) -> bool {
        account_hint(p).is_some_and(|h| h.split(", ").any(|x| x == service))
    }

    /// Each service's first browser method that asks nothing the person would
    /// have to look up, with the answers it takes: the first choice of a list
    /// (GitHub.com, not a company's own GitHub).
    pub(super) fn web_methods(auth: &Value) -> HashMap<String, (usize, Value)> {
        let mut out = HashMap::new();
        for (id, methods) in auth.as_object().into_iter().flatten().filter(|(id, _)| id_ok(id)) {
            let found = methods.as_array().into_iter().flatten().enumerate().find_map(|(i, m)| (m["type"] == "oauth").then(|| answers(m).map(|a| (i, a))).flatten());
            if let Some(f) = found {
                out.insert(id.clone(), f);
            }
        }
        out
    }

    fn answers(method: &Value) -> Option<Value> {
        let mut given = serde_json::Map::new();
        for p in method["prompts"].as_array().into_iter().flatten() {
            let key = p["key"].as_str()?;
            if let Some(when) = p.get("when").filter(|w| w.is_object()) {
                let same = given.get(when["key"].as_str()?) == Some(&when["value"]);
                if same != (when["op"] == "eq") {
                    continue;
                }
            }
            let first = (p["type"] == "select").then(|| p["options"][0]["value"].clone()).filter(Value::is_string)?;
            given.insert(key.into(), first);
        }
        Some(Value::Object(given))
    }

    pub(super) fn services(providers: &Value, auth: &Value) -> Vec<Service> {
        let web = web_methods(auth);
        let all = providers["all"].as_array().into_iter().flatten();
        all.filter_map(|p| {
            let id = p["id"].as_str().filter(|i| id_ok(i))?;
            let key = match auth[id].as_array() {
                Some(m) => m.iter().any(|m| m["type"] == "api" && m["prompts"].as_array().is_none_or(Vec::is_empty)),
                // the names of the variables it reads say whether a key is all it needs
                None => {
                    let env: Vec<&str> = p["env"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    !env.is_empty() && env.iter().all(|v| (v.contains("KEY") || v.contains("TOKEN") || v.contains("PAT")) && !v.contains("KEY_ID"))
                }
            };
            let s = Service { id: id.into(), name: p["name"].as_str().unwrap_or(id).into(), web: web.contains_key(id), key, plan: model::opencode_plan_id(id), switch: !model::opencode_plan_id(id), has: None };
            (s.web || s.key).then_some(s)
        })
        .collect()
    }
}

mod pi {
    use super::*;
    use portable_pty::{Child, MasterPty, PtySize};
    use std::io::{Read, Write};
    use std::sync::mpsc::Receiver;

    /// How a service's page is reached: Pi opens the page itself, or prints a
    /// code for it (`--no-browser`: the window shows the code first).
    #[derive(Clone, Copy, PartialEq)]
    enum Web {
        No,
        Page,
        Code,
    }
    use Web::{Code, No, Page};

    /// `pi auth login`'s services in 1.11, without those that need more than a
    /// key (Bedrock, Vertex, Azure, Cloudflare). Anthropic takes a key only: a
    /// Claude plan is for Claude Code.
    const SERVICES: &[(&str, &str, Web, bool)] = &[
        ("openai-codex", "ChatGPT", Page, false),
        ("github-copilot", "GitHub Copilot", Code, false),
        ("xai", "xAI", Code, true),
        ("kimi-coding", "Kimi Code", Code, true),
        ("meta", "Meta", Code, true),
        ("openrouter", "OpenRouter", Page, true),
        ("radius", "Radius", Page, true),
        ("ant-ling", "Ant Ling", No, true),
        ("anthropic", "Anthropic", No, true),
        ("baseten", "Baseten", No, true),
        ("cerebras", "Cerebras", No, true),
        ("deepseek", "DeepSeek", No, true),
        ("fireworks", "Fireworks", No, true),
        ("google", "Google Gemini", No, true),
        ("groq", "Groq", No, true),
        ("huggingface", "Hugging Face", No, true),
        ("minimax", "MiniMax", No, true),
        ("minimax-cn", "MiniMax CN", No, true),
        ("mistral", "Mistral", No, true),
        ("moonshotai", "Moonshot AI", No, true),
        ("moonshotai-cn", "Moonshot AI CN", No, true),
        ("nvidia", "NVIDIA", No, true),
        ("openai", "OpenAI", No, true),
        ("opencode", "OpenCode Zen", No, true),
        ("opencode-go", "OpenCode Go", No, true),
        ("qwen-token-plan", "Qwen Token Plan", No, true),
        ("qwen-token-plan-cn", "Qwen Token Plan CN", No, true),
        ("qwen-token-plan-individual", "Qwen Token Plan Individual", No, true),
        ("qwen-token-plan-individual-cn", "Qwen Token Plan Individual CN", No, true),
        ("together", "Together AI", No, true),
        ("typesafe", "TypeSafe", No, true),
        ("vercel-ai-gateway", "Vercel AI Gateway", No, true),
        ("xiaomi", "Xiaomi", No, true),
        ("xiaomi-token-plan-ams", "Xiaomi Token Plan AMS", No, true),
        ("xiaomi-token-plan-cn", "Xiaomi Token Plan CN", No, true),
        ("xiaomi-token-plan-sgp", "Xiaomi Token Plan SGP", No, true),
        ("zai", "Z.AI", No, true),
        ("zai-coding-cn", "Z.AI Coding CN", No, true),
    ];

    pub fn services() -> Vec<Service> {
        // (`switch` always: "Allow API-key billing" covers every key of a Pi account)
        SERVICES.iter().map(|(id, name, web, key)| Service { id: (*id).into(), name: (*name).into(), web: *web != No, key: *key, plan: crate::pi::coding_plan(id), switch: true, has: None }).collect()
    }

    /// Pi in a terminal nobody sees.
    struct Hidden {
        child: Box<dyn Child + Send + Sync>,
        // (the terminal lives as long as this does)
        _master: Box<dyn MasterPty + Send>,
        writer: Box<dyn Write + Send>,
        rx: Receiver<Vec<u8>>,
        raw: Vec<u8>,
        /// cursor questions answered so far
        asked: usize,
        attempt: u64,
        pid: u32,
        _cli_use: installer::CliUse,
    }

    impl Hidden {
        fn start(a: &Account, args: &[&str]) -> Result<Self, String> {
            let dir = crate::store::app_dir();
            let cwd = if dir.is_dir() { dir } else { std::env::temp_dir() };
            let cmd = term_cli::build(&a.profile, &a.settings, &a.bin, &cwd.to_string_lossy(), args);
            // wide: an address must not wrap
            let size = PtySize { rows: 50, cols: 2000, pixel_width: 0, pixel_height: 0 };
            let _cli_use = installer::use_cli(a.profile.provider)?;
            let pair = portable_pty::native_pty_system().openpty(size).map_err(|e| e.to_string())?;
            let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
            drop(pair.slave);
            let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
            let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut buf = [0u8; 8192];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            });
            let pid = child.process_id().unwrap_or(0);
            let Some(attempt) = crate::register_login(&a.profile.id, a.asked, pid) else {
                kill_tree_hard(pid);
                let _ = child.kill();
                let _ = child.wait();
                return Err(CANCELLED.into());
            };
            Ok(Hidden { child, _master: pair.master, writer, rx, raw: Vec::new(), asked: 0, attempt, pid, _cli_use })
        }

        /// What it printed so far, as plain lines.
        fn text(&mut self) -> String {
            while let Ok(b) = self.rx.try_recv() {
                self.raw.extend(b);
            }
            // a Windows console waits for the terminal to say where its cursor is
            let asked = self.raw.windows(4).filter(|w| w == b"\x1b[6n").count();
            for _ in self.asked..asked {
                self.send("\x1b[1;1R");
            }
            self.asked = asked;
            plain(&String::from_utf8_lossy(&self.raw))
        }

        fn send(&mut self, s: &str) {
            let _ = self.writer.write_all(s.as_bytes()).and_then(|_| self.writer.flush());
        }

        /// None while it runs, then whether it ended well
        fn ended(&mut self) -> Option<bool> {
            match self.child.try_wait() {
                Ok(None) => None,
                Ok(Some(s)) => Some(s.success()),
                Err(_) => Some(false),
            }
        }

        fn stop(&mut self) {
            if self.ended().is_none() {
                kill_tree(self.pid);
                std::thread::sleep(Duration::from_millis(300));
                kill_tree_hard(self.pid);
                let _ = self.child.kill();
            }
            let _ = self.child.wait();
        }

        /// Saved: Pi is let finish (it fetches the service's models), out of sight.
        fn finish(mut self) {
            std::thread::spawn(move || {
                let until = Instant::now() + Duration::from_secs(25);
                while self.ended().is_none() && Instant::now() < until {
                    let _ = self.text();
                    std::thread::sleep(Duration::from_millis(200));
                }
                self.stop();
            });
        }
    }

    /// A terminal's output as lines: colours and titles gone, a move of the
    /// cursor counted as a new line (how a Windows console starts one).
    pub(super) fn plain(raw: &str) -> String {
        let mut moved = String::with_capacity(raw.len());
        let mut rest = raw;
        while let Some(at) = rest.find("\x1b[") {
            moved.push_str(&rest[..at]);
            let seq = &rest[at + 2..];
            let Some(end) = seq.find(|c: char| ('@'..='~').contains(&c)) else {
                rest = "";
                break;
            };
            match seq.as_bytes()[end] {
                b'H' | b'f' | b'B' | b'E' => moved.push('\n'),
                b'C' => moved.push(' '),
                _ => {}
            }
            rest = &seq[end + 1..];
        }
        moved.push_str(rest);
        crate::strip_ansi(&moved).replace('\r', "\n")
    }

    pub(super) fn saved(text: &str) -> bool {
        text.contains("Credentials saved to")
    }

    /// The page Pi names, with its code when there is one.
    pub(super) fn page_in(text: &str, with_code: bool) -> Option<(String, Option<String>)> {
        // whole lines only: the last one may still be arriving
        let done = &text[..text.rfind('\n')?];
        let line = done.lines().find(|l| l.contains("https://") && (!with_code || l.to_ascii_lowercase().contains("code:")))?;
        Some((crate::extract_url(line)?, with_code.then(|| code_in(line)).flatten()))
    }

    /// (not the empty ones after it: a Windows console may move its cursor on)
    fn last_line(text: &str) -> Option<&str> {
        text.lines().rev().find(|l| !l.trim().is_empty())
    }

    /// The one question a browser sign-in asks: which GitHub (Enter = GitHub.com).
    pub(super) fn asks_enterprise(text: &str) -> bool {
        last_line(text).is_some_and(|l| l.contains("GitHub Enterprise") && l.trim_end().ends_with(':'))
    }

    pub(super) fn asks_key(text: &str) -> bool {
        last_line(text).is_some_and(|l| l.starts_with("Enter ") && l.trim_end().ends_with(':'))
    }

    pub fn web(a: &Account, service: &str, done: impl FnOnce(bool) + Send + 'static) -> Result<WebPage, String> {
        let (id, _, web, _) = SERVICES.iter().find(|s| s.0 == service && s.2 != No).ok_or("no page for this service")?;
        let args: &[&str] = if *web == Code { &["auth", "login", id, "--no-browser"] } else { &["auth", "login", id] };
        let mut pi = Hidden::start(a, args)?;
        let profile = a.profile.id.clone();
        let until = Instant::now() + START;
        let mut answered = false;
        let found = loop {
            let text = pi.text();
            if !answered && asks_enterprise(&text) {
                answered = true;
                pi.send("\r");
            }
            if let Some(p) = page_in(&text, *web == Code) {
                break Some(p);
            }
            if pi.ended().is_some() || Instant::now() > until || !is_current(&profile, pi.attempt) {
                break None;
            }
            std::thread::sleep(Duration::from_millis(80));
        };
        let Some((url, code)) = found else {
            release(&profile, pi.attempt);
            pi.stop();
            return Err("pi gave no sign-in page".into());
        };
        // (Pi opened its page itself: one tab per sign-in)
        let opened = WebPage { url, opened: code.is_none(), code };
        std::thread::spawn(move || {
            let until = Instant::now() + WAIT;
            let ok = loop {
                if !is_current(&profile, pi.attempt) {
                    pi.stop();
                    return;
                }
                if saved(&pi.text()) {
                    break true;
                }
                if let Some(ok) = pi.ended() {
                    break ok || saved(&pi.text());
                }
                if Instant::now() > until {
                    break false;
                }
                std::thread::sleep(Duration::from_millis(250));
            };
            let mine = release(&profile, pi.attempt);
            if ok {
                pi.finish();
            } else {
                pi.stop();
            }
            if mine {
                done(ok);
            }
        });
        Ok(opened)
    }

    pub fn key(a: &Account, service: &str, key: &str) -> Result<(), String> {
        let (id, ..) = SERVICES.iter().find(|s| s.0 == service && s.3).ok_or("unknown service")?;
        let mut pi = Hidden::start(a, &["auth", "login", id, "--api-key"])?;
        let until = Instant::now() + START;
        let mut given = false;
        let ok = loop {
            let text = pi.text();
            if !given && asks_key(&text) {
                given = true;
                pi.send(&format!("{key}\r"));
            }
            if saved(&text) {
                break true;
            }
            if pi.ended().is_some() {
                std::thread::sleep(Duration::from_millis(100));
                break saved(&pi.text());
            }
            if Instant::now() > until || !is_current(&a.profile.id, pi.attempt) {
                break false;
            }
            std::thread::sleep(Duration::from_millis(80));
        };
        release(&a.profile.id, pi.attempt);
        if ok {
            pi.finish();
            Ok(())
        } else {
            pi.stop();
            Err("pi didn't save the key".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cancel_before_the_process_counts() {
        let id = "cancel-test";
        let asked = headless_logins(|_| crate::ask_login(id));
        crate::stop_login(id, None);
        assert_eq!(crate::register_login(id, asked, 0), None);
        assert!(!headless_logins(|m| m.contains_key(id)));
        // an older start that comes late doesn't take the newer one's place
        let (old, new) = headless_logins(|_| (crate::ask_login(id), crate::ask_login(id)));
        let at = crate::register_login(id, new, 0).expect("the newest");
        assert_eq!(crate::register_login(id, old, 0), None);
        assert!(is_current(id, at) && release(id, at));
    }

    #[test]
    fn a_key_is_one_word_and_an_id_is_plain() {
        assert_eq!(clean_key("  sk-abc_1.2 \n").as_deref(), Some("sk-abc_1.2"));
        for bad in ["", "  ", "two words", "a\rb", "a\u{1b}b"] {
            assert_eq!(clean_key(bad), None, "{bad:?}");
        }
        assert!(id_ok("zai-coding-plan") && id_ok("302ai") && id_ok("a.b_c"));
        for bad in ["", "--api-key", "a/b", "../x", "a b", "a?b"] {
            assert!(!id_ok(bad), "{bad}");
        }
    }

    #[test]
    fn the_code_of_an_instruction() {
        assert_eq!(code_in("Enter code: A9F3-C840").as_deref(), Some("A9F3-C840"));
        assert_eq!(code_in("Open https://github.com/login/device and enter code: EF0F-4704").as_deref(), Some("EF0F-4704"));
        assert_eq!(code_in("Enter code: QNAK8VRR.").as_deref(), Some("QNAK8VRR"));
        assert_eq!(code_in("Complete authorization in your browser. This window will close automatically."), None);
        assert_eq!(code_in("Enter code: <script>"), None);
    }

    /// `/provider/auth` and `/provider` as opencode 1.19.6 answers them (shortened)
    #[test]
    fn opencodes_services() {
        let auth = json!({
            "openai": [{"type":"oauth","label":"ChatGPT Pro/Plus (browser)"},{"type":"oauth","label":"ChatGPT Pro/Plus (headless)"},{"type":"api","label":"Manually enter API Key"}],
            "github-copilot": [{"type":"oauth","label":"Login with GitHub Copilot","prompts":[
                {"type":"select","key":"deploymentType","message":"Select","options":[{"label":"GitHub.com","value":"github.com"},{"label":"GitHub Enterprise","value":"enterprise"}]},
                {"type":"text","key":"enterpriseUrl","message":"Enter","when":{"key":"deploymentType","op":"eq","value":"enterprise"}}]}],
            "gitlab": [{"type":"oauth","label":"GitLab OAuth","prompts":[{"type":"text","key":"instanceUrl","message":"URL"}]},{"type":"api","label":"PAT","prompts":[{"type":"text","key":"instanceUrl","message":"URL"}]}],
            "azure": [{"type":"api","label":"API key","prompts":[{"type":"text","key":"resourceName","message":"Name"}]}]
        });
        let web = opencode::web_methods(&auth);
        assert_eq!(web.get("openai"), Some(&(0, json!({}))));
        assert_eq!(web.get("github-copilot"), Some(&(0, json!({ "deploymentType": "github.com" }))));
        assert!(!web.contains_key("gitlab") && !web.contains_key("azure"));
        let p = |id: &str, name: &str, env: &[&str]| json!({ "id": id, "name": name, "env": env, "models": {} });
        let all = json!({ "all": [
            p("openai", "OpenAI", &["OPENAI_API_KEY"]), p("github-copilot", "GitHub Copilot", &["GITHUB_TOKEN"]), p("gitlab", "GitLab", &["GITLAB_TOKEN"]),
            p("azure", "Azure", &["AZURE_RESOURCE_NAME", "AZURE_API_KEY"]), p("deepseek", "DeepSeek", &["DEEPSEEK_API_KEY"]),
            p("zai-coding-plan", "Z.AI Coding Plan", &["ZHIPU_API_KEY"]), p("google", "Google", &["GOOGLE_API_KEY", "GEMINI_API_KEY"]),
            p("amazon-bedrock", "Amazon Bedrock", &["AWS_ACCESS_KEY_ID", "AWS_REGION"]), p("a/b", "Bad id", &["X_KEY"])
        ]});
        let got: Vec<_> = opencode::services(&all, &auth).into_iter().map(|s| (s.id, s.web, s.key, s.plan)).collect();
        let want = [("openai", true, true, false), ("github-copilot", true, false, false), ("deepseek", false, true, false), ("zai-coding-plan", false, true, true), ("google", false, true, false)];
        assert_eq!(got, want.map(|(a, b, c, d)| (a.to_string(), b, c, d)));
        assert_eq!(opencode::address("opencode server listening on http://127.0.0.1:4096").as_deref(), Some("http://127.0.0.1:4096"));
        assert_eq!(opencode::address("Warning: http://127.0.0.1:x"), None);
    }

    /// what pi 1.11.0 prints on a pty
    #[test]
    fn pis_terminal_is_read() {
        let copilot = "GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com): ";
        assert!(pi::asks_enterprise(&pi::plain(copilot)) && !pi::asks_key(copilot));
        let text = pi::plain(&format!("{copilot}\r\nOpen \x1b[4mhttps://github.com/login/device\x1b[0m and enter code: EF0F-4704\r\nWaiting for authentication...\r\n"));
        assert!(!pi::asks_enterprise(&text));
        assert_eq!(pi::page_in(&text, true), Some(("https://github.com/login/device".into(), Some("EF0F-4704".into()))));
        // half a line is no page yet
        assert_eq!(pi::page_in("Open this URL to sign in:\n  https://auth.openai.com/oauth/auth", false), None);
        // a Windows console moves its cursor instead of ending the line
        let win = pi::plain("\x1b[2J\x1b[HOpen this URL to sign in:\x1b[2;3Hhttps://auth.openai.com/oauth/authorize?a=1&state=2\x1b[3;1HA browser window should open.\r\n");
        assert_eq!(pi::page_in(&win, false), Some(("https://auth.openai.com/oauth/authorize?a=1&state=2".into(), None)));
        assert!(pi::asks_key(&pi::plain("\x1b[?2004hEnter OpenRouter API key: ")));
        assert!(pi::asks_key(&pi::plain("Enter OpenRouter API key: \x1b[2;1H\x1b[1;27H")));
        assert!(!pi::asks_key("Enter OpenRouter API key: \nSaved API key for OpenRouter. Credentials saved to /x/auth.json\n"));
        assert!(pi::saved("Saved API key for OpenRouter. Credentials saved to /x/auth.json"));
    }

    #[test]
    fn a_plan_is_called_one_and_says_whether_the_switch_is_needed() {
        let s = pi::services();
        let of = |id: &str| s.iter().find(|s| s.id == id).unwrap();
        // Pi asks for the switch for every key, a plan's too
        assert!(s.iter().all(|s| s.switch));
        assert!(of("opencode-go").plan && of("zai-coding-cn").plan && of("qwen-token-plan").plan);
        assert!(of("zai").plan && of("kimi-coding").plan && !of("opencode").plan && !of("deepseek").plan);
    }

    #[test]
    fn what_an_account_holds_is_told_by_its_kind_only() {
        let f = std::env::temp_dir().join(format!("renviel-held-{}.json", std::process::id()));
        std::fs::write(&f, r#"{"openai":{"type":"oauth","access":"secret"},"deepseek":{"type":"api","key":"secret"},"groq":{"type":"api_key"}}"#).unwrap();
        let h = held(&f);
        let _ = std::fs::remove_file(&f);
        assert_eq!((h.get("openai"), h.get("deepseek"), h.get("groq"), h.len()), (Some(&"web"), Some(&"key"), Some(&"key"), 3));
        assert!(held(&f).is_empty(), "no file: nothing held");
    }

    #[test]
    fn a_claude_plan_never_signs_in_to_pi() {
        let s = pi::services();
        let a = s.iter().find(|s| s.id == "anthropic").unwrap();
        assert!(!a.web && a.key);
        assert!(s.iter().all(|s| id_ok(&s.id) && (s.web || s.key)));
    }

    /// The real CLIs in an empty home, no account and no browser:
    /// `RENVIEL_OPENCODE_BIN=… RENVIEL_PI_BIN=… cargo test service_login -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn the_real_clis() {
        for (var, provider) in [("RENVIEL_OPENCODE_BIN", Provider::OpenCode), ("RENVIEL_PI_BIN", Provider::Pi)] {
            let Some(bin) = std::env::var_os(var) else { continue };
            let home = std::env::temp_dir().join(format!("renviel-service-login-{}-{}", provider.as_str(), std::process::id()));
            let _ = std::fs::remove_dir_all(&home);
            std::fs::create_dir_all(&home).unwrap();
            let profile: Profile = serde_json::from_value(json!({ "id": format!("live-{}", provider.as_str()), "provider": provider.as_str(), "label": "x", "home_dir": home, "account_hint": null, "created_at": 0 })).unwrap();
            let a = Account { settings: Settings::default(), asked: headless_logins(|_| crate::ask_login(&profile.id)), bin: bin.into(), profile };
            let t = Instant::now();
            let opencode = provider == Provider::OpenCode;
            let list = if opencode { opencode::list(&a).unwrap() } else { pi::services() };
            println!("{provider:?}: {} services in {:?}, with a page: {:?}", list.len(), t.elapsed(), list.iter().filter(|s| s.web).map(|s| &s.id).collect::<Vec<_>>());
            let web = |s: &str| {
                let (tx, rx) = std::sync::mpsc::channel();
                let done = move |ok| tx.send(ok).unwrap_or(());
                let t = Instant::now();
                let p = if opencode { opencode::web(&a, s, done) } else { pi::web(&a, s, done) }.unwrap();
                println!("  {s}: {} code {:?} opened {} in {:?}", p.url.split('?').next().unwrap(), p.code.as_ref().map(String::len), p.opened, t.elapsed());
                assert!(rx.recv_timeout(Duration::from_secs(1)).is_err(), "nobody signed in");
                // cancelled: silent, and its process goes
                let (_, pid) = headless_logins(|m| m.remove(&a.profile.id)).expect("still registered");
                kill_tree(pid);
                std::thread::sleep(Duration::from_millis(1800));
                assert!(rx.try_recv().is_err(), "a cancelled sign-in says nothing");
                #[cfg(unix)]
                assert!(!crate::signal_group(pid, "-0"), "{s} left a process");
                p
            };
            assert!(web("github-copilot").code.is_some());
            if opencode {
                assert!(web("openai").code.is_none());
            }
            assert!(web("xai").code.is_some());
            for (service, key) in [("deepseek", "sk-test-1".to_string()), ("openrouter", "sk-or-".to_string() + &"a1".repeat(300))] {
                let t = Instant::now();
                if opencode { opencode::key(&a, service, &key).unwrap() } else { pi::key(&a, service, &key).unwrap() }
                println!("  key for {service} in {:?}: {:?}", t.elapsed(), account_hint(&a.profile));
                let file = std::fs::read_to_string(home.join(if opencode { "opencode/auth.json" } else { "auth.json" })).unwrap();
                assert!(file.contains(&key), "{service}'s key as typed");
            }
            assert!(headless_logins(|m| m.is_empty()));
            std::thread::sleep(Duration::from_secs(2));
            let _ = std::fs::remove_dir_all(&home);
        }
    }
}
