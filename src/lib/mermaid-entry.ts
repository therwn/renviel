// Runs only inside lib/mermaid-frame.ts's drawing frame, never in the app's
// own document: Mermaid's globals (`document`, `Image`) are then the frame's,
// and the frame's CSP loads nothing remote.
import mermaid from "mermaid";

(globalThis as { rvMermaid?: typeof mermaid }).rvMermaid = mermaid;
