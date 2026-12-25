// The avatar's colour (2026-12-02: ready swatches plus one the person
// mixes): nineteen swatches — the twelve bright hues, six quiet tones, grey —
// and Custom, a popover with two sliders the app draws itself (hue,
// saturation). The theme sets the lightness (lib/agents.ts fillL), so every
// swatch, track and thumb is drawn in the fill the face will really wear, and
// the popover shows the face on both themes. Changes are live, like the
// swatches; the store is written when a drag ends, a key rests or the popover
// closes, not on every move (each write wakes the island and tray windows).
import { percent } from "@/lib/locale-number";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useT, type I18nKey } from "@/i18n";
import { cn } from "@/lib/utils";
import { faceInk, fillL, type AgentShape } from "@/lib/agents";
import { MY_PALETTE, hueBand, satBand, swatchOf } from "@/lib/my-avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AgentAvatar } from "./AgentAvatar";

export interface Colour {
  hue: number;
  sat: number;
}

/** 24 px (the house's smallest target); the focus ring stands outside the
 *  chosen halo */
const SWATCH = "colour-focus size-6 shrink-0 rounded-full transition-transform hover:scale-110 focus-visible:outline-none";
/** the chosen one: a halo drawn as a plain shadow, not a ring — styles.css
 *  hides ring shadows on an element focused by a click, and the chosen mark
 *  must stay. Keyboard focus is an outline outside it (`.colour-focus`): a
 *  ring's offset shadow painted over the halo. */
const CHOSEN = "shadow-[0_0_0_2px_var(--card),0_0_0_4px_var(--foreground)]";

/** a colour's fill on each theme, as the variables `.colour-ink` reads */
const ink = (c: Colour) => {
  const v = faceInk(c);
  return { "--c": v["--c"], "--c-light": v["--c-light"] } as CSSProperties;
};

/** The swatches and Custom. `value` is what shows (a drag's colour while it
 *  lasts); `onPreview` follows the sliders, `onChange` keeps a colour. */
export function AvatarColours({ value, shape, onPreview, onChange }: { value: Colour; shape: AgentShape; onPreview: (c: Colour | null) => void; onChange: (c: Colour) => void }) {
  const t = useT();
  const chosen = swatchOf(value);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // the checked swatch is the Tab stop; with a custom colour, the first
  const stop = chosen ? MY_PALETTE.indexOf(chosen) : 0;
  const move = (e: KeyboardEvent, i: number) => {
    const n = MY_PALETTE.length;
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % n : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange({ hue: MY_PALETTE[to].hue, sat: MY_PALETTE[to].sat });
    refs.current[to]?.focus();
  };
  const swatch = (i: number) => {
    const w = MY_PALETTE[i];
    const on = chosen === w;
    const name = t(`myav.color.${w.key}` as I18nKey);
    return (
      <button
        key={w.key}
        ref={(el) => {
          refs.current[i] = el;
        }}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={name}
        title={name}
        tabIndex={i === stop ? 0 : -1}
        onClick={() => onChange({ hue: w.hue, sat: w.sat })}
        onKeyDown={(e) => move(e, i)}
        data-swatch={w.key}
        className={cn(SWATCH, "colour-ink", on && CHOSEN)}
        style={ink(w)}
      />
    );
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div role="radiogroup" aria-label={t("myav.color")} data-testid="my-avatar-hues" className="flex flex-col gap-1.5">
        {/* the twelve bright hues */}
        <div className="flex flex-wrap gap-1.5">{MY_PALETTE.slice(0, 12).map((_, i) => swatch(i))}</div>
        {/* the quiet tones and grey, then Custom */}
        <div className="flex flex-wrap items-center gap-1.5">
          {MY_PALETTE.slice(12).map((_, k) => swatch(12 + k))}
          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />
          <CustomColour value={value} shape={shape} custom={!chosen} onPreview={onPreview} onChange={onChange} />
        </div>
      </div>
    </div>
  );
}

