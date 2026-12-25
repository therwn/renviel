// Your own picture as a background (Settings → Appearance → Backgrounds, owner
// 2026-12-07). The person picks a file in the open dialog; appearance.rs
// `background_image_read` hands back its bytes as a data URL only if they ARE
// a PNG / JPEG / GIF / WebP of at most 20 MB. Here it is shrunk at once to a
// small JPEG (at most `BG_IMAGE_SIDE` px a side, at most `BG_IMAGE_MAX_CHARS`
// characters) that is kept in the settings: it survives a restart, no path is
// ever loaded again, and it goes nowhere (img-src allows data:, nothing else
// is needed). The backdrop turns it into samples once per picture
// (`loadImageSample`), and dot-pictures.ts `imagePicture` looks them up.

import { api } from "../api";
import { BG_IMAGE_MAX_CHARS, isStoredBgImage } from "./appearance";
import { sampleImage, type ImageSample } from "./dot-pictures";

/** the stored copy's longest side, px. A dot grid over a large window can be
 *  finer (a 2560 px window at a 5 px pitch has 512 columns): imagePicture then
 *  blends between the copy's pixels (`sampleAt`), so it shows soft, not as
 *  blocks, and the copy stays small enough to keep in the settings. */
export const BG_IMAGE_SIDE = 192;
/** what the open dialog offers */
export const BG_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];

export type IntakeError = "too-big" | "not-image" | "unreadable";

/** A picture `w`×`h` scaled to fit `max` on its longest side (never up). */
export function fitSide(w: number, h: number, max: number): [number, number] {
  if (!(w > 0 && h > 0)) return [0, 0];
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** The first encoding that is a valid stored picture: smaller sides and lower
 *  qualities in turn, so even a busy photo fits `BG_IMAGE_MAX_CHARS`. */
export function smallestFitting(encode: (side: number, quality: number) => string): string | null {
  for (const side of [BG_IMAGE_SIDE, 144, 96]) {
    for (const q of [0.85, 0.7, 0.55]) {
      const url = encode(side, q);
      if (url.length <= BG_IMAGE_MAX_CHARS && isStoredBgImage(url)) return url;
    }
  }
  return null;
}

/** What went wrong, from appearance.rs's answer or anything else. */
export function intakeError(e: unknown): IntakeError {
  const s = String(e);
  return s.includes("too-big") ? "too-big" : s.includes("not-image") ? "not-image" : "unreadable";
}

function decode(url: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("not-image"));
    img.src = url;
  });
}

/** The picture at `path` as the small data URL the settings keep. Throws an
 *  `IntakeError`'s text. */
export async function intakeBackgroundImage(path: string): Promise<string> {
  const raw = await api.backgroundImageRead(path);
  const img = await decode(raw);
  if (!img.naturalWidth || !img.naturalHeight) throw new Error("not-image");
  const cv = document.createElement("canvas");
  const c = cv.getContext("2d");
  if (!c) throw new Error("unreadable");
  const url = smallestFitting((side, q) => {
    const [w, h] = fitSide(img.naturalWidth, img.naturalHeight, side);
    cv.width = w;
    cv.height = h;
    // a transparent part is unlit: black under it (JPEG has no alpha)
    c.fillStyle = "#000";
    c.fillRect(0, 0, w, h);
    c.imageSmoothingQuality = "high";
    c.drawImage(img, 0, 0, w, h);
    return cv.toDataURL("image/jpeg", q);
  });
  if (!url) throw new Error("too-big");
  return url;
}

/** the last picture's samples: one picture at a time is shown */
let cached: { url: string; sample: Promise<ImageSample | null> } | null = null;

/** A stored picture's samples, made once (not per frame, not per resize). */
export function loadImageSample(url: string): Promise<ImageSample | null> {
  if (!isStoredBgImage(url)) return Promise.resolve(null);
  if (cached?.url === url) return cached.sample;
  const sample = decode(url).then(
    (img) => {
      const cv = document.createElement("canvas");
      cv.width = img.naturalWidth;
      cv.height = img.naturalHeight;
      const c = cv.getContext("2d", { willReadFrequently: true });
      if (!c || !cv.width || !cv.height) return null;
      c.drawImage(img, 0, 0);
      return sampleImage(c.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height);
    },
    () => null
  );
  cached = { url, sample };
  return sample;
}
