//! "What's new" in the app (the profile menu's item, owner 2026-10-27: it
//! opened the releases page in the browser). The notes are the release
//! bodies of the PUBLIC releases repo — the same text the update dialog shows
//! — read through GitHub's API from Rust (the webview's CSP stays as it is),
//! newest first, only the current 0.x line, without the download and
//! first-launch sections release.sh appends to every body.

use serde::Serialize;
use serde_json::Value;

const API: &str = "https://api.github.com/repos/therwn/renviel-releases/releases?per_page=20";
/// The update feed: the newest release's notes in a plain download, without
/// the API's 60 requests an hour per address (an office, a VPN or a mobile
/// network shares one address, and What's new opened empty there).
const FEED: &str = "https://github.com/therwn/renviel-releases/releases/latest/download/latest.json";
/// how many releases the dialog lists
const SHOWN: usize = 8;
/// a body's notes, at most (they are a few hundred characters in practice)
const MAX_NOTES: usize = 6000;

#[derive(Serialize, Debug, PartialEq)]
pub struct Release {
    pub version: String,
    /// RFC 3339, as GitHub gives it
    pub date: String,
    /// Markdown; the webview sanitizes it like any third-party text
    pub notes: String,
}

/// the notes of one release body: release.sh's own heading and its download
/// / first-launch sections taken off
pub fn notes_of(body: &str) -> String {
    let body = body.replace("\r\n", "\n");
    let mut out: Vec<&str> = Vec::new();
    for line in body.lines() {
        let t = line.trim();
        if t == "### Download" || t == "### First launch" {
            break;
        }
        // "What's new" headings repeat the dialog's own title
        if t.starts_with('#') && t.trim_start_matches('#').trim_start().starts_with("What's new") {
            continue;
        }
        out.push(line);
    }
    let text = out.join("\n").trim().to_string();
    if text.chars().count() > MAX_NOTES {
        text.chars().take(MAX_NOTES).collect::<String>() + "…"
    } else {
        text
    }
}

/// The notes in one language. A release's notes are English, and may carry
/// other languages after it, each opened by a line `<!-- lang: xx -->` (an
/// HTML comment, so GitHub's release page shows no marker): the block for
/// `lang` if there is one, else the English part. A language added to the app
/// later only needs its block in the notes (owner, 2026-12-01).
pub fn in_lang(notes: &str, lang: &str) -> String {
    let mut current: Option<String> = None;
    let mut english: Vec<&str> = Vec::new();
    let mut wanted: Vec<&str> = Vec::new();
    let mut found = false;
    for line in notes.lines() {
        if let Some(code) = lang_marker(line) {
            current = Some(code);
            found |= current.as_deref() == Some(lang);
            continue;
        }
        match current.as_deref() {
            None => english.push(line),
            Some(c) if c == lang => wanted.push(line),
            Some(_) => {}
        }
    }
    let chosen = if found && lang != "en" { wanted } else { english };
    chosen.join("\n").trim().to_string()
}

/// `<!-- lang: tr -->` → "tr" (lower case; `en` names the English part too)
fn lang_marker(line: &str) -> Option<String> {
    let t = line.trim();
    let inner = t.strip_prefix("<!--")?.strip_suffix("-->")?.trim().to_ascii_lowercase();
    let code = inner.strip_prefix("lang:")?.trim().to_string();
    (!code.is_empty() && code.len() <= 8 && code.chars().all(|c| c.is_ascii_alphabetic() || c == '-')).then_some(code)
}

/// `<!-- published: 2026-12-22T20:27:44Z -->` in a body: the day a release
/// carried over from an earlier releases repo really came out (GitHub dates it
/// anew). It sits under the download section, which nobody is shown.
fn carried_date(body: &str) -> Option<&str> {
    body.lines().find_map(|l| {
        let d = l.trim().strip_prefix("<!--")?.strip_suffix("-->")?.trim().strip_prefix("published:")?.trim();
        (d.len() == 20 && d.ends_with('Z') && d.bytes().all(|b| b.is_ascii_digit() || b"-:TZ".contains(&b))).then_some(d)
    })
}