/** Custom: a circle with the colour wheel round it, or the custom colour itself */
function CustomColour({ value, shape, custom, onPreview, onChange }: { value: Colour; shape: AgentShape; custom: boolean; onPreview: (c: Colour | null) => void; onChange: (c: Colour) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // the colour while the popover is open; kept on release / rest / close
  const [draft, setDraft] = useState<Colour>(value);
  const draftRef = useRef(draft);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(false);
  openRef.current = open;
  const show = (c: Colour) => {
    // a drag that outlived the popover moves nothing
    if (!openRef.current) return;
    draftRef.current = c;
    setDraft(c);
    onPreview(c);
  };
  const keep = () => {
    if (rest.current) clearTimeout(rest.current);
    rest.current = null;
    const c = draftRef.current;
    onChange(c);
  };
  /** a key: shown at once, kept once the keys rest */
  const keySoon = () => {
    if (rest.current) clearTimeout(rest.current);
    rest.current = setTimeout(keep, 250);
  };
  useEffect(() => () => {
    if (rest.current) clearTimeout(rest.current);
  }, []);
  const words = `${value.hue}°, ${t(`myav.hueName.${hueBand(value.hue)}` as I18nKey)}, ${percent(value.sat)}`;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) {
          draftRef.current = value;
          setDraft(value);
        } else {
          keep();
          onPreview(null);
        }
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={custom ? t("myav.customOn", { colour: words }) : t("myav.custom")}
          title={t("myav.custom")}
          data-testid="my-avatar-custom"
          className={cn(SWATCH, "grid place-items-center", custom ? cn("colour-ink", CHOSEN) : "colour-wheel")}
          style={custom ? ink(value) : WHEEL}
        >
          {!custom && <span className="size-3.5 rounded-full bg-card" aria-hidden />}
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={t("myav.custom")} className="w-64 space-y-3 rounded-lg p-3" data-testid="my-avatar-custom-panel">
        <ColourSlider
          label={t("myav.hue")}
          value={draft.hue}
          max={359}
          page={30}
          shown={`${draft.hue}°`}
          valueText={`${draft.hue}°, ${t(`myav.hueName.${hueBand(draft.hue)}` as I18nKey)}`}
          track={hueTrack(draft.sat)}
          thumb={draft}
          onMove={(hue) => show({ ...draftRef.current, hue })}
          onRelease={keep}
          onKey={keySoon}
        />
        <ColourSlider
          label={t("myav.sat")}
          value={draft.sat}
          max={100}
          page={10}
          shown={percent(draft.sat)}
          valueText={`${percent(draft.sat)}, ${t(`myav.satName.${satBand(draft.sat)}` as I18nKey)}`}
          track={satTrack(draft.hue)}
          thumb={draft}
          onMove={(sat) => show({ ...draftRef.current, sat })}
          onRelease={keep}
          onKey={keySoon}
        />
        {/* the face on both themes: the light one may be deeper, so it reads on white */}
        <div className="grid grid-cols-2 gap-2">
          {(["dark", "light"] as const).map((th) => (
            <div key={th} className={cn("flex h-11 items-center gap-2 rounded-md px-2.5", th === "dark" ? "bg-[#0c0c0c] text-[#e5e5e5]" : "bg-[#f8f8f8] text-[#262626]")}>
              <AgentAvatar face={{ shape, hue: draft.hue, sat: draft.sat }} size={24} theme={th} watch={false} still />
              <span className="text-caption">{t(th === "dark" ? "myav.onDark" : "myav.onLight")}</span>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Custom's wheel, in the fills a face really wears on each theme, so its
 *  edge reads on both (a plain bright wheel's yellow was 1.2:1 on white) */
const WHEEL = (() => {
  const t = hueTrack(80);
  return { "--wheel": t.dark.replace("linear-gradient(90deg,", "conic-gradient("), "--wheel-light": t.light.replace("linear-gradient(90deg,", "conic-gradient(") } as CSSProperties;
})();

/** the hue track: 13 stops round the wheel at the theme's real lightness
 *  (at least 50 % saturation, so the hues show while the colour is grey) */
function hueTrack(sat: number): { dark: string; light: string } {
  const s = Math.max(sat, 50);
  const stops = Array.from({ length: 13 }, (_, k) => {
    const h = Math.min(359, k * 30);
    const L = fillL({ hue: h, sat: s });
    return [`hsl(${h} ${s}% ${L.dark}%)`, `hsl(${h} ${s}% ${L.light}%)`];
  });
  return { dark: `linear-gradient(90deg, ${stops.map((x) => x[0]).join(", ")})`, light: `linear-gradient(90deg, ${stops.map((x) => x[1]).join(", ")})` };
}
/** the saturation track: grey to full at this hue */
function satTrack(hue: number): { dark: string; light: string } {
  const stops = [0, 25, 50, 75, 100].map((s) => {
    const L = fillL({ hue, sat: s });
    return [`hsl(${hue} ${s}% ${L.dark}%)`, `hsl(${hue} ${s}% ${L.light}%)`];
  });
  return { dark: `linear-gradient(90deg, ${stops.map((x) => x[0]).join(", ")})`, light: `linear-gradient(90deg, ${stops.map((x) => x[1]).join(", ")})` };
}

/** A horizontal slider the app draws (like the effort slider): the rail
 *  inset by half a thumb, a drag from anywhere on it, the keys of a slider. */
function ColourSlider({
  label,
  value,
  max,
  page,
  shown,
  valueText,
  track,
  thumb,
  onMove,
  onRelease,
  onKey,
}: {
  label: string;
  value: number;
  max: number;
  /** PageUp / PageDown */
  page: number;
  shown: string;
  valueText: string;
  track: { dark: string; light: string };
  thumb: Colour;
  onMove: (v: number) => void;
  onRelease: () => void;
  onKey: () => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  /** the running drag's listeners: gone with the slider (the popover closing,
   *  Settings leaving) without a last move or a write */
  const drop = useRef<(() => void) | null>(null);
  useEffect(() => () => drop.current?.(), []);
  const at = (x: number) => {
    const r = rail.current?.getBoundingClientRect();
    if (!r || !r.width) return value;
    return Math.round(Math.min(1, Math.max(0, (x - r.left) / r.width)) * max);
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).focus();
    let last = value;
    const go = (x: number) => {
      const v = at(x);
      if (v !== last) {
        last = v;
        onMove(v);
      }
    };
    go(e.clientX);
    const mv = (ev: PointerEvent) => go(ev.clientX);
    const off = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      drop.current = null;
    };
    function up() {
      off();
      onRelease();
    }
    drop.current?.();
    drop.current = off;
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const key = (e: KeyboardEvent) => {
    const big = e.shiftKey ? 10 : 1;
    const to =
      e.key === "ArrowRight" || e.key === "ArrowUp"
        ? value + big
        : e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? value - big
          : e.key === "PageUp"
            ? value + page
            : e.key === "PageDown"
              ? value - page
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? max
                  : null;
    if (to === null) return;
    e.preventDefault();
    const v = Math.min(max, Math.max(0, to));
    if (v !== value) {
      onMove(v);
      onKey();
    }
  };
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-label">
        <span className="font-medium text-muted-foreground">{label}</span>
        <span className="tabular-nums">{shown}</span>
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
        aria-orientation="horizontal"
        onPointerDown={down}
        onKeyDown={key}
        className="relative h-6 cursor-pointer touch-none rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="colour-track absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 rounded-full ring-1 ring-inset ring-border" style={{ "--track": track.dark, "--track-light": track.light } as CSSProperties} />
        {/* the rail the thumb travels: inset by half a thumb */}
        <div ref={rail} className="absolute inset-y-0 left-2 right-2">
          <span
            className="colour-ink absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-sm ring-2 ring-popover"
            style={{ ...ink(thumb), left: `${(value / max) * 100}%` }}
            aria-hidden
          />
        </div>
      </div>
    </div>
  );
}
