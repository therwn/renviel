# Trademarks, licences and who is named

Moved verbatim from `AGENTS.md` (Gotchas (learned the hard way)) on 2026-11-26; the index is in `AGENTS.md`.

- **Trademarks & licenses**: the logos show which CLIs Renviel works with;
  keep every mark unmodified (no recolor/crop),
  never more prominent than Renviel's own brand, never in Renviel's name,
  icon or taglines, and never "partnered / powered by / official". Names in
  copy say what Renviel works with ("works with Codex CLI, Claude Code…").
  **Kiro's mark** (2026-10-01; it was a letter in a box until the owner
  noticed): was the vendor's own `kiro.dev/icon.svg` (a #9046FF tile, a white
  ghost, two black eyes; the file's luminance mask is the ghost's own
  bounding box — it clips at most 0.12 of 1200 units — so it is left out and
  no id can collide between copies). It lived in `Sidebar.tsx` (`KIRO_*`
  constants) and the site's `logos.ts`; `site.test.ts` checked the paths were
  the same (Kiro's mark is AWS's). Removed with Kiro,
  2026-11-26.
  Settings → About → Legal and the site footer
  carry the independence + trademark-owner line (no ™/®). Open-source
  notices: `scripts/notices.ts` (vite plugin) writes
  `dist/THIRD_PARTY_NOTICES.txt` on every build from rollup's module graph
  (+ tailwindcss) and `cargo metadata` for the three release targets
  (normal edges only), deduped license texts, MPL source note, plus
  `scripts/webview2-sdk-license.txt` (Microsoft's WebView2 loader is linked
  statically into the Windows exe and its BSD-style license asks binaries to
  reproduce it) and Inter's OFL (`src/assets/fonts/Inter-OFL.txt`, the
  bundled UI font, 2026-11-27) and shadcn/ui's MIT text
  (`scripts/shadcn-ui-license.txt`: `src/components/ui` started from its
  source, which no package graph shows, 2026-12-23). An MIT-only or BSD-only
  package that ships no license file has its upstream text in
  `scripts/licenses/` (`scripts/upstream-licenses.ts`), and one without an entry
  stops the build; a release build fails if cargo metadata fails. About →
  "Open-source licenses" (the terms page points at that place — keep its
  name and location) shows only a SHORT notice (`settings.about.licensesBody`:
  each component is its authors' and used under its own license, provided as
  is; notices ship inside the app) and "Save the full list…" writes the
  embedded file to a chosen path (`OpenSourceLicenses`: `pickSavePath` +
  `writeFile`, like the session export) — the ~800 kB list is never laid
  out in the page (owner's call, 2026-09-30). The file stays generated and
  embedded on every build: that is what the licenses' "reproduce the notice
  with the binary" terms rest on. NSIS output needs no notice (zlib).
  **Who is named**: neither the site nor the app names a person or a
  country: the publisher is just "Renviel".
