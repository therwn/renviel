//! Streamed text / thinking deltas, and a running command's output pieces,
//! joined before they cross IPC.
//!
//! A long answer arrives as thousands of tiny deltas; each one used to be its
//! own `agent-event` (an IPC message plus a `mergeLive` copy in the webview),
//! while the chat only redraws every 70 ms anyway. The runner now holds
//! consecutive deltas of ONE kind and emits them as one delta when the oldest
//! piece is `MAX_AGE` old, the buffer passes `MAX_BYTES`, the other kind
//! arrives, any other event is about to go out, or the stream ends. Only the
//! emission is deferred: the runner's own bookkeeping (`agent_text`, the
//! repeat check, the token estimate) still sees every delta as it comes.
//!
//! The FIRST piece of a text or thinking block is never held: the first word
//! of an answer (and of each later message of the turn, after a tool, after
//! the thinking) goes out the moment it is read, and only what follows it
//! joins. Where a block starts is the runner's word (`new_block`: its own
//! `delta_run` / `reasoning_run`, which any other event ends), however soon
//! after the last piece it comes. An empty piece shows nothing, so it never
//! takes that place: the block's first real word does. A piece read
//! `MAX_AGE` or more after the last one of its kind goes out at once too: a
//! stream that slows down to that sends each piece at once, which costs no
//! more events than holding them did.

use crate::model::StreamEvent;
use std::time::{Duration, Instant};

pub const MAX_AGE: Duration = Duration::from_millis(50);
pub const MAX_BYTES: usize = 4096;

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Kind {
    Text,
    Reasoning,
    /// the output of the tool call with this id
    Output(String),
}

#[derive(Default)]
pub struct DeltaCoalescer {
    /// kind, joined text, when its first piece arrived
    pending: Option<(Kind, String, Instant)>,
    /// the kind of the last piece pushed, and when (a slow stream's pieces lead)
    last: Option<(Kind, Instant)>,
    /// a block of this kind started with nothing in it yet: its first real piece leads
    fresh: Option<Kind>,
}

impl DeltaCoalescer {
    /// Adds a delta; returns what must be emitted NOW, in order: what is held
    /// when the kind changes or this piece leads, this piece when it starts a
    /// text or thinking block (`new_block`, or after a pause), and this
    /// buffer once it is big.
    pub fn push(&mut self, kind: Kind, text: &str, new_block: bool, now: Instant) -> Vec<StreamEvent> {
        let streamed = matches!(kind, Kind::Text | Kind::Reasoning);
        if new_block && streamed {
            self.fresh = Some(kind.clone());
        }
        if text.is_empty() {
            return Vec::new();
        }
        let fresh = self.fresh.take().is_some_and(|k| k == kind);
        let paused = !self.last.as_ref().is_some_and(|(k, at)| *k == kind && now.saturating_duration_since(*at) < MAX_AGE);
        let leads = streamed && (fresh || paused);
        self.last = Some((kind.clone(), now));
        let mut out = Vec::new();
        if leads || self.pending.as_ref().is_some_and(|(k, _, _)| *k != kind) {
            out.extend(self.flush());
        }
        if leads {
            out.push(event(kind, text.to_string()));
            return out;
        }
        match self.pending.as_mut() {
            Some((_, buf, _)) => buf.push_str(text),
            None => self.pending = Some((kind, text.to_string(), now)),
        }
        if self.pending.as_ref().is_some_and(|(_, buf, _)| buf.len() >= MAX_BYTES) {
            out.extend(self.flush());
        }
        out
    }

    /// The buffered delta as one event (None when nothing is held).
    pub fn flush(&mut self) -> Option<StreamEvent> {
        let (kind, text, _) = self.pending.take()?;
        Some(event(kind, text))
    }

    /// When the held buffer must go out at the latest.
    pub fn deadline(&self) -> Option<Instant> {
        self.pending.as_ref().map(|(_, _, at)| *at + MAX_AGE)
    }

    /// The buffer when it is due at `now`.
    pub fn flush_due(&mut self, now: Instant) -> Option<StreamEvent> {
        if self.deadline().is_some_and(|d| d <= now) {
            self.flush()
        } else {
            None
        }
    }
}

