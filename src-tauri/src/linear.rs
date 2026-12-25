//! Linear issues → sessions (the sibling of the GitHub issues flow in
//! github.rs): the person's own personal API key sits in the OS keychain /
//! Credential Manager (never in a file, never in settings, never in a log or
//! an error, never sent to the webview — the commands only say whether one is
//! there), and the Rust side talks to Linear's GraphQL API through
//! `engine::http()`; the webview never makes the call (so the CSP needs no
//! Linear host). Queries are fixed strings, everything the person types goes
//! in as a GraphQL VARIABLE. Only reads: no mutation is ever sent.
//! Field and filter names were checked against Linear's published schema
//! (`linear/linear`, `packages/sdk/src/schema.graphql`, 2026-10-10).

use serde::Serialize;
use serde_json::{json, Value};

use crate::engine;

/// the only host a key is ever sent to
const ENDPOINT: &str = "https://api.linear.app/graphql";
/// rows per list, comments kept per issue, and the biggest reply read
const LIST_MAX: u32 = 30;
const COMMENTS_MAX: u32 = 50;
const REPLY_MAX: u64 = 2 * 1024 * 1024;
/// a search term / a key longer than this is no search / no key
const QUERY_MAX: usize = 200;
const KEY_MAX: usize = 200;

fn entry() -> Option<keyring::Entry> {
    entry_named("linear-api-key")
}

fn entry_named(account: &str) -> Option<keyring::Entry> {
    keyring::Entry::new("com.renviel.app", account).ok()
}

fn stored_key() -> Option<String> {
    entry()?.get_password().ok().filter(|k| !k.is_empty())
}

fn store_key(key: &str) -> Result<(), String> {
    entry()
        .ok_or("the system keychain isn't available")?
        .set_password(key)
        .map_err(|e| e.to_string())
}

fn forget_key() {
    let _ = entry().map(|e| e.delete_credential());
}

/// A pasted key must be one plain header value: no whitespace, no control
/// characters (a newline would be a second header), a sane length.
pub fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= KEY_MAX && key.chars().all(|c| c.is_ascii_graphic())
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LinearViewer {
    pub name: String,
    pub org: Option<String>,
}

