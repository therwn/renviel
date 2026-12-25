import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/** The spectral light that runs round a card's edge (onboarding, the update
 *  card, the island's first launch), or its near-black twin round the idle
 *  notch (`tone="notch"`). Put it inside an element with `position: relative`
 *  and its border radius.
 *
 *  A ring masked to 1px holds a square conic gradient, painted once, that
 *  turns with `transform` — the compositor runs it. The old way (a registered
 *  `--holo-angle` driving `conic-gradient(from …)`) repainted on the main
 *  thread every frame: measured in WKWebView (2026-11-26), 2.8 s of
 *  WebKit CPU per 10 s against 0.01 s now, the same pixels at every angle. */
export function EdgeLight({ tone = "holo", className, style }: { tone?: "holo" | "notch"; className?: string; style?: CSSProperties }) {
  return (
    <span aria-hidden data-edge-light={tone} className={cn("edge-light", tone === "notch" && "edge-light-notch", className)} style={style}>
      <span className="edge-light-spin" />
    </span>
  );
}
