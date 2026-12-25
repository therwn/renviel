//! Custom model endpoints (`model::Endpoint`): validation of what the form
//! sends, and the presets whose terms matter. The record is applied to the
//! CLI's environment / arguments in `engine::endpoint_env_ops` and
//! `engine::codex_endpoint_args`; the token lives in the keychain.
//!
//! Nothing here sends a request: a URL typed into the form is only checked
//! for its shape, so the token never leaves the machine before a turn the
//! person starts.

use crate::model::{is_choice_id, Endpoint};

/// The presets the form offers, and whether the key of that service is a
/// flat-rate coding plan (its terms are personal interactive use: such an
/// account never runs on a timer). `custom` is any gateway the person runs or
/// pays for themselves: OpenRouter, LiteLLM, a company proxy, a pay-per-token
/// API. Z.ai's and MiniMax's keys are plan keys as often as pay-per-token
/// ones and look the same, so they take the stricter reading.
pub const PRESETS: &[(&str, bool)] = &[
    ("openrouter", false),
    ("zai", true),
    ("deepseek", false),
    ("minimax", true),
    ("custom", false),
];

/// An endpoint URL: `https`, or `http` for this machine only (a local
/// gateway or model server). No credentials in it, no query or fragment (the
/// CLI appends its own paths), no control characters, a plain host and port.
/// Returns the normalized URL (lower-case host, no trailing slash).
pub fn parse_url(raw: &str) -> Result<String, String> {
    let bad = |why: &str| Err(format!("endpoint:url:{why}"));
    let s = raw.trim();
    if s.is_empty() || s.len() > 300 {
        return bad("length");
    }
    if s.chars().any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '@' | '?' | '#' | '"' | '\'' | '`' | '<' | '>' | '{' | '}' | '|' | '^')) {
        return bad("characters");
    }
    let (scheme, rest) = if let Some(r) = s.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = s.strip_prefix("http://") {
        ("http", r)
    } else {
        return bad("scheme");
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let (host, port) = split_host_port(authority).ok_or_else(|| "endpoint:url:host".to_string())?;
    if scheme == "http" && !is_local_host(&host) {
        return bad("http");
    }
    if path.split('/').any(|seg| seg == ".." || seg == ".") {
        return bad("path");
    }
    if !path.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | '~' | '/' | '%')) {
        return bad("path");
    }
    let path = path.trim_end_matches('/');
    let host = if host.contains(':') { format!("[{host}]") } else { host };
    Ok(match port {
        Some(p) => format!("{scheme}://{host}:{p}{path}"),
        None => format!("{scheme}://{host}{path}"),
    })
}

/// `host`, `host:port` or `[v6]:port` → lower-case host (no brackets) and port.
fn split_host_port(authority: &str) -> Option<(String, Option<u16>)> {
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let (h, rest) = v6.split_once(']')?;
        let port = match rest {
            "" => None,
            r => Some(r.strip_prefix(':')?),
        };
        if h.is_empty() || !h.chars().all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.') || !h.contains(':') {
            return None;
        }
        (h.to_string(), port)
    } else {
        let (h, port) = match authority.rsplit_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        };
        if h.is_empty()
            || h.starts_with(['.', '-'])
            || h.ends_with(['.', '-'])
            || h.contains("..")
            || !h.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        {
            return None;
        }
        (h.to_ascii_lowercase(), port)
    };
    let port = match port {
        None => None,
        Some(p) => {
            if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            Some(p.parse::<u16>().ok().filter(|n| *n > 0)?)
        }
    };
    Some((host, port))
}

fn is_local_host(host: &str) -> bool {
    host == "localhost" || host == "127.0.0.1" || host == "::1" || host.ends_with(".localhost")
}

/// What an account on this endpoint is called: its host (no `www.`).
pub fn host_label(base_url: &str) -> String {
    let rest = base_url.split_once("://").map_or(base_url, |(_, r)| r);
    let authority = rest.split('/').next().unwrap_or(rest);
    let host = split_host_port(authority).map_or_else(|| authority.to_string(), |(h, _)| h);
    host.strip_prefix("www.").unwrap_or(&host).to_string()
}

/// May a save go ahead without a typed token? Only when the account already
/// has one stored AND the address is the one it was stored for: the saved
/// token signs requests to that address only, so re-pointing an account takes
/// the token again (a call to this command from a compromised page must not
/// be able to carry the stored one to another host).
pub fn token_decision(existing_url: Option<&str>, new_url: &str, typed: bool, stored: bool) -> Result<(), &'static str> {
    if typed {
        return Ok(());
    }
    if existing_url != Some(new_url) {
        return Err("endpoint:token-needed");
    }
    if !stored {
        return Err("endpoint:token-missing");
    }
    Ok(())
}

/// A token as a header value: printable ASCII, no whitespace, a sane length.
pub fn valid_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 1000 && t.chars().all(|c| c.is_ascii_graphic())
}