/// the releases worth showing, from GitHub's list
pub fn pick(list: &Value) -> Vec<Release> {
    let mut out = Vec::new();
    for r in list.as_array().into_iter().flatten() {
        if r.get("draft").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let tag = r.get("tag_name").and_then(Value::as_str).unwrap_or("");
        // the 0.x line only: the rolling `beta` tag and the old 1.0.0 builds are not it
        let Some(version) = tag.strip_prefix("v0.").map(|v| format!("0.{v}")) else { continue };
        let body = r.get("body").and_then(Value::as_str).unwrap_or("");
        let notes = notes_of(body);
        let date = carried_date(body)
            .or_else(|| r.get("published_at").and_then(Value::as_str))
            .unwrap_or("")
            .to_string();
        out.push(Release { version, date, notes });
    }
    // newest first by date (GitHub's order is by creation)
    out.sort_by(|a, b| b.date.cmp(&a.date));
    out.truncate(SHOWN);
    out
}

/// The releases' notes in `lang` (the app's language: "en", "tr", …; English
/// when a release has no block for it).
#[tauri::command(async)]
pub fn whats_new(lang: Option<String>) -> Result<Vec<Release>, String> {
    let lang = lang.unwrap_or_else(|| "en".into());
    let mut list = fetch()?;
    for r in &mut list {
        r.notes = in_lang(&r.notes, &lang);
    }
    Ok(list)
}

/// the update feed as a list of one: the newest release only
pub fn from_feed(feed: &Value) -> Vec<Release> {
    let text = |k: &str| feed.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let version = text("version").trim_start_matches('v').to_string();
    let notes = notes_of(&text("notes"));
    if version.is_empty() || notes.is_empty() {
        return Vec::new();
    }
    vec![Release { version, date: text("pub_date"), notes }]
}

/// Every recent release from GitHub's API; when it refuses or can't be
/// reached, the newest one from the update feed.
fn fetch() -> Result<Vec<Release>, String> {
    get_json(API).map(|list| pick(&list)).or_else(|e| {
        let one = get_json(FEED).map(|feed| from_feed(&feed)).unwrap_or_default();
        if one.is_empty() {
            Err(e)
        } else {
            Ok(one)
        }
    })
}

