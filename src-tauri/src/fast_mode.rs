//! Fast mode (the model picker's "Fast" switch, per session; off by default).
//!
//! Codex only. `-c service_tier="fast"` on `exec` and `app-server`: probed on
//! codex-cli 0.169.0 against fake-responses.py, which logs the request's
//! `service_tier`: "fast" reaches the Responses API as `"service_tier":
//! "priority"` (no flag = none sent; "flex" stays "flex"). On a ChatGPT plan
//! that spends the plan's limits faster; on an API key the priority tier costs
//! more per token. Never for an account on an endpoint (a gateway's own
//! tiers, if any, are not OpenAI's).
//!
//! Claude Code's fast mode was looked at and left out: 2.1.325 takes
//! `--settings '{"fastMode":true}'` (it clears the "sdk_opt_in_required"
//! reason in `init`), but the mode then depends on an availability check
//! against Anthropic (`/api/claude_code_penguin_mode`) that can't be answered
//! offline, and the CLI's own words say it "requires usage credits" on a
//! subscription: extra billing, which is the owner's call, not this switch's.

use crate::model::{Profile, Provider, Session};

/// The `-c` override a Codex turn of this session carries, if any.
pub fn codex_args(profile: &Profile, session: &Session) -> Option<&'static str> {
    (supported(profile) && session.fast).then_some("service_tier=\"fast\"")
}

/// Whether the account can run in Fast mode (the picker shows the switch only then).
pub fn supported(profile: &Profile) -> bool {
    profile.provider == Provider::Codex && profile.endpoint.is_none()
}

/// The model picker's switch: refused for an account that has no Fast mode,
/// so a stale window can't set it on one. It takes effect from the next turn.
#[tauri::command]
pub fn set_session_fast(session_id: String, on: bool, state: tauri::State<crate::AppState>) -> Result<Session, String> {
    let mut store = state.store.lock().unwrap();
    let sess = store.sessions.get(&session_id).ok_or("session not found")?;
    if on {
        let profile = store.profiles.iter().find(|p| p.id == sess.profile_id).ok_or("fast:no-account")?;
        if !supported(profile) {
            return Err("fast:unsupported".into());
        }
    }
    let sess = store.sessions.get_mut(&session_id).ok_or("session not found")?;
    sess.fast = on;
    let out = sess.clone();
    store.save_session(&out);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(provider: Provider) -> Profile {
        serde_json::from_value(serde_json::json!({"id": "p", "label": "p", "provider": provider.as_str(), "created_at": 0})).unwrap()
    }
    fn session(fast: bool) -> Session {
        serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0, "fast": fast
        }))
        .unwrap()
    }

    #[test]
    fn only_codex_vendor_accounts_and_only_when_on() {
        let codex = profile(Provider::Codex);
        assert_eq!(codex_args(&codex, &session(true)), Some("service_tier=\"fast\""));
        assert_eq!(codex_args(&codex, &session(false)), None);
        assert_eq!(codex_args(&profile(Provider::Claude), &session(true)), None);
        let mut ep = codex.clone();
        ep.endpoint = Some(crate::model::Endpoint { preset: "custom".into(), base_url: "https://gw.example".into(), ..Default::default() });
        assert_eq!(codex_args(&ep, &session(true)), None);
        // an old session file has no field: off
        let old: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "title": "t", "workdir": "/tmp", "profile_id": "p", "messages": [], "handoffs": [],
            "created_at": 0, "updated_at": 0
        }))
        .unwrap();
        assert!(!old.fast);
        // and an off switch isn't written
        assert!(!serde_json::to_string(&old).unwrap().contains("\"fast\""));
    }
}
