//! Images an agent produced or a tool gave back, copied where the chat can
//! show them: `~/.renviel/attachments/agent-images/<session>/<sha256>.<ext>`
//! (the asset protocol may read only `attachments/**`). Nothing is shown
//! from where the CLI keeps it: a base64 block is decoded, a reported file is
//! copied — only a regular file (no symlink), at most `MAX_BYTES`, whose first
//! bytes say PNG, JPEG, GIF or WebP (never SVG: it is a document that can
//! carry script). The copy is written 0600 (`store::write_private`).

use crate::model::ImageSource;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

/// The largest image kept (decoded size).
pub const MAX_BYTES: usize = 25 * 1024 * 1024;

/// Where a session's images go.
pub fn session_dir(root: &Path, session: &str) -> PathBuf {
    root.join("attachments").join("agent-images").join(session)
}

/// The image kind its first bytes name: (mime, extension).
pub fn sniff(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("image/png", "png"))
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image/jpeg", "jpg"))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(("image/gif", "gif"))
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else {
        None
    }
}

/// The bytes of `src`, checked (size, kind). Errors say why it was refused.
pub fn load(src: &ImageSource) -> Result<Vec<u8>, String> {
    let bytes = match src {
        ImageSource::Base64 { data } => {
            use base64::Engine;
            // a data URL's prefix, whitespace a CLI wrapped the text with
            let raw = data.split_once(";base64,").map(|(_, d)| d).unwrap_or(data);
            let clean: String = raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
            // base64 is 4/3 of the bytes: refuse before decoding a huge one
            if clean.len() / 4 * 3 > MAX_BYTES + 3 {
                return Err("image too large".into());
            }
            base64::engine::general_purpose::STANDARD
                .decode(clean.as_bytes())
                .map_err(|e| format!("bad base64: {e}"))?
        }
        ImageSource::File { path } => read_reported(Path::new(path))?,
    };
    if bytes.len() > MAX_BYTES {
        return Err("image too large".into());
    }
    if sniff(&bytes).is_none() {
        return Err("not a PNG, JPEG, GIF or WebP image".into());
    }
    Ok(bytes)
}

/// A file the CLI named: an absolute plain path (no `..`), a regular file
/// itself (a symlink is not followed), read up to the cap.
fn read_reported(path: &Path) -> Result<Vec<u8>, String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("not an absolute plain path".into());
    }
    let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file() {
        return Err("not a regular file".into());
    }
    if meta.len() > MAX_BYTES as u64 {
        return Err("image too large".into());
    }
    let mut buf = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Copy `src` into the session's folder under `root` (the app dir); returns
/// the copy's path and its mime type. The name is the content's hash, so the
/// same picture twice is one file.
pub fn save(root: &Path, session: &str, src: &ImageSource) -> Result<(PathBuf, &'static str), String> {
    if !crate::store::is_plain_id(session) {
        return Err("bad session id".into());
    }
    let bytes = load(src)?;
    let (mime, ext) = sniff(&bytes).ok_or("not an image")?;
    let hash = hex(&Sha256::digest(&bytes));
    let dir = session_dir(root, session);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{hash}.{ext}"));
    if !dest.is_file() {
        crate::store::write_private(&dest, &bytes).map_err(|e| e.to_string())?;
    }
    Ok((dest, mime))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The most pictures taken from one tool call's result.
const MAX_PER_CALL: usize = 8;

/// The pictures of a finished Codex MCP tool call (a browser server's
/// screenshot): `item.result.content[]` holds MCP content blocks
/// `{type:"image", data:<base64>, mimeType}` exactly as the server sent them.
/// One shape in both of Codex's streams, captured on codex-cli 0.155.1 with
/// `scripts/fake-mcp-image.py`: the app-server's `item/completed`
/// `{type:"mcpToolCall", id, server, tool, status, result:{content,
/// structuredContent, _meta}, error}` and `exec --json`'s `item.completed`
/// `{type:"mcp_tool_call", …, result:{content, structured_content}}`. The
/// block's `mimeType` is not trusted (the bytes are sniffed when copied);
/// blocks without base64 bytes (resources, links, audio) are skipped, and a
/// call that failed, or has no id to hang the picture on, gives none.
pub fn mcp_result_images(item: &serde_json::Value) -> Vec<crate::model::StreamEvent> {
    use crate::model::StreamEvent;
    let kind = item.get("type").and_then(|t| t.as_str());
    if !matches!(kind, Some("mcpToolCall" | "mcp_tool_call")) {
        return Vec::new();
    }
    let status = item.get("status").and_then(|s| s.as_str()).unwrap_or("");
    let failed = matches!(status, "failed" | "declined") || item.get("error").is_some_and(|e| !e.is_null());
    let Some(id) = item.get("id").and_then(|i| i.as_str()).filter(|i| !i.is_empty()) else {
        return Vec::new();
    };
    if failed {
        return Vec::new();
    }
    let alt = item.get("tool").and_then(|t| t.as_str()).unwrap_or("").chars().take(80).collect::<String>();
    item.pointer("/result/content")
        .and_then(|c| c.as_array())
        .into_iter()
        .flatten()
        .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("image"))
        .filter_map(|b| b.get("data").and_then(|d| d.as_str()).filter(|d| !d.trim().is_empty()))
        .take(MAX_PER_CALL)
        .map(|data| StreamEvent::RawImage {
            tool_id: Some(id.to_string()),
            source: ImageSource::Base64 { data: data.to_string() },
            alt: alt.clone(),
        })
        .collect()
}

