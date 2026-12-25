/** A sign-in code written in the app's dots, 5 by 7 a letter. The plain text
 *  under it is what is read out, selected and copied. */

/** columns of a letter, as bits from the top (the zero is slashed: O is not) */
const FONT: Record<string, string> = Object.fromEntries(
  "0:3E5149453E I:00417F4100 O:3E4141413E 1:00427F4000 2:4261514946 3:2141454B31 4:1814127F10 5:2745454539 6:3C4A494930 7:0171090503 8:3649494936 9:064949291E A:7E1111117E B:7F49494936 C:3E41414122 D:7F4141221C E:7F49494941 F:7F09090901 G:3E4149497A H:7F0808087F J:2040413F01 K:7F08142241 L:7F40404040 M:7F020C027F N:7F0408107F P:7F09090906 Q:3E4151215E R:7F09192946 S:4649494931 T:01017F0101 U:3F4040403F V:1F2040201F W:3F4038403F X:6314081463 Y:0708700807 Z:6151494543 -:0008080800"
    .split(" ")
    .map((s) => [s[0], s.slice(2)]),
);
const R = 0.4;
const at = (x: number, y: number) => `M${x + 0.5 - R} ${y + 0.5}a${R} ${R} 0 1 0 ${2 * R} 0a${R} ${R} 0 1 0 ${-2 * R} 0`;

/** null when a letter has no drawing (the text alone is shown then) */
export function dotPaths(code: string): { on: string; off: string; width: number } | null {
  let on = "";
  let off = "";
  let w = 0;
  for (const ch of code) {
    if (ch === "-") {
      for (let x = 0; x < 3; x++) on += at(w + x, 3);
      w += 5;
      continue;
    }
    const cols = FONT[ch];
    if (!cols) return null;
    for (let x = 0; x < 5; x++) {
      const bits = parseInt(cols.slice(x * 2, x * 2 + 2), 16);
      for (let y = 0; y < 7; y++) {
        if ((bits >> y) & 1) on += at(w + x, y);
        else off += at(w + x, y);
      }
    }
    w += 7;
  }
  return w ? { on, off, width: w - 2 } : null;
}

export function DotCode({ code }: { code: string }) {
  const p = dotPaths(code);
  // nine characters fill the window's width at 7px a dot; a longer code is smaller
  const px = p ? Math.min(7, 420 / p.width) : 0;
  return (
    <div>
      {p && (
        <svg aria-hidden viewBox={`0 0 ${p.width} 7`} width={p.width * px} height={7 * px} className="block fill-foreground">
          <path d={p.off} opacity={0.07} />
          <path d={p.on} />
        </svg>
      )}
      <code className={p ? "mt-2.5 block w-max select-all font-sans text-label tracking-[0.06em] text-muted-foreground" : "block w-max select-all font-mono text-display font-semibold tracking-[0.12em]"}>{code}</code>
    </div>
  );
}
