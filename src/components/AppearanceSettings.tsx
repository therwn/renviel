// Settings → Appearance beyond the theme: palette tiles, accent swatches, the
// chat's width / text size, reduce motion, and the code theme and font with a
// live preview. What each choice looks like lives in lib/appearance.ts; this
// file only offers them (the modal stages the change, App previews it live).

import { dec, percent } from "@/lib/locale-number";
import { useEffect, useMemo, useRef, useState } from "react";
import { drawPicture, isStill, pictureFor, type ImageSample } from "@/lib/dot-pictures";
import { BG_IMAGE_EXTENSIONS, intakeBackgroundImage, intakeError, loadImageSample, type IntakeError } from "@/lib/bg-image";
import { pickFile } from "../api";
import { Button } from "@/components/ui/button";
import { Check, ImagePlus, Monitor } from "lucide-react";
import {
  ACCENT_IDS,
  BG_TILES,
  backdropOn,
  BG_TINTS,
  CHAT_TEXT_SIZES,
  CHAT_WIDTHS,
  CODE_FONTS,
  CODE_THEME_IDS,
  CODE_THEMES,
  PALETTE_IDS,
  PALETTES,
  accentColor,
  cssRgb,
  effectiveCodeTheme,
  installedCodeFonts,
  paletteSide,
  type Appearance,
  type AccentId,
  type BgPicture,
  type PaletteId,
} from "@/lib/appearance";
import { seasonOn, seasonOpen, seasonPatch } from "@/lib/season";
import { useDpr } from "@/hooks/useDpr";
import { LAND_LEFT, paintLand } from "@/lib/snow-land";
import { flakeAt, flakeCount, flakeSprites } from "@/lib/snow-paint";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { I18nKey } from "../i18n";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";
import { Segmented } from "./Segmented";

type T = (k: I18nKey, v?: Record<string, string | number>) => string;

interface Props {
  value: Appearance;
  onChange: (patch: Partial<Appearance>) => void;
  T: T;
}

/** Palette (a dropdown: the list can grow without crowding the page) and
 *  accent (swatches that wrap onto more rows as colours are added), one card. */