/// A path is one of Renviel's agent-image copies (directly in a session's
/// folder under `root/attachments/agent-images`).
pub fn is_copy(root: &Path, p: &Path) -> bool {
    let base = root.join("attachments").join("agent-images");
    p.parent().and_then(|d| d.parent()) == Some(base.as_path()) && p.file_name().is_some()
}

/// The viewer's "Save": one of the copies written to the place the person
/// picked. The name keeps the picture's own ending: a JPEG called .png opens
/// in fewer programs.
fn save_as(root: &Path, from: &Path, to: &Path) -> Result<(), String> {
    if !is_copy(root, from) {
        return Err("not a picture of a chat".into());
    }
    let bytes = read_reported(from)?;
    let (_, ext) = sniff(&bytes).ok_or("not a PNG, JPEG, GIF or WebP image")?;
    let named = to.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    if named != ext && !(ext == "jpg" && named == "jpeg") {
        return Err(format!("This picture is saved as .{ext}. Keep that ending in its name."));
    }
    std::fs::write(to, bytes).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn agent_image_save(path: String, to: String) -> Result<(), String> {
    save_as(&crate::store::app_dir(), Path::new(&path), Path::new(&to))
}

/// The viewer's "Copy image": the picture as the window drew it into a PNG
/// (every kind the chat shows, with no decoder of ours).
#[tauri::command(async)]
pub fn agent_image_copy(webview: tauri::Webview, png_base64: String) -> Result<(), String> {
    use base64::Engine;
    let png = base64::engine::general_purpose::STANDARD.decode(png_base64.as_bytes()).map_err(|e| format!("bad base64: {e}"))?;
    if !matches!(sniff(&png), Some((_, "png"))) {
        return Err("not a PNG".into());
    }
    crate::visual_snapshot::copy_png(&webview, png)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    /// the 4×4 red PNG the claude 2.1.289 probe read (73 bytes)
    const PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==";

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("renviel-img-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn decodes_and_stores_a_png_once() {
        let root = tmp("save");
        let src = ImageSource::Base64 { data: PNG_B64.into() };
        let (p, mime) = save(&root, "s1", &src).unwrap();
        assert_eq!(mime, "image/png");
        assert!(p.starts_with(session_dir(&root, "s1")) && p.extension().unwrap() == "png");
        assert!(is_copy(&root, &p));
        #[cfg(not(target_os = "windows"))]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let (again, _) = save(&root, "s1", &ImageSource::Base64 { data: format!("data:image/png;base64,{PNG_B64}") }).unwrap();
        assert_eq!(p, again, "same content = same file");
        assert_eq!(std::fs::read_dir(session_dir(&root, "s1")).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn saves_a_copy_where_the_person_said() {
        let root = tmp("save-as");
        let (p, _) = save(&root, "s1", &ImageSource::Base64 { data: PNG_B64.into() }).unwrap();
        let to = root.join("Kite.PNG");
        save_as(&root, &p, &to).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), std::fs::read(&p).unwrap());
        assert!(save_as(&root, &p, &root.join("kite.jpg")).unwrap_err().contains(".png"), "a wrong ending");
        assert!(!root.join("kite.jpg").exists());
        // only Renviel's own copies, never another file of the computer
        assert!(save_as(&root, &to, &root.join("other.png")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_what_is_not_a_safe_image() {
        let root = tmp("refuse");
        let b64 = |b: &[u8]| ImageSource::Base64 { data: base64::engine::general_purpose::STANDARD.encode(b) };
        assert!(load(&ImageSource::Base64 { data: "%%% not base64".into() }).unwrap_err().contains("base64"));
        assert!(load(&b64(b"<svg xmlns='http://www.w3.org/2000/svg'><script>x</script></svg>")).is_err(), "SVG");
        assert!(load(&b64(b"GIF88a........")).is_err(), "wrong magic");
        let mut big = b"\x89PNG\r\n\x1a\n".to_vec();
        big.resize(MAX_BYTES + 1, 0);
        assert!(load(&b64(&big)).unwrap_err().contains("too large"));
        assert!(save(&root, "../x", &ImageSource::Base64 { data: PNG_B64.into() }).is_err(), "session id is one plain name");
        // a reported file
        let png = base64::engine::general_purpose::STANDARD.decode(PNG_B64).unwrap();
        let f = root.join("a.png");
        std::fs::write(&f, &png).unwrap();
        assert!(load(&ImageSource::File { path: f.to_string_lossy().into() }).is_ok());
        assert!(load(&ImageSource::File { path: "a.png".into() }).is_err(), "relative");
        let dotted = root.join("sub").join("..").join("a.png");
        assert!(load(&ImageSource::File { path: dotted.to_string_lossy().into() }).is_err(), "..");
        assert!(load(&ImageSource::File { path: root.to_string_lossy().into() }).is_err(), "a folder");
        assert!(load(&ImageSource::File { path: root.join("gone.png").to_string_lossy().into() }).is_err());
        #[cfg(not(target_os = "windows"))]
        {
            let link = root.join("link.png");
            std::os::unix::fs::symlink(&f, &link).unwrap();
            assert!(load(&ImageSource::File { path: link.to_string_lossy().into() }).unwrap_err().contains("regular"), "symlink");
        }
        let svg = root.join("x.png");
        std::fs::write(&svg, b"<svg/>").unwrap();
        assert!(load(&ImageSource::File { path: svg.to_string_lossy().into() }).is_err(), "named .png, isn't one");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// `item.completed` of `codex exec --json` 0.155.1 for the fixture's
    /// `take_screenshot` (fake-mcp-image.py), the 24×16 red PNG, and the shapes
    /// around it that must give nothing
    #[test]
    fn mcp_results_give_their_image_blocks_only() {
        use crate::model::StreamEvent;
        let img = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAGklEQVR4nGO4o6FBFcQwatCoQaMGjRpEGQIA3r3CEG0ftIUAAAAASUVORK5CYII=";
        let item = |s: &str| serde_json::from_str::<serde_json::Value>(s).unwrap();
        let exec = item(&format!(
            r#"{{"id":"item_1","type":"mcp_tool_call","server":"shots","tool":"take_screenshot","arguments":{{}},"result":{{"content":[{{"type":"text","text":"Took a screenshot of the viewport."}},{{"type":"image","data":"{img}","mimeType":"image/png"}}],"structured_content":null}},"error":null,"status":"completed"}}"#
        ));
        let got = mcp_result_images(&exec);
        assert_eq!(got.len(), 1, "{got:?}");
        let StreamEvent::RawImage { tool_id, source: ImageSource::Base64 { data }, alt } = &got[0] else { panic!("{got:?}") };
        assert_eq!((tool_id.as_deref(), alt.as_str()), (Some("item_1"), "take_screenshot"));
        assert_eq!(sniff(&load(&ImageSource::Base64 { data: data.clone() }).unwrap()).unwrap().0, "image/png");
        // not an MCP call, still running (result null), failed, errored, no id
        let mut cmd = exec.clone();
        cmd["type"] = "command_execution".into();
        assert!(mcp_result_images(&cmd).is_empty());
        let mut running = exec.clone();
        running["result"] = serde_json::Value::Null;
        assert!(mcp_result_images(&running).is_empty());
        let mut failed = exec.clone();
        failed["status"] = "failed".into();
        assert!(mcp_result_images(&failed).is_empty());
        let mut errored = exec.clone();
        errored["error"] = serde_json::json!({"message": "boom"});
        assert!(mcp_result_images(&errored).is_empty());
        let mut anon = exec.clone();
        anon["id"] = "".into();
        assert!(mcp_result_images(&anon).is_empty());
        // other block kinds and bytes-less images are skipped; a flood is capped
        let mixed = item(r#"{"id":"c","type":"mcpToolCall","tool":"t","status":"completed","result":{"content":[{"type":"resource_link","uri":"file:///x.png"},{"type":"image"},{"type":"image","data":"  "},{"type":"audio","data":"AAAA","mimeType":"audio/wav"}]}}"#);
        assert!(mcp_result_images(&mixed).is_empty());
        let many = serde_json::json!({"id": "c", "type": "mcpToolCall", "tool": "t", "status": "completed",
            "result": {"content": (0..20).map(|_| serde_json::json!({"type": "image", "data": img})).collect::<Vec<_>>()}});
        assert_eq!(mcp_result_images(&many).len(), MAX_PER_CALL);
        // the bytes are what decides: text posing as a picture is refused at copy time
        let fake = serde_json::json!({"id": "c", "type": "mcpToolCall", "tool": "t", "status": "completed",
            "result": {"content": [{"type": "image", "mimeType": "image/png", "data": base64::engine::general_purpose::STANDARD.encode(b"<svg/>")}]}});
        let StreamEvent::RawImage { source, .. } = &mcp_result_images(&fake)[0] else { panic!() };
        assert!(load(source).is_err());
    }

    #[test]
    fn sniffs_the_four_kinds() {
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0]).unwrap().0, "image/jpeg");
        assert_eq!(sniff(b"GIF89a").unwrap().0, "image/gif");
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 ").unwrap().0, "image/webp");
        assert!(sniff(b"BM").is_none());
    }
}
