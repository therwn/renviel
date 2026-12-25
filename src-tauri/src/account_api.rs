//! What the sign-in service's refusals mean to the app. The service answers
//! with a status and a short English `error`; the app shows its own words
//! (`src/lib/backend-codes.ts`), so a refusal travels as a code: `account:…`.

use serde_json::Value;

/// The sign-in on this computer is no longer valid on the server.
pub const ENDED: &str = "account:ended";
/// The account is shown, but its token could not be read from the keychain.
pub const KEYCHAIN: &str = "account:keychain";

/// The service couldn't be reached at all.
pub const OFFLINE: &str = "account:offline";
/// Something else went wrong there.
pub const FAILED: &str = "account:failed";
/// The browser's sign-in link is broken, used or too old.
pub const LINK: &str = "account:link";
/// A sign-in link arrived although this app isn't waiting for one.
pub const NOT_STARTED: &str = "account:start";

/// A refusal as a code. The status and the service's own words decide
/// together: a filter or a gateway in between answers 401, 403 and 502 too,
/// and its page must not end a sign-in or talk about a wrong code.
pub fn refusal(status: u16, error: &str) -> &'static str {
    let e = error.to_ascii_lowercase();
    // the consent refusal is a 400 when a code is asked for, a 403 at the end
    if matches!(status, 400 | 403) && (e.contains("accept the terms") || e.contains("update renviel")) {
        return "account:update";
    }
    match status {
        401 if e.contains("unauthorized") => ENDED,
        410 if e.contains("paused") => "account:closed",
        // no words of the service's: Cloudflare's own limit in front of it,
        // which ends after ten seconds
        429 if e.is_empty() || e.contains("wait a minute") => "account:wait",
        429 if e.contains("tomorrow") => "account:busy",
        429 if e.contains("today") => "account:day",
        429 => "account:hour",
        400 if e.contains("email") => "account:email",
        403 if e.contains("code") => "account:code",
        502 if e.contains("email send") => "account:mail",
        _ => FAILED,
    }
}

/// The JSON of an answer, or its refusal's code. The request must have been
/// made with `http_status_as_error(false)`: ureq otherwise turns a refusal
/// into an error of its own and its body is never read.
pub fn answer(res: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Value, String> {
    let res = res.map_err(|_| OFFLINE.to_string())?;
    let status = res.status().as_u16();
    let body = res.into_body().read_json::<Value>();
    if !(200..300).contains(&status) {
        let body = body.unwrap_or_default();
        return Err(refusal(status, body.get("error").and_then(Value::as_str).unwrap_or("")).to_string());
    }
    body.map_err(|_| FAILED.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn every_refusal_of_the_service_has_its_own_code() {
        for (status, error, code) in [
            (429, "code already sent — wait a minute", "account:wait"),
            (429, "too many requests", "account:hour"),
            (429, "too many attempts — try again later", "account:hour"),
            (429, "too many codes for this address today", "account:day"),
            (429, "too many codes from this network today", "account:day"),
            (429, "service busy — try again tomorrow", "account:busy"),
            (410, "sign-in is paused", "account:closed"),
            (400, "accept the terms to sign in — update Renviel if this keeps happening", "account:update"),
            (403, "accept the terms to sign in — update Renviel if this keeps happening", "account:update"),
            (400, "invalid email", "account:email"),
            (403, "wrong code", "account:code"),
            (403, "code expired or too many attempts — request a new one", "account:code"),
            (403, "code expired — request a new one", "account:code"),
            (502, "email send failed — try again", "account:mail"),
            (401, "unauthorized", "account:ended"),
            // nothing readable in the body, or a status nobody planned for
            (429, "", "account:wait"),
            (401, "", "account:failed"),
            (403, "", "account:failed"),
            (410, "", "account:failed"),
            (502, "", "account:failed"),
            (400, "invalid request", "account:failed"),
            (500, "internal error", "account:failed"),
        ] {
            assert_eq!(refusal(status, error), code, "{status} {error}");
        }
    }

    /// One answer from a local port of the system's choosing.
    fn asked(reply: &'static str) -> Result<Value, String> {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/me", l.local_addr().unwrap());
        let t = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let _ = s.read(&mut [0u8; 2048]);
            s.write_all(reply.as_bytes()).unwrap();
        });
        let out = answer(crate::engine::http().get(url).config().http_status_as_error(false).build().call());
        t.join().unwrap();
        out
    }

    #[test]
    fn the_body_of_a_refusal_is_read() {
        let day = "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 49\r\nConnection: close\r\n\r\n{\"error\":\"too many codes for this address today\"}";
        assert_eq!(asked(day), Err("account:day".into()));
        assert_eq!(
            asked("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>"),
            Err("account:failed".into()),
            "a gateway's own page is not the service's word"
        );
        assert_eq!(asked("HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}"), Ok(serde_json::json!({ "ok": true })));
    }
}
