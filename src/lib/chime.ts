// In-app notification chime (Settings → Notifications → Play sound).
// Synthesized with WebAudio — no asset, works whether or not the window is
// focused, and doesn't depend on OS notification sound names (which differ
// per platform and are silently ignored when unknown).

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** "done" = soft rising two-note chime, "limit" = lower falling pair */
export function playChime(kind: "done" | "limit" = "done") {
  const a = audio();
  if (!a) return;
  const notes = kind === "done" ? [880, 1318.5] : [587.3, 440];
  const t0 = a.currentTime + 0.01;
  notes.forEach((freq, i) => {
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const start = t0 + i * 0.12;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.12, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
    osc.connect(gain).connect(a.destination);
    osc.start(start);
    osc.stop(start + 0.5);
  });
}

// Autoplay policy: an AudioContext created outside a user gesture starts
// "suspended". Unlock it on the first interaction so a chime fired later
// from a background event (turn done while the window is unfocused) plays.
if (typeof window !== "undefined") {
  const unlock = () => {
    audio();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}