/// One line of the list.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LinearRow {
    /// Linear's own id — what `linear_issue` asks for
    pub id: String,
    /// "ENG-123"
    pub identifier: String,
    pub title: String,
    pub url: String,
    pub state: String,
    /// triage | backlog | unstarted | started | completed | canceled | duplicate
    pub state_type: String,
    pub team: String,
    pub assignee: Option<String>,
    /// "Urgent", "High"… or "No priority"
    pub priority: String,
    pub labels: Vec<String>,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LinearComment {
    pub author: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LinearDetail {
    #[serde(flatten)]
    pub row: LinearRow,
    pub description: String,
    /// oldest first
    pub comments: Vec<LinearComment>,
}

/// What the person sees when a call fails: a code the dialog translates
/// (`linear:no-key`, `linear:rejected`, `linear:rate-limited`), else Linear's
/// or the network's own words. The key never appears in one.
fn scrub(text: &str, key: &str) -> String {
    if key.is_empty() {
        text.to_string()
    } else {
        text.replace(key, "<key>")
    }
}

/// POST one query to `url` with `key` and return its `data`.
fn graphql(url: &str, key: &str, query: &str, variables: Value) -> Result<Value, String> {
    let body = json!({ "query": query, "variables": variables });
    let res = engine::http()
        .post(url)
        // a personal API key goes in as it is (OAuth tokens would be "Bearer …")
        .header("Authorization", key)
        .config()
        // Linear answers a bad key or a rate limit with 4xx and a JSON body
        .http_status_as_error(false)
        .build()
        .send_json(&body)
        .map_err(|e| format!("linear:unreachable:{}", scrub(&e.to_string(), key)))?;
    let status = res.status().as_u16();
    let reply: Value = res
        .into_body()
        .with_config()
        .limit(REPLY_MAX)
        .read_json()
        .map_err(|_| if status == 401 || status == 403 { "linear:rejected".to_string() } else { format!("linear:http:{status}") })?;
    let first_error = reply.pointer("/errors/0");
    let code = first_error.and_then(|e| e.pointer("/extensions/code")).and_then(Value::as_str).unwrap_or("");
    if status == 401 || status == 403 || code == "AUTHENTICATION_ERROR" || code == "FORBIDDEN" {
        return Err("linear:rejected".into());
    }
    if status == 429 || code == "RATELIMITED" {
        return Err("linear:rate-limited".into());
    }
    if let Some(e) = first_error {
        let msg = e.get("message").and_then(Value::as_str).unwrap_or("request failed");
        return Err(format!("linear:{}", scrub(msg, key)));
    }
    if !(200..300).contains(&status) {
        return Err(format!("linear:http:{status}"));
    }
    reply.get("data").cloned().ok_or_else(|| "linear:no data in the reply".to_string())
}



const ISSUE_FIELDS: &str = "id identifier title url priorityLabel updatedAt state { name type } team { key } assignee { name } labels(first: 6) { nodes { name } }";

fn text(v: &Value, pointer: &str) -> String {
    v.pointer(pointer).and_then(Value::as_str).unwrap_or("").to_string()
}

fn row_of(n: &Value) -> Option<LinearRow> {
    let id = text(n, "/id");
    if id.is_empty() {
        return None;
    }
    Some(LinearRow {
        id,
        identifier: text(n, "/identifier"),
        title: text(n, "/title"),
        url: text(n, "/url"),
        state: text(n, "/state/name"),
        state_type: text(n, "/state/type"),
        team: text(n, "/team/key"),
        assignee: Some(text(n, "/assignee/name")).filter(|a| !a.is_empty()),
        priority: text(n, "/priorityLabel"),
        labels: n
            .pointer("/labels/nodes")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|l| l.get("name").and_then(Value::as_str)).map(str::to_string).collect())
            .unwrap_or_default(),
        updated_at: text(n, "/updatedAt"),
    })
}

/// "ENG-123" → ("ENG", 123)
fn parse_identifier(q: &str) -> Option<(String, u64)> {
    let (team, number) = q.trim().split_once('-')?;
    if team.is_empty() || !team.chars().all(|c| c.is_ascii_alphanumeric()) || number.is_empty() || number.len() > 9 {
        return None;
    }
    Some((team.to_string(), number.parse().ok()?))
}

/// The `IssueFilter` for a search box: open issues (not completed, canceled or
/// duplicate), optionally the person's own; an "ENG-123" finds that issue
/// whatever its state; other text is matched against titles.
fn issue_filter(query: &str, mine: bool) -> Value {
    let q = query.trim();
    let mut f = serde_json::Map::new();
    if let Some((team, number)) = parse_identifier(q) {
        f.insert("team".into(), json!({ "key": { "eqIgnoreCase": team } }));
        f.insert("number".into(), json!({ "eq": number }));
    } else {
        f.insert("state".into(), json!({ "type": { "nin": ["completed", "canceled", "duplicate"] } }));
        if !q.is_empty() {
            f.insert("title".into(), json!({ "containsIgnoreCase": q }));
        }
    }
    if mine {
        f.insert("assignee".into(), json!({ "isMe": { "eq": true } }));
    }
    Value::Object(f)
}

fn list_issues(url: &str, key: &str, query: &str, mine: bool) -> Result<Vec<LinearRow>, String> {
    if query.len() > QUERY_MAX {
        return Err("linear:the search is too long".into());
    }
    let q = format!("query Issues($filter: IssueFilter, $first: Int!) {{ issues(filter: $filter, first: $first, orderBy: updatedAt) {{ nodes {{ {ISSUE_FIELDS} }} }} }}");
    let data = graphql(url, key, &q, json!({ "filter": issue_filter(query, mine), "first": LIST_MAX }))?;
    Ok(data.pointer("/issues/nodes").and_then(Value::as_array).map(|a| a.iter().filter_map(row_of).collect()).unwrap_or_default())
}