fn event(kind: Kind, text: String) -> StreamEvent {
    match kind {
        Kind::Text => StreamEvent::TextDelta { text },
        Kind::Reasoning => StreamEvent::ReasoningDelta { text },
        Kind::Output(id) => StreamEvent::ToolOutput { id, delta: text },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(ev: &StreamEvent) -> (&'static str, &str) {
        match ev {
            StreamEvent::TextDelta { text } => ("text", text),
            StreamEvent::ReasoningDelta { text } => ("reasoning", text),
            _ => ("other", ""),
        }
    }

    fn ms(t0: Instant, n: u64) -> Instant {
        t0 + Duration::from_millis(n)
    }

    /// A command's output pieces join too, per call, in order with the rest
    #[test]
    fn tool_output_joins_per_call() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        // (output never goes out on its own: only text and thinking lead)
        for p in ["a\n", "b\n", "c\n"] {
            assert!(c.push(Kind::Output("t1".into()), p, false, t0).is_empty());
        }
        // (a block flag means nothing for output)
        let out = c.push(Kind::Output("t2".into()), "x", true, t0);
        assert!(matches!(&out[..], [StreamEvent::ToolOutput { id, delta }] if id == "t1" && delta == "a\nb\nc\n"));
        // the answer after it: the held output first, then its first word at once
        let out = c.push(Kind::Text, "done", true, t0);
        assert!(matches!(&out[..], [StreamEvent::ToolOutput { id, delta }, StreamEvent::TextDelta { text }] if id == "t2" && delta == "x" && text == "done"));
        assert!(c.flush().is_none());
    }

    #[test]
    fn the_first_piece_goes_out_at_once_and_the_rest_join() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        let out = c.push(Kind::Text, "Hel", true, t0);
        assert_eq!(out.len(), 1);
        assert_eq!(text(&out[0]), ("text", "Hel"), "the first word is not held");
        assert!(c.deadline().is_none());
        assert!(c.push(Kind::Text, "lo ", false, ms(t0, 5)).is_empty());
        assert!(c.push(Kind::Text, "world", false, ms(t0, 9)).is_empty());
        assert_eq!(text(&c.flush().unwrap()), ("text", "lo world"));
        assert!(c.flush().is_none());
    }

    /// Each block leads where the runner says it starts, however soon after
    /// the last piece: the thinking's first piece, the answer's first word
    /// after it, a new message's first word right after a tool's events
    #[test]
    fn every_block_starts_at_once() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        assert_eq!(text(&c.push(Kind::Reasoning, "think ", true, t0)[0]), ("reasoning", "think "));
        assert!(c.push(Kind::Reasoning, "more", false, ms(t0, 10)).is_empty());
        // the kind changes: the held thinking, then the answer's first word, both now
        let out = c.push(Kind::Text, "Answer", true, ms(t0, 20));
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("reasoning", "more"), ("text", "Answer")]);
        assert!(c.push(Kind::Text, " goes on", false, ms(t0, 30)).is_empty());
        // (a tool's event flushed it: the runner's emit_live)
        assert_eq!(text(&c.flush().unwrap()), ("text", " goes on"));
        // the next message's first word, 5ms after the last piece: still at once
        let out = c.push(Kind::Text, "Next", true, ms(t0, 35));
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("text", "Next")]);
        assert!(c.push(Kind::Text, " part", false, ms(t0, 40)).is_empty());
        // a new block while the last one's tail is still held: the tail first
        let out = c.push(Kind::Text, "Third", true, ms(t0, 45));
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("text", " part"), ("text", "Third")]);
        assert!(c.flush().is_none());
    }

    /// An empty piece (an app-server's empty delta) shows nothing and keeps
    /// the block's lead for its first real word
    #[test]
    fn an_empty_piece_never_takes_the_lead() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        assert!(c.push(Kind::Text, "", true, t0).is_empty());
        assert!(c.push(Kind::Text, "", false, ms(t0, 1)).is_empty());
        assert!(c.flush().is_none(), "nothing held for an empty piece");
        let out = c.push(Kind::Text, "Hi", false, ms(t0, 2));
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("text", "Hi")]);
        assert!(c.push(Kind::Text, " there", false, ms(t0, 3)).is_empty());
        // ... and the lead is used once
        assert!(c.push(Kind::Text, "", false, ms(t0, 4)).is_empty());
        assert!(c.push(Kind::Text, "!", false, ms(t0, 5)).is_empty());
        assert_eq!(text(&c.flush().unwrap()), ("text", " there!"));
        // a block flagged on the other kind is no text block's lead
        assert!(c.push(Kind::Reasoning, "", true, ms(t0, 6)).is_empty());
        assert!(c.push(Kind::Text, ".", false, ms(t0, 7)).is_empty());
        assert_eq!(text(&c.flush().unwrap()), ("text", "."));
    }

    /// A stream that slows to one piece every MAX_AGE sends each at once
    /// (holding them would cost the same events); a fast one is held
    #[test]
    fn a_slow_stream_is_not_held() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        assert_eq!(c.push(Kind::Text, "a", true, t0).len(), 1);
        assert!(c.push(Kind::Text, "b", false, ms(t0, 49)).is_empty());
        let out = c.push(Kind::Text, "c", false, ms(t0, 49) + MAX_AGE);
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("text", "b"), ("text", "c")]);
        assert!(c.flush().is_none());
    }

    #[test]
    fn text_and_reasoning_stay_apart_in_order() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        assert_eq!(c.push(Kind::Reasoning, "think ", true, t0).len(), 1);
        assert!(c.push(Kind::Reasoning, "more", false, t0).is_empty());
        assert!(c.push(Kind::Reasoning, " still", false, t0).is_empty());
        // (the kind changing leads even without the runner's flag: no piece of it was recent)
        let out = c.push(Kind::Text, "Answer", false, t0);
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("reasoning", "more still"), ("text", "Answer")]);
        assert!(c.push(Kind::Text, " two", false, t0).is_empty());
        let out = c.push(Kind::Reasoning, "\n\n", true, t0);
        assert_eq!(out.iter().map(text).collect::<Vec<_>>(), [("text", " two"), ("reasoning", "\n\n")]);
        assert!(c.flush().is_none());
    }

    #[test]
    fn other_events_never_overtake_buffered_text() {
        // what the runner does: flush before every non-delta event, and a
        // delta after any other event starts a block
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        let mut emitted: Vec<StreamEvent> = Vec::new();
        let input = vec![
            StreamEvent::TextDelta { text: "a".into() },
            StreamEvent::TextDelta { text: "b".into() },
            StreamEvent::TextDelta { text: "c".into() },
            StreamEvent::Tool { name: "command".into(), detail: "ls".into(), body: None },
            StreamEvent::TextDelta { text: "d".into() },
            StreamEvent::TextDelta { text: "e".into() },
            StreamEvent::Steered { text: "shorter".into() },
            StreamEvent::ReasoningDelta { text: "r".into() },
            StreamEvent::Done { ok: true },
        ];
        let (mut delta_run, mut reasoning_run) = (false, false);
        for ev in input {
            match ev {
                StreamEvent::TextDelta { text } => {
                    emitted.extend(c.push(Kind::Text, &text, !delta_run, t0));
                    (delta_run, reasoning_run) = (true, false);
                }
                StreamEvent::ReasoningDelta { text } => {
                    emitted.extend(c.push(Kind::Reasoning, &text, !reasoning_run, t0));
                    (delta_run, reasoning_run) = (false, true);
                }
                other => {
                    emitted.extend(c.flush());
                    emitted.push(other);
                    (delta_run, reasoning_run) = (false, false);
                }
            }
        }
        emitted.extend(c.flush());
        let shape: Vec<String> = emitted
            .iter()
            .map(|e| match e {
                StreamEvent::TextDelta { text } => format!("T:{text}"),
                StreamEvent::ReasoningDelta { text } => format!("R:{text}"),
                StreamEvent::Tool { .. } => "tool".into(),
                StreamEvent::Steered { .. } => "steered".into(),
                StreamEvent::Done { .. } => "done".into(),
                _ => "?".into(),
            })
            .collect();
        // (all at one instant: "d" starts the message after the tool, so it leads)
        assert_eq!(shape, ["T:a", "T:bc", "tool", "T:d", "T:e", "steered", "R:r", "done"]);
    }

    #[test]
    fn a_big_buffer_goes_out_at_once() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        assert_eq!(c.push(Kind::Text, "first", true, t0).len(), 1);
        let piece = "x".repeat(1000);
        for _ in 0..4 {
            assert!(c.push(Kind::Text, &piece, false, t0).is_empty());
        }
        let out = c.push(Kind::Text, &piece, false, t0);
        assert_eq!(out.len(), 1);
        assert_eq!(text(&out[0]).1.len(), 5000);
        assert!(c.flush().is_none());
    }

    #[test]
    fn the_buffer_is_due_after_max_age_of_its_first_piece() {
        let t0 = Instant::now();
        let mut c = DeltaCoalescer::default();
        assert!(c.deadline().is_none());
        // the block's first piece went out: nothing is held, nothing is due
        assert_eq!(c.push(Kind::Text, "a", true, t0).len(), 1);
        assert!(c.deadline().is_none());
        c.push(Kind::Text, "b", false, ms(t0, 10));
        c.push(Kind::Text, "c", false, ms(t0, 40));
        assert_eq!(c.deadline(), Some(ms(t0, 10) + MAX_AGE));
        assert!(c.flush_due(ms(t0, 59)).is_none());
        assert_eq!(text(&c.flush_due(ms(t0, 10) + MAX_AGE).unwrap()), ("text", "bc"));
        // a new piece within MAX_AGE of the last one starts a new clock
        c.push(Kind::Text, "d", false, ms(t0, 70));
        assert!(c.flush_due(ms(t0, 110)).is_none());
        assert_eq!(text(&c.flush_due(ms(t0, 120)).unwrap()), ("text", "d"));
    }

    /// The runner gives the block flag from its own `delta_run` /
    /// `reasoning_run`, read before it sets them
    #[test]
    fn the_runner_says_where_a_block_starts() {
        let src = include_str!("main.rs");
        let text = &src[src.find("StreamEvent::TextDelta { text } => {\n                        produced_output = true;").unwrap()..];
        let text = &text[..text.find("StreamEvent::ReasoningDelta").unwrap()];
        assert!(text.find("let new_block = !delta_run;").unwrap() < text.find("delta_run = true;").unwrap());
        assert!(text.contains("live.push(delta_coalesce::Kind::Text, &text, new_block,"));
        let thinking = &src[src.find("StreamEvent::ReasoningDelta { text } => {\n                        produced_output = true;").unwrap()..];
        let thinking = &thinking[..thinking.find("continue;").unwrap()];
        assert!(thinking.find("let new_block = !reasoning_run;").unwrap() < thinking.find("reasoning_run = true;").unwrap());
        assert!(thinking.contains("live.push(delta_coalesce::Kind::Reasoning, &text, new_block,"));
    }
}
