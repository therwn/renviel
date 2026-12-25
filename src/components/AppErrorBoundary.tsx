import React from "react";
import { Button } from "@/components/ui/button";
import { tt } from "../i18n";
import { showNow } from "../lib/first-show";

/** Last line of defence: without a boundary above the app, React 18
 *  unmounts the whole root on any render/effect error and the window stays
 *  blank until a restart. Sessions live in the backend, so a reload loses
 *  nothing but UI state. */
export default class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  componentDidCatch(e: unknown, info: React.ErrorInfo) {
    console.error("renderer crashed", e, info.componentStack);
    // the main window may still be hidden, waiting for App's first frame
    showNow();
  }
  render() {
    if (this.state.error == null) return this.props.children;
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background p-6 text-foreground">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <div className="text-title font-semibold">{tt("app.crash.title")}</div>
          <div className="text-body text-muted-foreground">{tt("app.crash.body")}</div>
          <pre className="max-h-40 w-full overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/40 px-3 py-2 text-left font-mono text-caption text-muted-foreground">
            {this.state.error}
          </pre>
          <Button size="sm" onClick={() => window.location.reload()}>
            {tt("app.crash.reload")}
          </Button>
        </div>
      </div>
    );
  }
}
