//! The updater's "not older than this build" rule, read from the update's
//! SIGNATURE instead of the feed.
//!
//! A release can be rebuilt under the same version (release.sh reruns over its
//! tag; until 2026-10-25 every build was 1.0.0, now each release bumps 0.0.x),
//! so which of two builds is the later one used to rest on the feed's
//! `pub_date` — an unsigned field of `latest.json`. Whoever can write the
//! releases repository's assets could put an older, validly signed build of the
//! same version there with a newer `pub_date` and
//! the updater would install it (a downgrade to a build with a known bug).
//!
//! The minisign signature file Tauri writes carries a signed *trusted
//! comment*: `timestamp:<unix>\tfile:<name>\tversion:<v>`. The signature
//! covers it, so it cannot be changed without the private key.
//! tauri-plugin-updater 2.12 checks the signed `version` against the
//! announced one but never reads the timestamp; this module does, with the
//! same parser (`minisign-verify`) the plugin uses so both see the same
//! comment.
//!
//! Two moments:
//! - `update_check`, where the plugin has not looked at the signature yet
//!   (it is the feed's string; nothing proves it matches the file). A refusal
//!   here only keeps a stale update from being OFFERED.
//! - `update_install`, right after the plugin's `download` returned: by then
//!   it verified the signature against the downloaded bytes, so the comment
//!   is authentic, and this is the check that actually counts.

use base64::Engine as _;
use minisign_verify::Signature;
use std::fmt;

/// How far before this build's own time a signed timestamp may sit. The
/// build time is stamped when `release.sh` starts and signing comes later on
/// the same machine, so a build of the same or a later run is never behind
/// it; the slack is only a margin for a clock that was set back a little.
pub const SLACK_SECS: i64 = 3600;

/// What the signature says about the update (only trustworthy once the
/// plugin verified the signature against the bytes).
#[derive(Debug, PartialEq, Eq)]
pub struct Signed {
    /// when the artifact was signed, epoch seconds
    pub timestamp: i64,
    pub version: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// not base64, not a minisign signature, or not UTF-8
    Unreadable,
    /// the trusted comment has no usable `timestamp:`
    NoTimestamp,
    /// the trusted comment names no `version:` (the plugin only compares the
    /// version when there is one, so a signature without it would skip that)
    NoVersion,
    /// signed more than `SLACK_SECS` before this build was made
    Older { signed: i64, built: i64 },
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Refusal::Unreadable => {
                write!(f, "the update's signature could not be read, so it was not installed")
            }
            Refusal::NoTimestamp => write!(
                f,
                "the update's signature does not say when it was made, so it was not installed"
            ),
            Refusal::NoVersion => write!(
                f,
                "the update's signature does not say which version it is, so it was not installed"
            ),
            Refusal::Older { .. } => write!(
                f,
                "the update on offer is an older build than the one you are running, so it was not installed"
            ),
        }
    }
}

/// `timestamp:` and `version:` of a trusted comment (tab-separated
/// `key:value` pairs). The first of each key wins, like the plugin's own
/// `version:` read; a first `timestamp:` that is not plain digits is
/// refused, never skipped for a later one.
fn comment_fields(comment: &str) -> Result<Signed, Refusal> {
    let field = |key: &str| comment.split('\t').find_map(|f| f.strip_prefix(key));
    let timestamp = field("timestamp:")
        .filter(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|t| t.parse::<i64>().ok())
        .filter(|t| *t > 0)
        .ok_or(Refusal::NoTimestamp)?;
    let version = field("version:").map(str::trim).filter(|v| !v.is_empty()).ok_or(Refusal::NoVersion)?;
    Ok(Signed { timestamp, version: version.to_string() })
}

/// Reads a signature as the feed carries it (the base64 of the `.sig` file).
pub fn read(signature: &str) -> Result<Signed, Refusal> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(signature.trim())
        .map_err(|_| Refusal::Unreadable)?;
    let text = std::str::from_utf8(&raw).map_err(|_| Refusal::Unreadable)?;
    let sig = Signature::decode(text).map_err(|_| Refusal::Unreadable)?;
    comment_fields(sig.trusted_comment())
}

/// Whether a signed timestamp is acceptable for a running build made at
/// `built` (0 = a local build, which has no time of its own: nothing to
/// compare against, a signed timestamp is still required).
pub fn not_older(signed: i64, built: i64) -> bool {
    built <= 0 || signed >= built.saturating_sub(SLACK_SECS)
}