fn issue_detail(url: &str, key: &str, id: &str) -> Result<LinearDetail, String> {
    if id.is_empty() || id.len() > 100 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("linear:not an issue id".into());
    }
    let q = format!(
        "query Issue($id: String!, $comments: Int!) {{ issue(id: $id) {{ {ISSUE_FIELDS} description comments(first: $comments, orderBy: createdAt) {{ nodes {{ body createdAt user {{ name }} }} }} }} }}"
    );
    let data = graphql(url, key, &q, json!({ "id": id, "comments": COMMENTS_MAX }))?;
    let n = data.get("issue").filter(|v| v.is_object()).ok_or("linear:that issue isn't there any more")?;
    let row = row_of(n).ok_or("linear:that issue isn't there any more")?;
    let mut comments: Vec<LinearComment> = n
        .pointer("/comments/nodes")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|c| LinearComment { author: Some(text(c, "/user/name")).filter(|a| !a.is_empty()).unwrap_or_else(|| "someone".into()), body: text(c, "/body"), created_at: text(c, "/createdAt") })
                .collect()
        })
        .unwrap_or_default();
    // oldest first, whatever order Linear used (ISO timestamps sort as text)
    comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    Ok(LinearDetail { row, description: text(n, "/description"), comments })
}

fn viewer(url: &str, key: &str) -> Result<LinearViewer, String> {
    let data = graphql(url, key, "query Me { viewer { name } organization { name } }", json!({}))?;
    Ok(LinearViewer { name: text(&data, "/viewer/name"), org: Some(text(&data, "/organization/name")).filter(|o| !o.is_empty()) })
}

fn need_key() -> Result<String, String> {
    stored_key().ok_or_else(|| "linear:no-key".to_string())
}

/// Is a key saved? No network, and never the key itself.
#[tauri::command(async)]
pub fn linear_status() -> bool {
    stored_key().is_some()
}

/// Checks a pasted key against Linear and keeps it in the keychain only when
/// Linear accepts it. Returns who it belongs to, for the confirmation.
#[tauri::command(async)]
pub fn linear_connect(key: String) -> Result<LinearViewer, String> {
    let key = key.trim();
    if !valid_key(key) {
        return Err("linear:key-format".into());
    }
    let who = viewer(ENDPOINT, key)?;
    store_key(key)?;
    Ok(who)
}

#[tauri::command(async)]
pub fn linear_disconnect() {
    forget_key();
}

/// Open issues, newest activity first (the search box and "Assigned to me").
#[tauri::command(async)]
pub fn linear_issues(query: String, mine: bool) -> Result<Vec<LinearRow>, String> {
    list_issues(ENDPOINT, &need_key()?, &query, mine)
}