export function ColourCard({ value, onChange, T, systemRead }: Props & { systemRead: boolean }) {
  const dark = useTheme().resolved === "dark";
  const fellBack = value.accent === "system" && !systemRead;
  const accentName = T(`settings.appearance.accent.${value.accent}` as I18nKey);
  return (
    <>
      <GroupTitle>{T("settings.appearance.colours")}</GroupTitle>
      <Card>
        <Row label={T("settings.appearance.palette")} desc={T("settings.appearance.paletteDesc")}>
          <Select value={value.palette} onValueChange={(v) => onChange({ palette: v as PaletteId })}>
            <SelectTrigger aria-label={T("settings.appearance.palette")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PALETTE_IDS.map((id) => {
                const darkOnly = id !== "default" && !PALETTES[id].light;
                return (
                  <SelectItem key={id} value={id}>
                    <span className="flex items-center gap-2">
                      <PaletteSwatch id={id} dark={dark || darkOnly} />
                      <span>{T(`settings.appearance.palette.${id}` as I18nKey)}</span>
                      {darkOnly && !dark && (
                        <span className="text-caption text-muted-foreground">· {T("settings.appearance.palette.darkOnly")}</span>
                      )}
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </Row>
        <div className="px-3.5 py-3">
          <div className="text-body font-medium">{T("settings.appearance.accent")}</div>
          <div className="mt-0.5 text-label leading-snug text-muted-foreground">
            {fellBack ? T("settings.appearance.accent.systemNone") : T("settings.appearance.accentDesc")}
          </div>
          <div
            // eight to a row: more colours add rows, never a lone swatch at the end of a long one
            className="mt-3 grid w-fit grid-cols-8 gap-2.5"
            role="radiogroup"
            aria-label={T("settings.appearance.accent")}
          >
            {ACCENT_IDS.map((id: AccentId) => {
              const c = accentColor({ palette: value.palette, accent: id }, dark);
              const selected = value.accent === id;
              const label = T(`settings.appearance.accent.${id}` as I18nKey);
              // the OS accent not read (yet): a spectrum stands for "whatever the system says"
              const fill = c ? cssRgb(c) : "conic-gradient(from 0deg, #ff5f57, #febc2e, #28c840, #34aadc, #bf5af2, #ff5f57)";
              return (
                <button
                  key={id}
                  role="radio"
                  aria-checked={selected}
                  aria-label={label}
                  title={label}
                  onClick={() => onChange({ accent: id })}
                  className={cn(
                    "relative flex size-7 shrink-0 items-center justify-center rounded-full outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                    selected ? "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background" : "ring-1 ring-inset ring-black/10 dark:ring-white/15"
                  )}
                  style={{ background: fill }}
                >
                  {/* the two that follow something else wear a mark of their own */}
                  {id === "default" && !selected && <span className="size-2 rounded-full bg-white/80" aria-hidden />}
                  {id === "system" && !selected && <Monitor className="size-3.5 text-white drop-shadow" aria-hidden />}
                  {selected && <Check className="size-3.5 text-white drop-shadow" aria-hidden />}
                </button>
              );
            })}
          </div>
          <div className="mt-2 text-caption text-muted-foreground" aria-live="polite">
            {T("settings.appearance.accent.chosen", { name: accentName })}
          </div>
        </div>
      </Card>
    </>
  );
}

/** A small window in the palette's colours: sidebar, chat lines, panel, accent. */
function PaletteSwatch({ id, dark }: { id: PaletteId; dark: boolean }) {
  const p = paletteSide(id, dark);
  const line = cssRgb(p.ink, dark ? 0.2 : 0.22);
  return (
    <span
      className="flex h-4 w-7 shrink-0 overflow-hidden rounded-sm"
      style={{ background: cssRgb(p.bg), boxShadow: `inset 0 0 0 1px ${line}` }}
      aria-hidden
    >
      <span className="h-full w-2" style={{ background: cssRgb(p.sidebar) }} />
      <span className="flex flex-1 flex-col justify-center gap-[2px] px-[3px]">
        <span className="h-[2px] w-full rounded-full" style={{ background: cssRgb(p.fg) }} />
        <span className="h-[2px] w-2/3 rounded-full" style={{ background: cssRgb(p.ring) }} />
      </span>
      <span className="h-full w-1.5" style={{ background: cssRgb(p.panel) }} />
    </span>
  );
}

/** Rows for the Display card: chat width, chat text size, reduce motion. */
export function DisplayRows({ value, onChange, T, systemReduces }: Props & { systemReduces: boolean }) {
  return (
    <>
      <Row label={T("settings.appearance.chatWidth")} desc={T("settings.appearance.chatWidthDesc")}>
        <Segmented
          stretch
          label={T("settings.appearance.chatWidth")}
          value={value.chat_width}
          onChange={(w) => onChange({ chat_width: w })}
          options={CHAT_WIDTHS.map((w) => ({ v: w, l: T(`settings.appearance.chatWidth.${w}` as I18nKey) }))}
        />
      </Row>
      <Row label={T("settings.appearance.chatText")} desc={T("settings.appearance.chatTextDesc")}>
        <Select value={String(value.chat_text)} onValueChange={(v) => onChange({ chat_text: Number(v) })}>
          <SelectTrigger aria-label={T("settings.appearance.chatText")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHAT_TEXT_SIZES.map((z) => (
              <SelectItem key={z} value={String(z)}>
                {T(z === 1 ? "settings.appearance.zoomDefault" : "settings.appearance.zoomPct", { pct: Math.round(z * 100) })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row
        label={T("settings.appearance.motion")}
        desc={systemReduces ? `${T("settings.appearance.motionDesc")} ${T("settings.appearance.motionSystemOn")}` : T("settings.appearance.motionDesc")}
      >
        <Switch
          label={T("settings.appearance.motion")}
          checked={value.motion === "reduce" || systemReduces}
          onChange={(v) => onChange({ motion: v ? "reduce" : "system" })}
        />
      </Row>
    </>
  );
}

const SAMPLE_DOTS = ["keyword", "string", "number", "title", "type"] as const;

/** The Code group: theme, font, ligatures and a preview drawn with the live tokens. */
export function CodeSection({ value, onChange, T }: Props) {
  const dark = useTheme().resolved === "dark";
  const fonts = useMemo(() => installedCodeFonts(), []);
  const shownFonts = CODE_FONTS.filter((f) => fonts.has(f.id) || f.id === value.code_font);
  const auto = effectiveCodeTheme({ palette: value.palette, code_theme: "auto" });
  return (
    <>
      <GroupTitle>{T("settings.appearance.code")}</GroupTitle>
      <Card>
        <Row label={T("settings.appearance.codeTheme")} desc={T("settings.appearance.codeThemeDesc")}>
          <Select value={value.code_theme} onValueChange={(v) => onChange({ code_theme: v as Appearance["code_theme"] })}>
            <SelectTrigger aria-label={T("settings.appearance.codeTheme")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CODE_THEME_IDS.map((id) => {
                const shown = id === "auto" ? auto : id;
                return (
                  <SelectItem key={id} value={id}>
                    <span className="flex items-center gap-2">
                      <span className="flex gap-0.5" aria-hidden>
                        {shown === "app" ? (
                          <span className="size-2 rounded-full" style={{ background: "var(--ring)" }} />
                        ) : (
                          SAMPLE_DOTS.map((k) => (
                            <span key={k} className="size-2 rounded-full" style={{ background: cssRgb(CODE_THEMES[shown][dark ? "dark" : "light"][k]) }} />
                          ))
                        )}
                      </span>
                      {T(`settings.appearance.codeTheme.${id}` as I18nKey)}
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </Row>
        <Row label={T("settings.appearance.codeFont")} desc={T("settings.appearance.codeFontDesc")}>
          <Select value={value.code_font} onValueChange={(v) => onChange({ code_font: v as Appearance["code_font"] })}>
            <SelectTrigger aria-label={T("settings.appearance.codeFont")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {shownFonts.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  <span style={f.family ? { fontFamily: `"${f.family}", monospace` } : { fontFamily: "var(--font-mono)" }}>
                    {!f.family
                      ? T("settings.appearance.codeFont.system")
                      : fonts.has(f.id)
                        ? f.family
                        : T("settings.appearance.codeFont.missing", { font: f.family })}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
        <Row label={T("settings.appearance.ligatures")} desc={T("settings.appearance.ligaturesDesc")}>
          <Switch label={T("settings.appearance.ligatures")} checked={value.code_ligatures} onChange={(v) => onChange({ code_ligatures: v })} />
        </Row>
        <div className="px-3.5 py-3">
          <div className="mb-1.5 text-caption text-muted-foreground">{T("settings.appearance.preview")}</div>
          <CodePreview />
        </div>
      </Card>
    </>
  );
}

/** A few lines drawn with the --hl-* tokens on <html>: whatever is staged shows here. */
function CodePreview() {
  const c = (k: string) => ({ color: `var(--hl-${k})` });
  return (
    <pre
      className="overflow-x-auto rounded-lg border border-border bg-secondary px-3 py-2.5 font-mono text-body leading-relaxed"
      aria-hidden
    >
      <span style={{ ...c("comment"), fontStyle: "italic" }}>{"// greet the person, then hand over"}</span>
      {"\n"}
      <span style={c("keyword")}>export async function</span> <span style={c("title")}>handoff</span>({"to"}: <span style={c("type")}>Agent</span>, {"tries"} = <span style={c("number")}>3</span>) {"{"}
      {"\n  "}
      <span style={c("keyword")}>const</span> {"note"} = <span style={c("string")}>{"`Hello ${to.name}!`"}</span>;
      {"\n  "}
      <span style={c("keyword")}>if</span> ({"tries"} {"!=="} <span style={c("number")}>0</span> {"&&"} {"note"}) <span style={c("builtin")}>console</span>.<span style={c("title")}>log</span>({"note"});
      {"\n  "}
      <span style={c("keyword")}>return</span> () {"=>"} {"note"};
      {"\n}"}
    </pre>
  );
}

/** a background's small preview, drawn with the person's own settings for it
 *  (a tuned gradient shows tuned) and again with the theme */
function PictureThumb({ id, look }: { id: Exclude<BgPicture, "none">; look: Appearance }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dark = useTheme().resolved === "dark";
  const [sample, setSample] = useState<ImageSample | null>(null);
  const imageUrl = id === "image" ? look.bg_image : "";
  useEffect(() => {
    let live = true;
    if (!imageUrl) setSample(null);
    else void loadImageSample(imageUrl).then((s) => live && setSample(s));
    return () => {
      live = false;
    };
  }, [imageUrl]);
  const pic = useMemo(
    () => pictureFor({ ...look, bg_picture: id }, sample),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the fields a picture is made from
    [id, sample, look.bg_grad_shape, look.bg_grad_angle, look.bg_grad_x, look.bg_grad_y, look.bg_grad_from, look.bg_grad_to, look.bg_lines_kind, look.bg_lines_gap, look.bg_lines_angle, look.bg_grain_kind, look.bg_grain_density, look.bg_image_contrast, look.bg_image_invert]
  );
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const w = cv.clientWidth || 96;
    const h = cv.clientHeight || 64;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const c = cv.getContext("2d");
    if (!c) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!pic) return c.clearRect(0, 0, w, h);
    const fg: [number, number, number] = dark ? [226, 228, 236] : [17, 17, 18];
    drawPicture(c, pic, { pitch: 4, size: 1.7, amount: 1, color: look.bg_color, tint: look.bg_tint, fg, light: !dark }, { ox: 0, oy: 0, w, h, W: w, H: h }, 3);
  }, [pic, dark, look.bg_color, look.bg_tint]);
  return <canvas ref={ref} aria-hidden className="block size-full" />;
}

/** A range slider in a settings row, with its value to the right */
function Slider({ label, value, min, max, step, shown, onChange }: { label: string; value: number; min: number; max: number; step: number; shown: string; onChange: (v: number) => void }) {
  return (
    <div className="flex w-56 items-center gap-3">
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="min-w-0 flex-1 accent-foreground" />
      <span className="w-12 shrink-0 text-right text-label tabular-nums text-muted-foreground">{shown}</span>
    </div>
  );
}

/** a row of hue swatches (one colour, a gradient's ends) */
function Hues({ label, value, onChange }: { label: string; value: number; onChange: (h: number) => void }) {
  return (
    <div className="flex gap-1.5" role="radiogroup" aria-label={label}>
      {BG_TINTS.map((h) => (
        <button
          key={h}
          type="button"
          role="radio"
          aria-label={`${label}: ${h}°`}
          aria-checked={value === h}
          onClick={() => onChange(h)}
          className={cn("size-5 rounded-full ring-offset-2 ring-offset-background", value === h && "ring-2 ring-foreground")}
          style={{ background: `hsl(${h} 65% 55%)` }}
        />
      ))}
    </div>
  );
}

/** the open dialog → appearance.rs → a small copy in the settings. The kind
 *  becomes "image" only together with a picture taken in, so a cancelled
 *  dialog or a refused file leaves the background as it was. */
function useImageIntake(onChange: Props["onChange"], T: T) {
  const [err, setErr] = useState<IntakeError | null>(null);
  const [busy, setBusy] = useState(false);
  const choose = async () => {
    setErr(null);
    const path = await pickFile([{ name: T("settings.appearance.bg.image.filter"), extensions: BG_IMAGE_EXTENSIONS }]).catch(() => null);
    if (!path) return;
    setBusy(true);
    try {
      onChange({ bg_picture: "image", bg_last: "image", bg_image: await intakeBackgroundImage(path) });
    } catch (e) {
      setErr(intakeError(e));
    } finally {
      setBusy(false);
    }
  };
  return { err, busy, choose, clearErr: () => setErr(null) };
}

/** What the picture intake says: why a file was refused, or that a large one
 *  is being made small. Shown in the picture's own row, and under the picker
 *  for every other kind, so a refusal from the "Your picture" tile (the kind
 *  is still the old one then) is never silent. */
function IntakeNote({ intake, T }: { intake: ReturnType<typeof useImageIntake>; T: T }) {
  if (intake.err) {
    return (
      <span role="alert" className="mt-1 block text-destructive" data-testid="bg-image-note">
        {T(`settings.appearance.bg.image.err.${intake.err}` as I18nKey)}
      </span>
    );
  }
  if (intake.busy) {
    return (
      <span role="status" className="mt-1 block text-muted-foreground" data-testid="bg-image-note">
        {T("settings.appearance.bg.image.busy")}
      </span>
    );
  }
  return null;
}

/** The rows a kind adds: what the person tunes for a gradient, lines, grain or
 *  their own picture (the scenes have none of their own) */
function KindRows({ value, onChange, T, intake }: Props & { intake: ReturnType<typeof useImageIntake> }) {
  const { busy, choose } = intake;
  switch (value.bg_picture) {
    case "gradient":
      return (
        <>
          <Row label={T("settings.appearance.bg.grad.shape")}>
            <Segmented
              label={T("settings.appearance.bg.grad.shape")}
              value={value.bg_grad_shape}
              onChange={(v) => onChange({ bg_grad_shape: v })}
              options={(["linear", "radial"] as const).map((v) => ({ v, l: T(`settings.appearance.bg.grad.${v}` as I18nKey) }))}
            />
          </Row>
          {value.bg_grad_shape === "linear" ? (
            <Row label={T("settings.appearance.bg.direction")}>
              <Slider label={T("settings.appearance.bg.direction")} value={value.bg_grad_angle} min={0} max={360} step={5} shown={`${value.bg_grad_angle}°`} onChange={(v) => onChange({ bg_grad_angle: v })} />
            </Row>
          ) : (
            <>
              <Row label={T("settings.appearance.bg.grad.x")}>
                <Slider label={T("settings.appearance.bg.grad.x")} value={value.bg_grad_x} min={0} max={1} step={0.05} shown={percent(Math.round(value.bg_grad_x * 100))} onChange={(v) => onChange({ bg_grad_x: v })} />
              </Row>
              <Row label={T("settings.appearance.bg.grad.y")}>
                <Slider label={T("settings.appearance.bg.grad.y")} value={value.bg_grad_y} min={0} max={1} step={0.05} shown={percent(Math.round(value.bg_grad_y * 100))} onChange={(v) => onChange({ bg_grad_y: v })} />
              </Row>
            </>
          )}
          {value.bg_color === "full" && (
            <Row label={T("settings.appearance.bg.grad.colours")} desc={T("settings.appearance.bg.grad.coloursDesc")}>
              <div className="flex flex-col items-end gap-2">
                <Hues label={T("settings.appearance.bg.grad.from")} value={value.bg_grad_from} onChange={(h) => onChange({ bg_grad_from: h })} />
                <Hues label={T("settings.appearance.bg.grad.to")} value={value.bg_grad_to} onChange={(h) => onChange({ bg_grad_to: h })} />
              </div>
            </Row>
          )}
        </>
      );
    case "lines":
      return (
        <>
          <Row label={T("settings.appearance.bg.lines.kind")}>
            <Segmented
              label={T("settings.appearance.bg.lines.kind")}
              value={value.bg_lines_kind}
              onChange={(v) => onChange({ bg_lines_kind: v })}
              options={(["lines", "grid", "contours"] as const).map((v) => ({ v, l: T(`settings.appearance.bg.lines.${v}` as I18nKey) }))}
            />
          </Row>
          <Row label={T("settings.appearance.bg.lines.gap")} desc={T(value.bg_lines_kind === "contours" ? "settings.appearance.bg.lines.gapContoursDesc" : "settings.appearance.bg.lines.gapDesc")}>
            <Slider label={T("settings.appearance.bg.lines.gap")} value={value.bg_lines_gap} min={2} max={24} step={1} shown={T("settings.appearance.bg.lines.dots", { n: value.bg_lines_gap })} onChange={(v) => onChange({ bg_lines_gap: v })} />
          </Row>
          {value.bg_lines_kind !== "contours" && (
            <Row label={T("settings.appearance.bg.direction")}>
              <Slider label={T("settings.appearance.bg.direction")} value={value.bg_lines_angle} min={0} max={180} step={5} shown={`${value.bg_lines_angle}°`} onChange={(v) => onChange({ bg_lines_angle: v })} />
            </Row>
          )}
        </>
      );
    case "grain":
      return (
        <>
          <Row label={T("settings.appearance.bg.grain.kind")} desc={T(`settings.appearance.bg.grain.${value.bg_grain_kind}Desc` as I18nKey)}>
            <Segmented
              label={T("settings.appearance.bg.grain.kind")}
              value={value.bg_grain_kind}
              onChange={(v) => onChange({ bg_grain_kind: v })}
              options={(["film", "paper"] as const).map((v) => ({ v, l: T(`settings.appearance.bg.grain.${v}` as I18nKey) }))}
            />
          </Row>
          <Row label={T("settings.appearance.bg.grain.density")}>
            <Slider label={T("settings.appearance.bg.grain.density")} value={value.bg_grain_density} min={0.05} max={1} step={0.05} shown={percent(Math.round(value.bg_grain_density * 100))} onChange={(v) => onChange({ bg_grain_density: v })} />
          </Row>
        </>
      );
    case "image":
      return (
        <>
          <Row
            label={T("settings.appearance.bg.image.file")}
            desc={
              <>
                {T("settings.appearance.bg.image.fileDesc")}
                <IntakeNote intake={intake} T={T} />
              </>
            }
          >
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose()} data-testid="bg-image-choose">
                {T(value.bg_image ? "settings.appearance.bg.image.change" : "settings.appearance.bg.image.choose")}
              </Button>
              {value.bg_image && (
                <Button size="sm" variant="ghost" onClick={() => onChange({ bg_picture: "none", bg_image: "" })}>
                  {T("settings.appearance.bg.image.remove")}
                </Button>
              )}
            </div>
          </Row>
          {value.bg_image && (
            <>
              <Row label={T("settings.appearance.bg.image.contrast")}>
                <Slider label={T("settings.appearance.bg.image.contrast")} value={value.bg_image_contrast} min={0.5} max={2.5} step={0.1} shown={percent(Math.round(value.bg_image_contrast * 100))} onChange={(v) => onChange({ bg_image_contrast: v })} />
              </Row>
              <Row label={T("settings.appearance.bg.image.invert")} desc={T("settings.appearance.bg.image.invertDesc")}>
                <Switch label={T("settings.appearance.bg.image.invert")} checked={value.bg_image_invert} onChange={(v) => onChange({ bg_image_invert: v })} />
              </Row>
            </>
          )}
        </>
      );
    default:
      return null;
  }
}

/** The New Year look (lib/season.ts; owner, 2026-12-24): first snow behind the
 *  app, on the message box and on the avatar's head. Here only in December and
 *  January; it goes by itself on the first of February. */
export function SeasonSection({ value, onChange, T, now = new Date() }: Props & { now?: Date }) {
  if (!seasonOpen(now)) return null;
  const on = seasonOn(value, now);
  return (
    <>
      <GroupTitle>{T("settings.appearance.season")}</GroupTitle>
      <Card>
        <div className="h-32 overflow-hidden rounded-t-xl">
          <div className="snow-sky size-full">
            <SnowThumb />
          </div>
        </div>
        <Row label={T("settings.appearance.season.snow")} desc={T("settings.appearance.season.snowDesc")}>
          <Switch label={T("settings.appearance.season.snow")} checked={on} onChange={(v) => onChange(seasonPatch(v, now))} />
        </Row>
      </Card>
    </>
  );
}

/** a strip of the scene, still: its houses and firs */
function SnowThumb() {
  const ref = useRef<HTMLCanvasElement>(null);
  const dark = useTheme().resolved === "dark";
  const dpr = Math.min(2, useDpr());
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    let timer = 0;
    let drawn = 0;
    const draw = () => {
      if (!cv.clientWidth || !cv.clientHeight || cv.clientWidth === drawn) return;
      drawn = cv.clientWidth;
      cv.width = Math.round(cv.clientWidth * dpr);
      cv.height = Math.round(cv.clientHeight * dpr);
      const c = cv.getContext("2d");
      if (!c) return;
      // the main area's foot of a window twice the strip, at half its size
      const q = dpr / 2;
      const w = cv.clientWidth * 2;
      const h = cv.clientHeight * 2;
      c.scale(q, q);
      const W = w + LAND_LEFT;
      const H = 900;
      const ox = LAND_LEFT;
      const oy = 868 - h;
      c.drawImage(paintLand(W, H, q, dark), ox * q, oy * q, w * q, h * q, 0, 0, w, h);
      // the flakes at their own size: they are what the look is about
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sprites = flakeSprites(48, !dark);
      const f = { x: 0, y: 0, r: 0, a: 0, turn: 0, kind: 0 };
      for (let i = 2 * flakeCount(w / 2, h / 2); i--; ) {
        flakeAt(i, 12, w / 2, h / 2, f);
        c.globalAlpha = f.a;
        c.drawImage(sprites[f.kind], f.x - f.r * 1.45, f.y - f.r * 1.45, f.r * 2.9, f.r * 2.9);
      }
    };
    draw();
    // a window being resized: once it rests
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(draw, 180);
    });
    ro.observe(cv);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, [dark, dpr]);
  return <canvas ref={ref} aria-hidden data-testid="season-thumb" className="block size-full" />;
}

/** Backgrounds (owner, 2026-11-30 as "Dot picture"; generalised 2026-12-07):
 *  a scene, or a gradient, lines, grain or your own picture, all made of dots;
 *  the kind's own controls, where it shows, its colour, its grid and its
 *  motion. App draws it (DotBackdrop). */
export function BackdropSection({ value, onChange, T }: Props) {
  const on = value.bg_picture !== "none";
  const intake = useImageIntake(onChange, T);
  return (
    <>
      <GroupTitle>{T("settings.appearance.bg")}</GroupTitle>
      <Card>
        <div className="px-3.5 py-3">
          {/* on / off is a switch (owner, 2026-12-08: "None" was a tile); on
              comes back to the background picked last (backdropOn) */}
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-body font-medium">{T("settings.appearance.bg.picture")}</div>
              <div className="mt-0.5 text-label leading-snug text-muted-foreground">{T(seasonOn(value, new Date()) ? "settings.appearance.bg.underSnow" : "settings.appearance.bg.pictureDesc")}</div>
            </div>
            <Switch
              label={T("settings.appearance.bg.picture")}
              checked={on}
              onChange={(v) => {
                intake.clearErr();
                // off keeps the one showing for on (settings from before the
                // switch have no bg_last yet)
                if (v) onChange({ bg_picture: backdropOn(value) });
                else if (value.bg_picture !== "none") onChange({ bg_picture: "none", bg_last: value.bg_picture });
              }}
            />
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2" role="radiogroup" aria-label={T("settings.appearance.bg.picture")} data-testid="bg-pictures">
            {BG_TILES.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={value.bg_picture === id}
                aria-label={T(`settings.appearance.bg.${id}` as I18nKey)}
                onClick={() => {
                  if (id !== value.bg_picture) intake.clearErr();
                  // your own picture, none chosen yet: only the dialog opens;
                  // choose() switches to it once a picture is taken in
                  if (id === "image" && !value.bg_image) {
                    if (!intake.busy) void intake.choose();
                    return;
                  }
                  // a tile turns the background on too
                  onChange({ bg_picture: id, bg_last: id });
                }}
                className={cn(
                  "group relative aspect-[3/2] overflow-hidden rounded-lg border border-border bg-[var(--ground)] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  value.bg_picture === id && "ring-2 ring-foreground ring-offset-2 ring-offset-background"
                )}
              >
                {id === "image" && !value.bg_image ? (
                  <span className="grid size-full place-items-center pb-4 text-muted-foreground">
                    <ImagePlus className="size-5" aria-hidden />
                  </span>
                ) : (
                  <PictureThumb id={id} look={value} />
                )}
                {/* the label sits on the window's own ground, fading up into the
                    picture, in the text colour: white on a black fade read
                    weakly over the light theme's pale thumbnails */}
                <span data-bg-label className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[var(--ground)] via-[var(--ground)]/75 to-transparent px-2 pb-1 pt-4 text-caption font-medium text-foreground">
                  {T(`settings.appearance.bg.${id}` as I18nKey)}
                </span>
              </button>
            ))}
          </div>
          {value.bg_picture !== "image" && (
            <div className="text-label leading-snug">
              <IntakeNote intake={intake} T={T} />
            </div>
          )}
        </div>
        {on && (
          <>
            <KindRows value={value} onChange={onChange} T={T} intake={intake} />
            <Row label={T("settings.appearance.bg.start")} desc={T("settings.appearance.bg.startDesc")}>
              <Switch label={T("settings.appearance.bg.start")} checked={value.bg_start} onChange={(v) => onChange({ bg_start: v })} />
            </Row>
            <Row label={T("settings.appearance.bg.ground")} desc={T("settings.appearance.bg.groundDesc")}>
              <Switch label={T("settings.appearance.bg.ground")} checked={value.bg_ground} onChange={(v) => onChange({ bg_ground: v })} />
            </Row>
            <Row label={T("settings.appearance.bg.chat")} desc={T("settings.appearance.bg.chatDesc")}>
              <Switch label={T("settings.appearance.bg.chat")} checked={value.bg_chat} onChange={(v) => onChange({ bg_chat: v })} />
            </Row>
            <Row label={T("settings.appearance.bg.color")}>
              <div className="flex flex-col items-end gap-2">
                <Segmented
                  label={T("settings.appearance.bg.color")}
                  value={value.bg_color}
                  onChange={(c) => onChange({ bg_color: c })}
                  options={(["mono", "tint", "full"] as const).map((c) => ({ v: c, l: T(`settings.appearance.bg.color.${c}` as I18nKey) }))}
                />
                {value.bg_color === "tint" && <Hues label={T("settings.appearance.bg.color.tint")} value={value.bg_tint} onChange={(h) => onChange({ bg_tint: h })} />}
              </div>
            </Row>
            <Row label={T("settings.appearance.bg.pitch")}>
              <Slider label={T("settings.appearance.bg.pitch")} value={value.bg_pitch} min={5} max={28} step={1} shown={`${value.bg_pitch} px`} onChange={(v) => onChange({ bg_pitch: v })} />
            </Row>
            <Row label={T("settings.appearance.bg.size")}>
              <Slider label={T("settings.appearance.bg.size")} value={value.bg_size} min={0.5} max={4} step={0.1} shown={`${dec(value.bg_size.toFixed(1))} px`} onChange={(v) => onChange({ bg_size: v })} />
            </Row>
            <Row label={T("settings.appearance.bg.amount")}>
              <Slider label={T("settings.appearance.bg.amount")} value={value.bg_amount} min={0.15} max={1} step={0.05} shown={percent(Math.round(value.bg_amount * 100))} onChange={(v) => onChange({ bg_amount: v })} />
            </Row>
            {!isStill(value) && (
              <Row label={T("settings.appearance.bg.motion")} desc={T("settings.appearance.bg.motionDesc")}>
                <Segmented
                  label={T("settings.appearance.bg.motion")}
                  value={value.bg_motion}
                  onChange={(m) => onChange({ bg_motion: m })}
                  options={(["still", "slow", "lively"] as const).map((m) => ({ v: m, l: T(`settings.appearance.bg.motion.${m}` as I18nKey) }))}
                />
              </Row>
            )}
          </>
        )}
      </Card>
    </>
  );
}
