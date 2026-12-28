//! Copilot's and Grok Build's answers as they are written.
//!
//! Both print an answer twice: in pieces (`assistant.message_delta` /
//! `assistant.reasoning_delta`; Grok's `--include-partial-messages`, Claude's
//! `stream_event`s), then whole. The runner drops a whole text that repeats the
//! pieces right before it, which is not enough here: Copilot prints the whole
//! thinking AFTER the answer it came before, and Grok prints a message's
//! thinking, texts and calls in one line at its end. So what came in pieces is
//! remembered per block here, and its whole copy is left out.

use crate::model::StreamEvent;

#[derive(Default)]
pub struct LiveText {
    /// blocks that came in pieces and whose whole copy hasn't come yet
    texts: Vec<String>,
    thoughts: Vec<String>,
    /// the next piece opens a block of its own
    new_block: bool,
    /// the last thing shown was a piece of an answer
    in_text: bool,
}

/// The line that opens a block. The quotes keep an answer that talks about
/// these events out: inside a JSON string they are escaped. A subagent's
/// (Copilot's `agentId`, Grok's `parent_tool_use_id`) opens none of ours: its
/// pieces aren't shown, and the answer it came in the middle of goes on.
fn opens_block(line: &str) -> bool {
    if !["\"content_block_start\"", "\"assistant.message_start\"", "\"assistant.turn_start\""].iter().any(|t| line.contains(t)) {
        return false;
    }
    let v: serde_json::Value = serde_json::from_str(line).unwrap_or_default();
    ["agentId", "parent_tool_use_id"].iter().all(|k| v.get(k).is_none_or(|a| a.is_null()))
}

/// Whether `whole` is one of the blocks shown in pieces; that one is forgotten.
fn shown(blocks: &mut Vec<String>, whole: &str) -> bool {
    match blocks.iter().position(|b| b.trim() == whole.trim()) {
        Some(i) => {
            blocks.remove(i);
            true
        }
        None => false,
    }
}

fn add(blocks: &mut Vec<String>, piece: &str, new_block: bool) {
    match blocks.last_mut() {
        Some(b) if !new_block => b.push_str(piece),
        _ => blocks.push(piece.to_string()),
    }
}

