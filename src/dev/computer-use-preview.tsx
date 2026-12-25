// `?cupreview` in the plain-browser dev page: computer use's pill in both themes
// (Esc held and not) and the desktop cursor overlay (components/ComputerUseCursor.tsx's
// CursorLayer) walking a fake app window with the payloads computer_cursor.rs
// sends: a press on an element, typing into a field (its outline), a key, a
// scroll, a rest, the turn's end. `&tr` says it in Turkish. DEV only: main.tsx imports it.
import { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { setCurrentLanguage } from "../i18n";
import { ComputerUsePill } from "../components/ComputerUseIndicator";
import { CursorLayer } from "../components/ComputerUseCursor";
import type { CursorPayload } from "../lib/computer-use";

type Step = Omit<CursorPayload, "seq" | "lang"> & { ms: number };

// points in the fake window (its top-left = the overlay's 0, 0 here)
const STEPS: Step[] = [
  { ev: { type: "click", x: 374, y: 30 }, verb: "click", target: "Save", ms: 1300 },
  { ev: { type: "rest" }, verb: "", target: "", ms: 1000 },
  { ev: { type: "type", rect: { x: 41, y: 92, w: 300, h: 30 } }, verb: "type", target: "Subject", ms: 1500 },
  { ev: { type: "type", rect: { x: 41, y: 92, w: 300, h: 30 } }, verb: "key", target: "Enter", ms: 1100 },
  { ev: { type: "move", x: 150, y: 200 }, verb: "scroll", target: "Messages", ms: 1200 },
  { ev: { type: "click", x: 43, y: 30 }, verb: "double", target: "Inbox", ms: 1200 },
  { ev: { type: "rest" }, verb: "", target: "", ms: 1500 },
  { ev: { type: "hide", fade: true }, verb: "", target: "", ms: 1200 },
];

function FakeApp({ dark }: { dark: boolean }) {
  const [i, setI] = useState(0);
  const [payload, setPayload] = useState<CursorPayload | null>(null);
  useEffect(() => {
    const s = STEPS[i % STEPS.length];
    setPayload({ ...s, seq: i + 1, lang: "system" });
    const id = window.setTimeout(() => setI((n) => n + 1), s.ms);
    return () => window.clearTimeout(id);
  }, [i]);
  const bg = dark ? "#1d1f24" : "#f6f6f4";
  const fg = dark ? "#e4e4e7" : "#1c1c1e";
  const field = dark ? "#2a2d34" : "#ffffff";
  return (
    <div style={{ position: "relative", width: 420, height: 320, background: bg, color: fg, borderRadius: 10, border: `1px solid ${dark ? "#3a3a3e" : "#d4d4d8"}`, overflow: "hidden", font: "13px system-ui" }}>
      <div style={{ display: "flex", gap: 8, padding: "16px 16px 0", alignItems: "center" }}>
        <span style={{ padding: "6px 10px", borderRadius: 6, background: field }}>Inbox</span>
        <span style={{ flex: 1 }} />
        <span style={{ padding: "6px 14px", borderRadius: 6, background: "#2f6fed", color: "white" }}>Save</span>
      </div>
      <div style={{ padding: "48px 40px 0" }}>
        <div style={{ height: 30, width: 300, background: field, borderRadius: 6, border: `1px solid ${dark ? "#3a3a3e" : "#d4d4d8"}`, padding: "6px 8px" }}>Subject</div>
      </div>
      <div style={{ padding: "24px 40px", lineHeight: "22px", opacity: 0.8 }}>
        Messages
        <br />A long thread about the release
        <br />Weekly notes
        <br />Invoice 2026-12
      </div>
      <CursorLayer payload={payload} theme={dark ? "dark" : "light"} className="absolute inset-0" />
    </div>
  );
}

function Preview() {
  return (
    <div style={{ display: "grid", gap: 24, padding: 24, background: "#7a7f8a", minHeight: "100vh" }}>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }} data-testid="pills">
        <ComputerUsePill app="TextEdit" held theme="dark" />
        <ComputerUsePill app="TextEdit" held={false} theme="dark" />
        <ComputerUsePill app="TextEdit" held theme="light" />
        <ComputerUsePill app="TextEdit" held={false} theme="light" />
      </div>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
        <FakeApp dark />
        <FakeApp dark={false} />
      </div>
    </div>
  );
}

export function renderComputerUsePreview() {
  setCurrentLanguage(new URLSearchParams(location.search).has("tr") ? "tr" : "en");
  ReactDOM.createRoot(document.getElementById("root")!).render(<Preview />);
}
