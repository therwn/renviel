// Anonymous usage counts (Settings → Data → "Share anonymous usage counts",
// on by default, described in the privacy policy and the docs). Nothing is sent
// before the first-run tour, which says so with the same switch, is finished
// or skipped (`settings.onboarded`). While the app runs it POSTs one tiny request every 15 minutes to the worker's /v1/ping:
//   { v: app version, os: "macos"|"windows", first, day, month }
// No install id, no account, nothing about the user's work — the server
// only increments aggregate counters (15-minute "open now" buckets, daily and
// monthly actives, first runs) and never stores the IP. De-duplication
// happens here: `day`/`month` hold the server's last bucket we were counted
// in (the server says which bucket "now" is in its reply), so an app is
// counted once per day/month without anything identifying it.
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::model::Settings;
use crate::{engine, store};

/// The server counts one "open now" slot per 15 minutes, and every ping costs it
/// a request and a write: never shorten it.
const INTERVAL: Duration = Duration::from_secs(15 * 60);
/// how often the end of the tour is looked for (nothing is sent meanwhile)
const TOUR_POLL: Duration = Duration::from_secs(30);

#[derive(Default, Serialize, Deserialize)]
struct PingState {
    /// a first-run count was accepted
    #[serde(default)]
    first_sent: bool,
    /// server day bucket (YYYY-MM-DD, UTC) we were last counted in
    #[serde(default)]
    day: String,
    /// server month bucket (YYYY-MM, UTC)
    #[serde(default)]
    month: String,
}

#[derive(Deserialize)]
struct Reply {
    day: String,
    month: String,
}

fn state_path() -> PathBuf {
    store::app_dir().join("usage-ping.json")
}

fn endpoint() -> String {
    format!("{}/v1/ping", crate::auth_base())
}

fn os() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else {
        "macos"
    }
}

/// Starts the background loop. Only the builds release.sh makes are counted:
/// a debug build, and a copy built from source (a fork's too), stays silent
/// unless RENVIEL_USAGE_PING=1.
pub fn start(store: Arc<Mutex<store::Store>>, version: String) {
    if (cfg!(debug_assertions) || !crate::official_build()) && std::env::var("RENVIEL_USAGE_PING").ok().as_deref() != Some("1") {
        return;
    }
    std::thread::spawn(move || loop {
        let (send, wait) = store.lock().map(|s| due(&s.settings)).unwrap_or((false, INTERVAL));
        if send {
            ping(&version);
        }
        std::thread::sleep(wait);
    });
}

/// Whether to send now, and how long to wait for the next look.
fn due(s: &Settings) -> (bool, Duration) {
    if !s.onboarded {
        return (false, TOUR_POLL);
    }
    (s.usage_stats, INTERVAL)
}

fn ping(version: &str) {
    let path = state_path();
    let mut st: PingState = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let body = serde_json::json!({
        "v": version,
        "os": os(),
        "first": !st.first_sent,
        "day": st.day,
        "month": st.month,
    });
    // offline or a non-2xx reply (429 = the worker throttled us, nothing was
    // counted) → keep the state, so the next ping still carries first=true
    // and the old buckets and is counted then
    let Ok(mut res) = engine::http().post(endpoint()).send_json(&body) else {
        return;
    };
    let Ok(reply) = res.body_mut().read_json::<Reply>() else {
        return;
    };
    st.first_sent = true;
    st.day = reply.day;
    st.month = reply.month;
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = store::try_write_json(&path, &st);
}

#[cfg(test)]
mod tests {
    /// The server's "open now" slot is 15 minutes.
    #[test]
    fn the_interval_is_one_slot() {
        assert_eq!(super::INTERVAL.as_secs(), 900);
    }

    /// Nothing goes out before the person was told in the tour, nor after
    /// they turned the counts off there.
    #[test]
    fn nothing_is_sent_before_the_tour_is_over() {
        use super::{due, Settings, INTERVAL, TOUR_POLL};
        let s = |onboarded, usage_stats| Settings { onboarded, usage_stats, ..Settings::default() };
        assert_eq!(due(&Settings::default()), (false, TOUR_POLL));
        assert_eq!(due(&s(false, true)), (false, TOUR_POLL));
        assert_eq!(due(&s(true, true)), (true, INTERVAL));
        assert_eq!(due(&s(true, false)), (false, INTERVAL));
    }

    /// End-to-end against a local worker:
    /// `HOME=<tmp> RENVIEL_AUTH_URL=http://127.0.0.1:8787 cargo test usage_ping -- --ignored`
    /// (wrangler dev --local-upstream auth.renviel.com)
    #[test]
    #[ignore]
    fn pings_local_worker() {
        super::ping("0.1.1");
        let st: super::PingState =
            serde_json::from_str(&std::fs::read_to_string(super::state_path()).unwrap()).unwrap();
        assert!(st.first_sent);
        assert_eq!(st.day.len(), 10);
        assert_eq!(st.month.len(), 7);
    }
}