impl LiveText {
    /// `evs` = what `engine::parse_event` made of `line`
    pub fn on_line(&mut self, line: &str, evs: Vec<StreamEvent>) -> Vec<StreamEvent> {
        if opens_block(line) {
            self.new_block = true;
        }
        let mut out = Vec::with_capacity(evs.len());
        for ev in evs {
            match ev {
                StreamEvent::TextDelta { text } => {
                    let new = std::mem::take(&mut self.new_block);
                    add(&mut self.texts, &text, new);
                    // two answers with nothing between them stay two paragraphs
                    let text = if new && self.in_text { format!("\n\n{text}") } else { text };
                    self.in_text = true;
                    out.push(StreamEvent::TextDelta { text });
                }
                StreamEvent::ReasoningDelta { text } => {
                    let new = std::mem::take(&mut self.new_block);
                    add(&mut self.thoughts, &text, new);
                    self.in_text = false;
                    out.push(StreamEvent::ReasoningDelta { text });
                }
                StreamEvent::Text { text } if shown(&mut self.texts, &text) => {}
                StreamEvent::Reasoning { text } if shown(&mut self.thoughts, &text) => {}
                ev => {
                    if matches!(ev, StreamEvent::Text { .. } | StreamEvent::Reasoning { .. } | StreamEvent::Tool { .. } | StreamEvent::ToolStart { .. }) {
                        self.in_text = false;
                    }
                    out.push(ev);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::parse_event;
    use crate::model::Provider;
    use serde_json::json;

    /// what the runner is handed: (pieces of the answer joined, whole texts, thinking, calls)
    fn run(p: Provider, lines: &[serde_json::Value]) -> (String, Vec<String>, String, usize) {
        let mut live = LiveText::default();
        let (mut said, mut whole, mut thought, mut calls) = (String::new(), Vec::new(), String::new(), 0);
        for l in lines {
            let l = l.to_string();
            for ev in live.on_line(&l, parse_event(p, &l)) {
                match ev {
                    StreamEvent::TextDelta { text } => said.push_str(&text),
                    StreamEvent::Text { text } => whole.push(text),
                    StreamEvent::ReasoningDelta { text } | StreamEvent::Reasoning { text } => thought.push_str(&text),
                    StreamEvent::ToolStart { .. } | StreamEvent::Tool { .. } => calls += 1,
                    _ => {}
                }
            }
        }
        (said, whole, thought, calls)
    }

    /// Copilot 1.0.129's lines: the whole thinking comes after the answer
    #[test]
    fn copilot_shows_each_text_once() {
        let l = |t: &str, d: serde_json::Value| json!({"type": t, "data": d});
        let lines = [
            l("assistant.turn_start", json!({})),
            l("assistant.reasoning_delta", json!({"deltaContent": "let me "})),
            l("assistant.reasoning_delta", json!({"deltaContent": "think"})),
            l("assistant.message_start", json!({"messageId": "a"})),
            l("assistant.message_delta", json!({"deltaContent": "hello "})),
            l("assistant.message_delta", json!({"deltaContent": "there "})),
            l("assistant.message", json!({"content": "hello there ", "reasoningText": "let me think"})),
            l("assistant.reasoning", json!({"content": "let me think"})),
            l("tool.execution_start", json!({"toolCallId": "c", "toolName": "bash", "arguments": {"command": "ls"}})),
            l("assistant.message_start", json!({"messageId": "b"})),
            l("assistant.message_delta", json!({"deltaContent": "bye"})),
            l("assistant.message", json!({"content": "bye"})),
            // a model that doesn't stream, and a subagent's own pieces
            l("assistant.message", json!({"content": "whole"})),
            json!({"type": "assistant.message_delta", "agentId": "x", "data": {"deltaContent": "inner"}}),
        ];
        assert_eq!(run(Provider::Copilot, &lines), ("hello there bye".into(), vec!["whole".into()], "let me think".into(), 1));
    }

    /// a subagent that starts to write while the answer comes doesn't cut it in two
    #[test]
    fn a_subagent_opens_no_block_of_the_answer() {
        let l = |t: &str, d: serde_json::Value| json!({"type": t, "data": d});
        let lines = [
            l("assistant.message_start", json!({"messageId": "a"})),
            l("assistant.message_delta", json!({"deltaContent": "The answer "})),
            json!({"type": "assistant.turn_start", "agentId": "x", "data": {}}),
            json!({"type": "assistant.message_start", "agentId": "x", "data": {"messageId": "s"}}),
            json!({"type": "assistant.message_delta", "agentId": "x", "data": {"deltaContent": "inner"}}),
            l("assistant.message_delta", json!({"deltaContent": "is 42."})),
            l("assistant.message", json!({"content": "The answer is 42."})),
        ];
        assert_eq!(run(Provider::Copilot, &lines), ("The answer is 42.".into(), vec![], String::new(), 0));
        let ev = |e: serde_json::Value, parent: serde_json::Value| json!({"type": "stream_event", "event": e, "parent_tool_use_id": parent});
        let open = || json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text"}});
        let text = |t: &str| json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": t}});
        let lines = [
            ev(open(), json!(null)),
            ev(text("The answer "), json!(null)),
            ev(open(), json!("c1")),
            ev(text("inner"), json!("c1")),
            ev(text("is 42."), json!(null)),
            json!({"type": "assistant", "message": {"id": "m", "role": "assistant", "content": [{"type": "text", "text": "The answer is 42."}]}, "parent_tool_use_id": null}),
        ];
        assert_eq!(run(Provider::Grok, &lines), ("The answer is 42.".into(), vec![], String::new(), 0));
    }

    /// Grok 1.0.116 / 2.0.25: one line at the end holds the whole message
    #[test]
    fn grok_shows_each_text_once() {
        let ev = |e: serde_json::Value| json!({"type": "stream_event", "event": e, "parent_tool_use_id": null, "session_id": "s"});
        let open = |t: &str| ev(json!({"type": "content_block_start", "index": 0, "content_block": {"type": t}}));
        let text = |t: &str| ev(json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": t}}));
        let think = |t: &str| ev(json!({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": t}}));
        let lines = [
            open("thinking"),
            think("hm "),
            open("text"),
            text("one"),
            open("text"),
            text("two "),
            text("\"content_block_start\" three"),
            json!({"type": "assistant", "message": {"id": "m", "role": "assistant", "content": [
                {"type": "thinking", "thinking": "hm "}, {"type": "text", "text": "one"}, {"type": "text", "text": "two \"content_block_start\" three"},
                {"type": "tool_use", "id": "c", "name": "run_terminal_command", "input": {"command": "ls"}}]}, "session_id": "s"}),
        ];
        let (said, whole, thought, calls) = run(Provider::Grok, &lines);
        assert_eq!(said, "one\n\ntwo \"content_block_start\" three");
        assert!(whole.is_empty(), "{whole:?}");
        assert_eq!((thought.as_str(), calls), ("hm ", 1));
    }
}
