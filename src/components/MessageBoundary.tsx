import React from "react";
import { tt } from "../i18n";

/** One message's error boundary: a message that fails to render (an odd
 *  agent payload) shows its text plainly instead of taking the whole window
 *  down through AppErrorBoundary — which came back every time the session
 *  was opened, since the message is saved. `text` is what the fallback
 *  shows; a new `text` tries the normal rendering again. */
export default class MessageBoundary extends React.Component<
  { text?: string; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown, info: React.ErrorInfo) {
    console.error("message failed to render", e, info.componentStack);
  }
  componentDidUpdate(prev: { text?: string }) {
    if (this.state.failed && prev.text !== this.props.text) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="rounded-lg border border-border px-3 py-2 text-body">
        <div className="mb-1 text-muted-foreground">{tt("chat.msgFailed")}</div>
        <div className="md-plain max-h-80 overflow-auto">{this.props.text ?? ""}</div>
      </div>
    );
  }
}