fn get_json(url: &str) -> Result<Value, String> {
    let mut res = crate::engine::http()
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "Renviel")
        .call()
        .map_err(|e| format!("whats-new:unreachable:{e}"))?;
    let text = res
        .body_mut()
        .with_config()
        .limit(4 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| format!("whats-new:unreachable:{e}"))?;
    serde_json::from_str(&text).map_err(|_| "whats-new:bad-answer".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn notes_lose_the_sections_release_sh_adds() {
        let body = "### What's new\n\n## What's new\n\n- **Visuals.** Charts in the chat.\n\n### Download\n- **macOS**: `x.dmg`\n\n### First launch\n- open it";
        assert_eq!(notes_of(body), "- **Visuals.** Charts in the chat.");
        assert_eq!(notes_of("### What's new\n\n## What's new in 0.0.6\n\n**Visuals**\n- a"), "**Visuals**\n- a");
    }

    #[test]
    fn only_the_current_line_newest_first() {
        let list = json!([
            {"tag_name": "v1.0.0", "draft": false, "published_at": "2026-10-10T00:00:00Z", "body": "old"},
            {"tag_name": "v0.0.6", "draft": false, "published_at": "2026-10-27T00:31:38Z", "body": "six"},
            {"tag_name": "beta", "draft": false, "published_at": "2026-10-27T02:00:00Z", "body": "feed"},
            {"tag_name": "v0.0.8", "draft": true, "published_at": "", "body": "draft"},
            {"tag_name": "v0.0.7", "draft": false, "published_at": "2026-10-27T01:28:40Z", "body": "seven"}
        ]);
        let got = pick(&list);
        assert_eq!(got.iter().map(|r| r.version.as_str()).collect::<Vec<_>>(), ["0.0.7", "0.0.6"]);
        assert_eq!(got[0].notes, "seven");
    }

    #[test]
    fn a_carried_release_keeps_its_own_day() {
        let body = "- **Box.** Smaller.\n\n### Download\n[Get it](https://renviel.com)\n\n<!-- published: 2026-12-09T20:53:41Z -->\n";
        let list = json!([
            {"tag_name": "v0.0.57", "draft": false, "published_at": "2026-12-23T18:00:00Z", "body": body},
            {"tag_name": "v0.0.60", "draft": false, "published_at": "2026-12-22T11:36:42Z", "body": "<!-- published: soon -->"}
        ]);
        let got = pick(&list);
        assert_eq!(got.iter().map(|r| (r.version.as_str(), r.date.as_str())).collect::<Vec<_>>(),
            [("0.0.60", "2026-12-22T11:36:42Z"), ("0.0.57", "2026-12-09T20:53:41Z")]);
        assert_eq!(got[1].notes, "- **Box.** Smaller.");
    }

    #[test]
    fn notes_in_the_persons_language_else_english() {
        let notes = "- **Cards.** One card.\n\n<!-- lang: tr -->\n- **Kartlar.** Tek kart.\n<!-- lang: de -->\n- **Karten.**";
        assert_eq!(in_lang(notes, "en"), "- **Cards.** One card.");
        assert_eq!(in_lang(notes, "tr"), "- **Kartlar.** Tek kart.");
        assert_eq!(in_lang(notes, "de"), "- **Karten.**");
        // no block for the language: the English part
        assert_eq!(in_lang(notes, "fr"), "- **Cards.** One card.");
        // notes without blocks are the same in every language
        assert_eq!(in_lang("- a", "tr"), "- a");
        // a marker is a whole line, not text that mentions one
        assert_eq!(in_lang("- use `<!-- lang: tr -->` lines", "tr"), "- use `<!-- lang: tr -->` lines");
        assert_eq!(in_lang("<!-- LANG: TR -->\n- b", "tr"), "- b");
    }

    #[test]
    fn the_folded_languages_of_a_release_page_show_no_fold() {
        // what release.sh writes (release-feed.mjs `pageNotes`)
        let body = "### What's new\n\n- **Cards.** One card.\n\n<!-- lang: x-fold -->\n<details>\n<summary>Türkçe</summary>\n\n<!-- lang: tr -->\n- **Kartlar.** Tek kart.\n\n<!-- lang: x-fold -->\n</details>\n\n### Download\n\n- [Windows](https://renviel.com)";
        let notes = notes_of(body);
        assert_eq!(in_lang(&notes, "en"), "- **Cards.** One card.");
        assert_eq!(in_lang(&notes, "tr"), "- **Kartlar.** Tek kart.");
        assert_eq!(in_lang(&notes, "de"), "- **Cards.** One card.");
    }

    #[test]
    fn the_feed_answers_with_the_newest_release_alone() {
        let feed = json!({"version": "0.0.63", "pub_date": "2026-12-22T20:05:01.000Z",
            "notes": "- **Box.** Smaller.\n\n<!-- lang: tr -->\n- **Kutu.** Daha küçük.", "platforms": {}});
        let got = from_feed(&feed);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].version.as_str(), got[0].date.as_str()), ("0.0.63", "2026-12-22T20:05:01.000Z"));
        assert_eq!(in_lang(&got[0].notes, "tr"), "- **Kutu.** Daha küçük.");
        // nothing to show is no answer, so the API's own error is kept
        assert!(from_feed(&json!({"version": "0.0.63", "notes": " "})).is_empty());
        assert!(from_feed(&json!([])).is_empty());
    }

    /// The feed as it is today (network). `cargo test real_feed -- --ignored`
    #[test]
    #[ignore]
    fn real_feed() {
        let got = from_feed(&get_json(FEED).expect("feed"));
        println!("{got:?}");
        assert_eq!(got.len(), 1);
    }

    /// The real list from GitHub (network). `cargo test real_whats_new -- --ignored`
    #[test]
    #[ignore]
    fn real_whats_new() {
        let got = whats_new(None).expect("answer");
        assert!(!got.is_empty());
        assert!(got.iter().all(|r| r.version.starts_with("0.") && !r.notes.contains("### Download")), "{got:?}");
    }
}