#[tauri::command(async)]
pub fn linear_issue(id: String) -> Result<LinearDetail, String> {
    issue_detail(ENDPOINT, &need_key()?, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::time::Duration;

    /// What the fake Linear saw of one request.
    struct Seen {
        headers: Vec<(String, String)>,
        body: Value,
    }

    /// A one-shot HTTP server on this machine that answers `status` with
    /// `reply`. NEVER the real api.linear.app.
    fn fake_linear(status: &'static str, reply: Value) -> (String, mpsc::Receiver<Seen>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            sock.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0u8; 2048];
            let head_end = loop {
                let n = sock.read(&mut chunk).unwrap();
                assert!(n > 0);
                buf.extend_from_slice(&chunk[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break i + 4;
                }
            };
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let headers: Vec<(String, String)> = head
                .split("\r\n")
                .skip(1)
                .filter_map(|l| l.split_once(':'))
                .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
                .collect();
            let len: usize = headers.iter().find(|(k, _)| k == "content-length").map(|(_, v)| v.parse().unwrap()).unwrap_or(0);
            while buf.len() < head_end + len {
                let n = sock.read(&mut chunk).unwrap();
                assert!(n > 0);
                buf.extend_from_slice(&chunk[..n]);
            }
            let body: Value = serde_json::from_slice(&buf[head_end..head_end + len]).unwrap();
            let payload = reply.to_string();
            let out = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len());
            sock.write_all(out.as_bytes()).unwrap();
            let _ = tx.send(Seen { headers, body });
        });
        (format!("http://127.0.0.1:{}/graphql", addr.port()), rx)
    }

    #[test]
    fn keys_are_one_plain_header_value() {
        assert!(valid_key("lin_api_AbC123xyz"));
        for bad in ["", "two words", "line\nbreak", "tab\t", "é", &"k".repeat(KEY_MAX + 1)] {
            assert!(!valid_key(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_search_becomes_a_filter() {
        // open issues by default
        assert_eq!(issue_filter("", false), json!({ "state": { "type": { "nin": ["completed", "canceled", "duplicate"] } } }));
        // text matches titles, "mine" adds the assignee
        let f = issue_filter("  login bug ", true);
        assert_eq!(f["title"]["containsIgnoreCase"], "login bug");
        assert_eq!(f["assignee"]["isMe"]["eq"], true);
        // an identifier finds that very issue, whatever its state
        let f = issue_filter("eng-123", false);
        assert_eq!((f["team"]["key"]["eqIgnoreCase"].as_str(), f["number"]["eq"].as_u64()), (Some("eng"), Some(123)));
        assert!(f.get("state").is_none() && f.get("title").is_none());
        // a dash in ordinary text is just text
        assert!(issue_filter("fix the re-render", false).get("title").is_some());
        assert_eq!(parse_identifier("ENG-"), None);
        assert_eq!(parse_identifier("-12"), None);
        assert_eq!(parse_identifier("a b-1"), None);
    }

    fn node(n: u32) -> Value {
        json!({
            "id": format!("uuid-{n}"), "identifier": format!("ENG-{n}"), "title": format!("Fix {n}"),
            "url": format!("https://linear.app/acme/issue/ENG-{n}"), "priorityLabel": "High", "updatedAt": "2026-10-09T10:00:00.000Z",
            "state": { "name": "In Progress", "type": "started" }, "team": { "key": "ENG" }, "assignee": { "name": "Ada" },
            "labels": { "nodes": [{ "name": "bug" }, { "name": "auth" }] }
        })
    }

    #[test]
    fn the_list_goes_out_with_the_key_and_variables_only() {
        let (url, rx) = fake_linear("200 OK", json!({ "data": { "issues": { "nodes": [node(1), node(2), { "id": null }] } } }));
        // text with GraphQL / quote characters travels as a variable, never inside the query
        let rows = list_issues(&url, "lin_api_secretkey", "x\") { id } mutation { y", true).unwrap();
        assert_eq!(rows.len(), 2, "a node without an id is dropped");
        assert_eq!(rows[0], LinearRow {
            id: "uuid-1".into(), identifier: "ENG-1".into(), title: "Fix 1".into(), url: "https://linear.app/acme/issue/ENG-1".into(),
            state: "In Progress".into(), state_type: "started".into(), team: "ENG".into(), assignee: Some("Ada".into()),
            priority: "High".into(), labels: vec!["bug".into(), "auth".into()], updated_at: "2026-10-09T10:00:00.000Z".into(),
        });
        let seen = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let header = |k: &str| seen.headers.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        // a personal API key is the whole header value (no "Bearer")
        assert_eq!(header("authorization"), Some("lin_api_secretkey"));
        let query = seen.body["query"].as_str().unwrap();
        assert!(query.starts_with("query Issues(") && !query.contains("mutation") && !query.contains("secretkey"));
        assert!(!query.contains("x\")"), "the search text is not part of the query");
        assert_eq!(seen.body["variables"]["filter"]["title"]["containsIgnoreCase"], "x\") { id } mutation { y");
        assert_eq!(seen.body["variables"]["first"], LIST_MAX);
    }

    #[test]
    fn an_issue_comes_with_its_comments_oldest_first() {
        let mut n = node(7);
        n["description"] = json!("The login redirect loops.");
        n["comments"] = json!({ "nodes": [
            { "body": "second", "createdAt": "2026-10-02T00:00:00Z", "user": { "name": "Bo" } },
            { "body": "first", "createdAt": "2026-10-01T00:00:00Z", "user": null },
        ] });
        let (url, rx) = fake_linear("200 OK", json!({ "data": { "issue": n } }));
        let d = issue_detail(&url, "k", "uuid-7").unwrap();
        assert_eq!((d.row.identifier.as_str(), d.description.as_str()), ("ENG-7", "The login redirect loops."));
        let order: Vec<(&str, &str)> = d.comments.iter().map(|c| (c.body.as_str(), c.author.as_str())).collect();
        assert_eq!(order, [("first", "someone"), ("second", "Bo")]);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap().body["variables"]["id"], "uuid-7");
        // an id that isn't an id never reaches the network
        assert_eq!(issue_detail("http://127.0.0.1:1/x", "k", "a\" b").unwrap_err(), "linear:not an issue id");
        // a vanished issue
        let (url, _rx) = fake_linear("200 OK", json!({ "data": { "issue": null } }));
        assert!(issue_detail(&url, "k", "gone").unwrap_err().contains("isn't there"));
    }

    #[test]
    fn failures_have_codes_and_never_the_key() {
        let (url, _rx) = fake_linear("401 Unauthorized", json!({ "errors": [{ "message": "Authentication required", "extensions": { "code": "AUTHENTICATION_ERROR" } }] }));
        assert_eq!(viewer(&url, "lin_api_k").unwrap_err(), "linear:rejected");
        // Linear reports a rate limit with a 4xx and a code
        let (url, _rx) = fake_linear("400 Bad Request", json!({ "errors": [{ "message": "Rate limit exceeded", "extensions": { "code": "RATELIMITED" } }] }));
        assert_eq!(list_issues(&url, "lin_api_k", "", false).unwrap_err(), "linear:rate-limited");
        // a query error shows Linear's words, with the key cut out should it echo it
        let (url, _rx) = fake_linear("200 OK", json!({ "errors": [{ "message": "Bad filter lin_api_k" }] }));
        let e = list_issues(&url, "lin_api_k", "", false).unwrap_err();
        assert!(e.starts_with("linear:Bad filter") && !e.contains("lin_api_k"), "{e}");
        // nothing listens: unreachable, key scrubbed
        let e = list_issues("http://127.0.0.1:1/graphql", "lin_api_k", "", false).unwrap_err();
        assert!(e.starts_with("linear:unreachable:") && !e.contains("lin_api_k"), "{e}");
        // who a key belongs to
        let (url, _rx) = fake_linear("200 OK", json!({ "data": { "viewer": { "name": "Ada" }, "organization": { "name": "Acme" } } }));
        assert_eq!(viewer(&url, "k").unwrap(), LinearViewer { name: "Ada".into(), org: Some("Acme".into()) });
        assert_eq!(list_issues("http://x", "k", &"q".repeat(QUERY_MAX + 1), false).unwrap_err(), "linear:the search is too long");
    }

    /// The real OS keychain, with a throwaway account name (never the real
    /// key's): set, read, overwrite, delete, read again. The guard deletes the
    /// entry even when an assertion fails.
    /// `cargo test linear -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn the_keychain_round_trips_a_key() {
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                if let Some(e) = entry_named(&self.0) {
                    let _ = e.delete_credential();
                }
            }
        }
        let name = format!("linear-api-key-test-{}", std::process::id());
        let _cleanup = Cleanup(name.clone());
        let e = entry_named(&name).expect("keychain entry");
        let read = || e.get_password().ok().filter(|k| !k.is_empty());
        assert_eq!(read(), None);
        e.set_password("lin_api_first").unwrap();
        assert_eq!(read().as_deref(), Some("lin_api_first"));
        e.set_password("lin_api_second").unwrap();
        assert_eq!(read().as_deref(), Some("lin_api_second"));
        e.delete_credential().unwrap();
        assert_eq!(read(), None);
    }
}
