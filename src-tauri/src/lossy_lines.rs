//! A child's output read line by line BY BYTES. `lines()` (std's and tokio's)
//! fails on a line that isn't UTF-8 — a Windows tool printing in its ANSI or
//! OEM code page, an MCP server logging a non-ASCII path, a binary blob — and
//! every reader here stopped at that error: the rest of a turn's stream was
//! lost, and a CLI writing into the pipe nobody read any more blocked (the turn
//! "ran" until Stop) or died on a broken pipe. Such a line now comes through
//! lossily (U+FFFD for what isn't UTF-8); only a real read error, or the end,
//! stops the reading.

use tokio::io::{AsyncBufRead, AsyncBufReadExt};

/// One line's text: without its `\n` (or `\r\n`, like `lines()`), decoded lossily.
fn text(mut bytes: Vec<u8>) -> String {
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
        if bytes.last() == Some(&b'\r') {
            bytes.pop();
        }
    }
    match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
    }
}

/// `BufRead::lines().map_while(Result::ok)` that doesn't stop at a line that
/// isn't UTF-8.
pub fn lines<R: std::io::Read>(r: R) -> impl Iterator<Item = String> {
    let mut reader = std::io::BufReader::new(r);
    std::iter::from_fn(move || {
        let mut buf = Vec::new();
        match std::io::BufRead::read_until(&mut reader, b'\n', &mut buf) {
            Ok(0) | Err(_) => None,
            Ok(_) => Some(text(buf)),
        }
    })
}

/// tokio's `Lines` that doesn't fail on a line that isn't UTF-8. Cancel safe
/// like `Lines::next_line` (the runner reads under a timeout): a read cut
/// short keeps the bytes it got for the next call.
pub struct AsyncLines<R> {
    reader: R,
    buf: Vec<u8>,
}

impl<R: AsyncBufRead + Unpin> AsyncLines<R> {
    pub fn new(reader: R) -> Self {
        AsyncLines { reader, buf: Vec::new() }
    }

    /// The next line, `Ok(None)` at the end; an error only when reading itself failed.
    pub async fn next_line(&mut self) -> std::io::Result<Option<String>> {
        let n = self.reader.read_until(b'\n', &mut self.buf).await?;
        // the end: nothing left, not even part of a line an earlier, cut-short read began
        if n == 0 && self.buf.is_empty() {
            return Ok(None);
        }
        Ok(Some(text(std::mem::take(&mut self.buf))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Bytes that aren't UTF-8 (Windows-1254 "ş", a lone 0xFF) end neither
    /// reader: the line comes through with U+FFFD and the next ones follow.
    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_reading() {
        let raw: &[u8] = b"first\n\xFE\xFFbad \xfe line\r\nlast \xc5\x9f\nno newline";
        let got: Vec<String> = lines(raw).collect();
        assert_eq!(got, vec!["first", "\u{FFFD}\u{FFFD}bad \u{FFFD} line", "last ş", "no newline"]);
        // what std's own reader did: stop at the bad line
        let std_got: Vec<String> = std::io::BufRead::lines(std::io::BufReader::new(raw)).map_while(Result::ok).collect();
        assert_eq!(std_got, vec!["first"]);

        tauri::async_runtime::block_on(async {
            let mut l = AsyncLines::new(tokio::io::BufReader::new(raw));
            let mut got = Vec::new();
            while let Some(line) = l.next_line().await.unwrap() {
                got.push(line);
            }
            assert_eq!(got, vec!["first", "\u{FFFD}\u{FFFD}bad \u{FFFD} line", "last ş", "no newline"]);
        });
    }

    /// The runner reads under a timeout: a read cut short mid-line loses
    /// nothing, the line is whole on the next call.
    #[test]
    fn a_read_cut_short_keeps_its_bytes() {
        tauri::async_runtime::block_on(async {
            let (mut tx, rx) = tokio::io::duplex(64);
            let mut l = AsyncLines::new(tokio::io::BufReader::new(rx));
            use tokio::io::AsyncWriteExt;
            tx.write_all(b"half of ").await.unwrap();
            let cut = tokio::time::timeout(std::time::Duration::from_millis(30), l.next_line()).await;
            assert!(cut.is_err(), "no newline yet: the read waits");
            tx.write_all(b"a line\nnext").await.unwrap();
            drop(tx);
            assert_eq!(l.next_line().await.unwrap().as_deref(), Some("half of a line"));
            assert_eq!(l.next_line().await.unwrap().as_deref(), Some("next"));
            assert_eq!(l.next_line().await.unwrap(), None);
        });
    }
}