/// The whole rule: the signature must be readable, carry a timestamp and a
/// version, and not have been signed before this build was made. Returns
/// what it said.
pub fn check(signature: &str, built: i64) -> Result<Signed, Refusal> {
    let signed = read(signature)?;
    if !not_older(signed.timestamp, built) {
        return Err(Refusal::Older { signed: signed.timestamp, built });
    }
    Ok(signed)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// the `.sig` the real release build wrote for Renviel.app.tar.gz
    /// (untracked build output; public by nature: a signature)
    const REAL: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUakZqYWQ2Vkt5ejc1KzRUdTdlU2hlUjZ6NzB6SUdyOTNNMzBQaWJYZmFGVm5mSld5bDViQ3IxdGVobFhlVjZmcFBNRmprbXJxSUpZOWowNzJFQndLM0dIcUpORUZKbmdVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkxNjQyNjM1CWZpbGU6UmVudmllbC5hcHAudGFyLmd6CXZlcnNpb246MS4wLjAKdkhBbHdrdWtGY1dWUnMrMXFJbG9qeHJHZWk1cWRLb1ZmYkZOaEQ1K1VKbmlKU2JobWtRSnF2anVWWGlEK01ZTFR6dGdTNDNkV0hwMEJTeFMvL0NOQ2c9PQo=";

    /// a signature file of the real shape with the given trusted comment
    /// (the cryptographic bytes are filler: this module only reads)
    fn sig_with(comment: &str) -> String {
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let mut head = vec![0x45u8, 0x64];
        head.extend_from_slice(&[7u8; 72]); // key id (8) + signature (64)
        let file = format!(
            "untrusted comment: signature from tauri secret key\n{}\ntrusted comment: {}\n{}\n",
            b64(&head),
            comment,
            b64(&[9u8; 64])
        );
        b64(file.as_bytes())
    }

    fn stamped(ts: i64) -> String {
        sig_with(&format!("timestamp:{ts}\tfile:Renviel.app.tar.gz\tversion:1.0.0"))
    }

    #[test]
    fn reads_the_real_signature_of_a_release_build() {
        let s = read(REAL).unwrap();
        assert_eq!(s, Signed { timestamp: 1_791_642_635, version: "1.0.0".into() });
    }

    #[test]
    fn an_older_build_is_refused_and_a_newer_one_passes() {
        let built = 1_791_000_000;
        // signed a day before this build was made: the replay case
        assert_eq!(
            check(&stamped(built - 86_400), built),
            Err(Refusal::Older { signed: built - 86_400, built })
        );
        // a later build
        assert_eq!(check(&stamped(built + 86_400), built).unwrap().timestamp, built + 86_400);
        // the very same build (signed a little after its stamp)
        assert!(check(&stamped(built + 600), built).is_ok());
    }

    #[test]
    fn the_slack_boundary_is_one_hour() {
        let built = 1_791_000_000;
        assert!(check(&stamped(built - SLACK_SECS), built).is_ok());
        assert!(check(&stamped(built - SLACK_SECS - 1), built).is_err());
        assert!(not_older(built - SLACK_SECS, built));
        assert!(!not_older(built - SLACK_SECS - 1, built));
    }

    #[test]
    fn a_local_build_has_no_floor_but_still_needs_a_timestamp() {
        assert!(check(&stamped(1), 0).is_ok());
        assert_eq!(check(&sig_with("file:x\tversion:1.0.0"), 0), Err(Refusal::NoTimestamp));
    }

    #[test]
    fn a_missing_or_malformed_comment_is_unverifiable() {
        let built = 1_791_000_000;
        for comment in [
            "",
            "file:Renviel.app.tar.gz\tversion:1.0.0",
            "timestamp:\tfile:x\tversion:1.0.0",
            "timestamp:abc\tfile:x\tversion:1.0.0",
            "timestamp:-5\tfile:x\tversion:1.0.0",
            "timestamp:+1791642635\tfile:x\tversion:1.0.0",
            "timestamp:0\tfile:x\tversion:1.0.0",
            "timestamp:99999999999999999999999\tfile:x\tversion:1.0.0",
            "xtimestamp:1791642635\tfile:x\tversion:1.0.0",
            // the first one decides: a later valid one is not a way around it
            "timestamp:oops\ttimestamp:1791642635\tversion:1.0.0",
        ] {
            assert_eq!(check(&sig_with(comment), built), Err(Refusal::NoTimestamp), "{comment:?}");
        }
        // no signed version: the plugin would skip its version check
        assert_eq!(check(&sig_with("timestamp:1791642635\tfile:x"), built), Err(Refusal::NoVersion));
        assert_eq!(check(&sig_with("timestamp:1791642635\tversion:"), built), Err(Refusal::NoVersion));
    }

    #[test]
    fn something_that_is_not_a_signature_is_unreadable() {
        let b64 = |s: &str| base64::engine::general_purpose::STANDARD.encode(s.as_bytes());
        for s in [
            "",
            "not base64 !!",
            "AAAA",
            &b64("just text"),
            &b64("untrusted comment: x\nAAAA\ntrusted comment: timestamp:1\nAAAA\n"),
        ] {
            assert_eq!(read(s), Err(Refusal::Unreadable), "{s:?}");
        }
        // a signature without the `trusted comment:` label
        let b = base64::engine::general_purpose::STANDARD;
        let mut head = vec![0x45u8, 0x64];
        head.extend_from_slice(&[7u8; 72]);
        let text = format!("untrusted comment: x\n{}\ntimestamp:1\n{}\n", b.encode(&head), b.encode([9u8; 64]));
        assert_eq!(read(&b.encode(text)), Err(Refusal::Unreadable));
    }

    #[test]
    fn the_messages_are_plain() {
        for r in [
            Refusal::Unreadable,
            Refusal::NoTimestamp,
            Refusal::NoVersion,
            Refusal::Older { signed: 1, built: 2 },
        ] {
            let s = r.to_string();
            assert!(s.ends_with("so it was not installed"), "{s}");
            assert!(!s.contains("minisign") && !s.contains("trusted comment"), "{s}");
        }
    }

    /// the install path must keep going through download -> check -> install:
    /// `download_and_install` would run the installer before any check
    #[test]
    fn install_checks_the_signed_time_between_download_and_install() {
        let main = include_str!("main.rs");
        let start = main.find("async fn update_install").expect("update_install");
        let body = &main[start..];
        let body = &body[..body.find("\n}\n").expect("end of update_install")];
        assert!(!body.contains("download_and_install"), "installs without the check");
        let (d, c, i) = (
            body.find(".download(").expect("download"),
            body.find("update_guard::check(").expect("check"),
            body.find(".install(").expect("install"),
        );
        assert!(d < c && c < i, "order must be download, check, install");
        // and the offer itself is checked in update_check
        let check_fn = &main[main.find("async fn update_check").unwrap()..start];
        assert!(check_fn.contains("update_guard::check("));
    }
}