/// The record a form's fields make, or an `endpoint:*` code the form
/// translates. Models are optional; each is one plain argv token
/// (`model::is_choice_id`).
pub fn build(preset: &str, base_url: &str, model: Option<&str>, fast_model: Option<&str>) -> Result<Endpoint, String> {
    let plan = PRESETS
        .iter()
        .find(|(id, _)| *id == preset)
        .map(|(_, plan)| *plan)
        .ok_or_else(|| "endpoint:preset".to_string())?;
    let base_url = parse_url(base_url)?;
    let model = clean_model(model)?;
    let fast_model = clean_model(fast_model)?;
    Ok(Endpoint { preset: preset.to_string(), base_url, model, fast_model, plan })
}

fn clean_model(m: Option<&str>) -> Result<Option<String>, String> {
    match m.map(str::trim).filter(|m| !m.is_empty()) {
        None => Ok(None),
        Some(m) if is_choice_id(m) => Ok(Some(m.to_string())),
        Some(_) => Err("endpoint:model".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_urls_are_normalized() {
        assert_eq!(parse_url("https://openrouter.ai/api").unwrap(), "https://openrouter.ai/api");
        assert_eq!(parse_url("https://API.Z.AI/api/anthropic/").unwrap(), "https://api.z.ai/api/anthropic");
        assert_eq!(parse_url("https://gateway.example.com:8443/v1").unwrap(), "https://gateway.example.com:8443/v1");
        assert_eq!(parse_url("https://api.deepseek.com/anthropic").unwrap(), "https://api.deepseek.com/anthropic");
    }

    #[test]
    fn plain_http_is_for_this_machine_only() {
        assert_eq!(parse_url("http://localhost:11434").unwrap(), "http://localhost:11434");
        assert_eq!(parse_url("http://127.0.0.1:4000/v1").unwrap(), "http://127.0.0.1:4000/v1");
        assert_eq!(parse_url("http://[::1]:4000").unwrap(), "http://[::1]:4000");
        assert_eq!(parse_url("http://gateway.example.com").unwrap_err(), "endpoint:url:http");
        assert_eq!(parse_url("http://127.0.0.1.evil.com").unwrap_err(), "endpoint:url:http");
    }

    #[test]
    fn urls_that_hide_where_a_token_goes_are_refused() {
        for bad in [
            "https://user:pw@example.com",
            "https://example.com@evil.com/api",
            "https://example.com/api?x=1",
            "https://example.com/api#frag",
            "https://exa mple.com",
            "https://example.com/../x",
            "https://example.com\\@evil.com",
            "ftp://example.com",
            "example.com",
            "https://",
            "https://.example.com",
            "https://exa..mple.com",
            "https://example.com:0",
            "https://example.com:99999",
            "https://example.com:80a",
            "https://exa_mple.com",
            "https://example.com/a\nb",
        ] {
            assert!(parse_url(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(parse_url(&format!("https://example.com/{}", "a".repeat(400))).is_err());
    }

    #[test]
    fn the_host_names_the_account() {
        assert_eq!(host_label("https://openrouter.ai/api"), "openrouter.ai");
        assert_eq!(host_label("https://www.example.com:8443/x"), "example.com");
        assert_eq!(host_label("http://[::1]:4000"), "::1");
    }

    #[test]
    fn tokens_are_one_printable_header_value() {
        assert!(valid_token("sk-or-v1-abc123_DEF.ghi"));
        for bad in ["", "has space", "tab\there", "new\nline", "ünicode", &"x".repeat(1001)] {
            assert!(!valid_token(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_saved_token_only_follows_its_own_address() {
        let a = Some("https://openrouter.ai/api");
        // typed now: always fine
        assert_eq!(token_decision(a, "https://evil.example.com", true, true), Ok(()));
        // nothing typed: only the same address, with the token still stored
        assert_eq!(token_decision(a, "https://openrouter.ai/api", false, true), Ok(()));
        assert_eq!(token_decision(a, "https://evil.example.com", false, true), Err("endpoint:token-needed"));
        assert_eq!(token_decision(a, "https://openrouter.ai/api/v2", false, true), Err("endpoint:token-needed"));
        assert_eq!(token_decision(a, "https://openrouter.ai/api", false, false), Err("endpoint:token-missing"));
        // a new account has no saved address to follow
        assert_eq!(token_decision(None, "https://openrouter.ai/api", false, true), Err("endpoint:token-needed"));
    }

    #[test]
    fn presets_and_models_are_checked() {
        let ep = build("zai", "https://api.z.ai/api/anthropic", Some(" glm-5.3 "), Some("")).unwrap();
        assert_eq!(ep.model.as_deref(), Some("glm-5.3"));
        assert_eq!(ep.fast_model, None);
        assert!(ep.plan, "Z.ai's key may be a coding plan: interactive use only");
        assert!(!build("openrouter", "https://openrouter.ai/api", None, None).unwrap().plan);
        assert!(!build("custom", "https://gw.example.com", None, None).unwrap().plan);
        assert_eq!(build("nope", "https://x.example.com", None, None).unwrap_err(), "endpoint:preset");
        assert_eq!(build("custom", "https://x.example.com", Some("--yolo"), None).unwrap_err(), "endpoint:model");
        assert_eq!(build("custom", "https://x.example.com", Some("two words"), None).unwrap_err(), "endpoint:model");
    }
}
