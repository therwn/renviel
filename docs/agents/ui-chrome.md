# UI gotchas: theme, chrome, surfaces, controls

Moved verbatim from `AGENTS.md` (Gotchas (learned the hard way)) on 2026-11-26; the index is in `AGENTS.md`.

- **Theme** is token-based: `index.html` has a pre-paint script reading
  `localStorage["renviel-theme"]` (fallback: settings.theme → "dark");
  `src/lib/theme.tsx` toggles `.dark` on `<html>` + `color-scheme`. Light/dark
  vars live in `src/styles.css` (`:root` + `.dark`). **The surfaces**: dark =
  chat `#101011` (rgb 16 16 17), every other surface (sidebar, panel, the
  ground behind the cards) `#0C0C0C` (12 12 12), card / popover 22 22 22
  (owner, 2026-11-27; 2026-11-14 it was chat 12 / sidebar 24 / panel 6, from
  2026-10-27 20 / 33 / 14 / 28). Sidebar and panel share a tone in dark only:
  the main card's frame keeps them apart, so the "two touching surfaces"
  tests skip the default dark. `--block` (`bg-block`) fills the Overview's
  blocks: light `#F8F8F8`, dark 24 24 25 (`paletteTokens`: 5% from bg to ink,
  the light sidebar for a custom light palette). The dark lines and quiet fills went up
  a step so they still show on the deeper base: border .065, input .08,
  sidebar-border .07, secondary / sidebar-accent .055, muted .035, accent .085
  (`DEFAULT_PALETTE.dark.line` = 0.065). Light swaps the order: chat white,
  sidebar `#F8F8F8` (rgb 248 248 248, owner 2026-11-27: every `244 246 255`
  went to 248 248 248, the ink of the dark theme too), panel 240 240 240. The light
  `--destructive` is `rgb(206 32 32)` so error text is ≥ 4.5:1 on white and the
  light panels (245 59 58 was 3.8:1). `appearance.ts DEFAULT_PALETTE` mirrors
  the dark and light values, and `appearance.test.ts` holds them equal. It also
  checks four more things: the dark base stays below the 2026-10-27 one, the
  panel sits under the chat with cards and the sidebar above it, every line or
  input lands ≥ 15 levels above the chat, and `--destructive` reads as text on
  every default surface. Three places copy the dark colours by hand: the
  site's hero window (`.win` `--a-bg` / `--a-side`, `.a-says`; checked by the
  site's tests), a visual's starting kit (`visuals.rs KIT`
  `--rv-bg` / `--rv-card`) and the terminal's fallback (`terminals.ts`
  `--panel`). The same test holds the last two equal to DEFAULT_PALETTE.dark, so
  change them together.
- **macOS overlay titlebar**: `titleBarStyle: "Overlay"` in tauri.conf.json —
  traffic lights overlay the top-left corner. The sidebar header uses
  `paddingLeft: calc(var(--tl-right) + 16px)`; any header that can reach
  x=0 while the sidebar is `collapsed` (`useSidebar().state`) must clear the
  lights AND App's FloatingChrome buttons: `var(--chrome-clear)` =
  `calc(var(--tl-right) + 90px)` since FloatingChrome holds only the
  sidebar toggle and search (2026-10-25; Usage and Settings moved to the
  sidebar's bottom, ⌘, opens Settings) (TopBar does it; the full-screen browser
  toolbar always). Windows ignores these keys →
  native titlebar; `traffic_lights` returns `[]` there and App.tsx zeroes
  `--tl-right` so no dead inset is reserved.
- **Type scale** (2026-11-26, owner's call): five sizes in
  styles.css `@theme` — `text-caption` 11 (counts, badges, small meta),
  `text-label` 12 (secondary text, control labels), `text-body` 13 (body,
  rows, menus), `text-title` 15, `text-display` 20 — and nothing under 11px.
  No arbitrary `text-[Npx]` and none of Tailwind's `text-xs…xl` in a
  component (`src/type-scale.test.ts`). Line heights are inherited as before.
  `cn` (lib/utils) extends tailwind-merge with the five names: without it
  `text-label` read as a colour and a later `text-warn` dropped it. Moving
  the old sizes: 9–11 → caption, 11.5–12 → label, 12.5–14 → body, 15–16 →
  title, 18–21 → display; `text-sm` (14) → body.
- **Status colours** (2026-11-26, owner's call): four tokens —
  `--ok`, `--warn`, `--destructive` (the "bad" one) and `--info` (new: sky,
  ≥ 4.5:1 on white) with `text-*` / `bg-*/NN` / `border-*` — never a raw
  Tailwind green, amber, red or blue in a component (`src/status-colours.test.ts`;
  255 were moved, the `dark:` twins dropped since a token already differs per
  theme). The island's violet holo stroke is decoration, not a status.
- **Control heights and targets** (2026-11-26, owner's call):
  three heights — 24 (`Button size="xs"`, a chip, a dense panel), 28
  (`sm`, `ICON_BTN`, the default control), 32 (`default` / `lg`, inputs,
  selects, input groups: a primary or form control). No `h-5`, `h-9`…`h-12`
  on a Button / Input / SelectTrigger / InputGroup (`src/control-heights.test.ts`;
  the command palette's search row is a search field, not counted). The
  settings switch is 40×24. Anything smaller to click gets 24×24: `HIT_24`
  (lib/chrome: a centred 24px `::after`) or `min-h-6` / `size-6`; the list of
  small targets is pinned in the test.
- **Corner radii** (2026-11-26, owner's call): the named steps
  only — `rounded-sm` 6, `-md` 8, `-lg` 10, `-xl` 14, `-2xl` 16, `-full`
  (`--radius` 10px in styles.css). No arbitrary `rounded-[Npx]`
  (`src/radius-scale.test.ts`); the exceptions are marks too small for a step
  (a 14px icon and the checkbox at 4px, heatmap cells and the tooltip arrow at
  2px, the tray's 3px bars), the app icon's `rounded-[22%]`, shadcn's inset
  input-group corner and `rounded-[inherit]`.
- **The window since 2026-11-26** (owner approved the
  draft after four rounds): the window has its
  own ground (`--ground`: `--panel` dark, `--sidebar` light; palettes set it).
  A strip on the ground holds the traffic lights (macOS), the list toggle and
  the back / forward arrows (`App.tsx WindowStrip`, the drag region;
  FloatingChrome went): `--topbar-h` tall on macOS; on Windows (owner,
  2026-11-27: no list toggle there before) it sits under the native title bar,
  `STRIP_PLAIN` (36px) tall, 8px in. The list toggle has one icon (PanelLeft) open or
  closed; `aria-expanded` says which. The arrows walk `lib/nav-history.ts`: a
  place = the session on screen (or none) + the page over it (Customize at its
  tab / view, the scheduled tasks; a comparison isn't one), 50 kept, a deleted
  session forgotten when an arrow reaches it; ⌘[ / ⌘] on macOS, Alt+← / → on
  Windows, the mouse's side buttons, never inside the code editor (its indent
  keys) or the terminal. On Mac layouts that type the brackets with ⌥
  (Turkish Q ⌥8 / ⌥9, German ⌥5 / ⌥6) ⌘⌥ + that key counts, and App's ⌥⌘digit
  quick actions leave it alone; the physical bracket keys count too where the
  layout puts a non-ASCII letter there (ğ ü), not a plain character (German
  "+", Dvorak "/") (`navStep`, 2026-12-10). Then the rail (56px, `Sidebar.tsx`
  `rail`, the same icons whatever the list does (owner, 2026-11-27): Home,
  Sessions with an orange dot while one
  waits, Scheduled tasks with its unread count, Customize · three accounts
  (`RAIL_ACCOUNTS`) then "+N" with every account and Add account, or Add
  account alone · at its foot Usage, Settings and the person, a `shrink-0`
  group that never scrolls away; the top scrolls instead). The list (208px,
  `listWidth`, dragged 180–420, `renviel-list-w`) and the main area share
  one rounded card (`data-card="main"`, 14px, `--background`); each right
  dock slot is a card of its own (`data-card="side"`), the 8px gap is the
  resize handle. Inside the cards `--topbar-h` is `CARD_BAR_H` (44): the
  list's header, the chat's bar and a dock's tabs line up, under a line;
  `TopBar` in a card (`InCard`) clears no lights and is no drag region. The
  chat's title has the session's menu (`Chat sessionMenu`, drawn by
  `SessionMenu.tsx`: rename, fork and export come from the chat, the rest
  from App; workspace.md "One session menu"). A session window keeps its old frame (TopBar, lights, no rail). The
  rest of this list describes the frame before; what it says about the
  lights and `--topbar-h` still holds for the strip and session windows.
- **What the web view does by itself is off** (2026-12-23, tried on Windows):
  F5, Ctrl+R and Refresh reloaded the UI (queued messages gone) and Ctrl+P
  printed it. `browserAcceleratorKeys: false` (tauri.conf.json, session windows,
  the tray; never the in-app browser's panes) and `lib/page-menu.ts`: the
  system's right-click menu opens only on a field, a picture or selected text.
  Windows' title bar follows Renviel's theme (`main::title_bar_theme`, the DWM
  attribute; `set_theme` would change what pages in the in-app browser see).
- **Window chrome — one top bar** (`components/TopBar.tsx`, `lib/chrome.ts`,
  `src/chrome.test.ts`): every row along the window's top edge — TopBar
  (chat / editor / MCP headers), the sidebar header under FloatingChrome, a
  dock slot at the top, the full-screen browser toolbar — is
  `h-(--topbar-h)` and centres its items on the traffic lights. App reads
  the lights' frames (window POINTS → divided by the webview zoom, else
  they drift at any Settings → Zoom but 100%) and sets `--topbar-h =
  2·cy + 1` (the row's 1px bottom border counts: items centre at (h−1)/2;
  macOS 26 = 23.5px → 48px); FloatingChrome sits at `(h−1)/2 − 14px`.
  Windows = 45px (`TOPBAR_PLAIN`: a 28px button lands on a whole px).
  Before: h-11 headers 1.5px off the lights, 32px dock tab rows 7.5px off,
  the sidebar header 41.5px tall. Never size a top row yourself; a test
  fails on `<header data-tauri-drag-region` outside TopBar or
  `var(--tl-cy)` in a component. Buttons: icon-only in top bars and
  toolbars = `ICON_BTN` (28px, 16px icon); in 32px panel headers =
  `ICON_BTN_SM` (24px, 14px); text+icon controls = h-7 with a 14px icon —
  not shadcn `size="icon-sm"` (32px, round) in the chrome. Rows that sit
  side by side share a height (the explorer header = the tab strip's h-9).
  Dialogs keep `--dialog-clear` above and below them (styles.css: below the
  lights, `--tl-cy` + 16px; 16px on Windows, set with the lights): the base
  `DialogContent` is at most `100vh − 2 × --dialog-clear` and scrolls, and
  Settings sizes itself by it (at 900 × 600 its corner sat under the lights).
- **Surfaces**: `--sidebar` is the app sidebar's alone; `--background` = chat,
  code, docks and floating panels (2026-12-24: a dock's
  second, darker card inside its card read as a hole); `--panel` (`bg-panel`) =
  the editor's explorer / tab strip / status bar. Anything that can touch the
  sidebar must not share its tone — the explorer wore `bg-sidebar` and,
  with no line between them, merged into the sidebar (so would a bottom
  dock). The sidebar's right edge has a line (owner, 2026-10-25: tone
  alone didn't part it from the chat; `ui/sidebar.tsx` had
  `group-data-[side=left]:border-none`, which beat the `border-r` Sidebar.tsx
  passes, and is `border-r` now). `chrome.test.ts` checks `--panel`
  is ≥8 levels from `--sidebar` and ≥4 from `--background` in both themes
  and that only Sidebar / ui/sidebar / SettingsModal's nav use
  `bg-sidebar`. Vitest serves `styles.css?raw` only because vite.config's
  `test.css.include` names it (any other CSS import is an empty module).
- **The main window opens maximized** (owner, 2026-12-01): `tauri.conf.json` `maximized: true` on every launch —
  the screen's whole working area, not macOS full screen (that would hide the
  menu bar and the notch island); `sidebar-sections.test.ts` checks it.
- **A launch comes up whole** (owner, 2026-12-08: things flashed on screen
  while it opened). The main window is
  `visible: false` in tauri.conf.json: shown at once it drew the webview's
  white (WebView2; a light Mac), opened at 1280×840 and zoomed to full size,
  sat empty while the App chunk parsed, then popped the UI, then Welcome
  flashed before the start view and the zoom, language and top bar moved.
  Now it is maximized while hidden (macOS: tao zooms it as it is created;
  Windows: tao only maximizes on show, so `hidden_maximize::prepare` gives
  the hidden window the maximized frame and `restore_normal` puts the
  1280×840 restore size back after the show), `setup` paints it the saved
  theme's `--ground` (`paint_grounds`, again on a theme change and on the
  OS's change under "system", session windows too), and App asks
  `main_ready` once settings, accounts and sessions are read and the zoom,
  the traffic lights and (Windows) Inter have landed (`lib/first-show.ts`,
  each wait capped at 400 ms). Every other reveal (Dock, tray, second
  launch, deep link) counts as the first show; Rust shows it after 3 s
  whatever happens, the error screen at once. Never gate it on
  `requestAnimationFrame` (a hidden window may not run one; What's new opens
  from one, so it animates in over the shown app). The main card shows
  nothing until those reads are in (no Welcome for a signed-in person;
  StartView seeds its folder from real data). A window's first frame takes
  the last saved zoom, density and language (`renviel-boot`,
  `lib/boot-look.ts`) and top-bar geometry at zoom 1 (`renviel-lights`,
  `rememberLights`), both read by index.html before paint. Session and visual
  windows are built hidden in the page colour and shown on
  `PageLoadEvent::Finished` (1.5 s fallback). A background picture fades in
  when it comes up with the window (`data-enter`, not on a later remount),
  and so does the first-run tour. `src/startup-smooth.test.ts`. Only the real
  windows can show the first frame: check a cold launch and an update on
  both OSes by eye.
- **Dialogs, menus, popovers, selects, sheets and tooltips come and go**
  (owner, 2026-12-08). Their shadcn classes
  (`animate-in`, `fade-in-0`, `zoom-in-95`, `slide-in-from-top-2`, the
  `data-[state=closed]` exits) come from tw-animate-css, which the app never
  had: all of them opened and closed in one frame. styles.css defines the
  ones in use as `@utility` (same names; 150 ms unless `duration-*` /
  `ease-*`; the values are `@property … inherits: false`, so a menu inside a
  dialog doesn't take its zoom; an exit holds its last frame until Radix
  unmounts it). A class from that family that styles.css lacks fails
  `src/enter-exit.test.ts`: define it there, don't add the package. A dialog
  opened while another's dimmer goes in the same frame takes `dim-at-once`
  (What's new → All notes), so the window never brightens between them.
  A closing layer stays mounted ~150 ms (`data-state="closed"`), so: it takes
  no click (`animate-out` has `pointer-events: none`); "is a dialog / menu
  open?" skips it (`lib/layers.ts` `isClosing` / `dialogOpen`, BrowserView's
  Esc, `highLayerOpen`); the ui/ menus, popovers and dialogs keep focus an
  item moved elsewhere (`closeFocus`, else Radix gave it back to the trigger
  after the fade); content drawn from the value that closes it uses
  `useLast` (`lib/use-last.ts`: the ask dialogs, the visual dialogs, the
  subagent sheet, the editor's name dialog); and a lookup by selector must
  be scoped to its own instance (the model picker's `panelRef`: in split
  panes it focused the other pane's closing panel). An entrance ends with no
  fill (`backwards`: a held transform blurs text in WebKit).
- **One height per row** (owner, 2026-12-01: "Sizinkiler / Keşfet" stood
  34 px beside 28 px chips): controls side by side share a height from the
  scale (24 dense, 28 default, 32 form / toolbar). `Segmented` counts its
  frame: md is 32 in all, sm 28; Customize's toolbar (view, CLI chips,
  search) is 32; the Usage page's filter and order are 32; the composer's row
  (+, mode, account and model, dictation, queue, send / stop) is 28
  (`InputGroupButton size="icon"`); the session tabs and the + beside them
  are 28; the Tasks panel's head is 24. Measured in the `?demo` mock with a
  script over every flex row (controls on the same line); `heights.test.ts`.
- **Concentric corners** (owner, 2026-12-01; `src/concentric.test.ts`): a
  box that sits in a rounded box's corner takes the outer radius less the
  outer border and the gap (outer 16, gap 4 → 12), on the radius steps
  (`radius-scale.test.ts`; within 1 px when no step fits). Where the gap is
  about the outer radius or more, or the box flows in a scroll area, the rule
  says nothing. Applied: the update card and the What's new line (14 px main
  card, 4 px slot → `rounded-lg`); the message box
  (`rounded-3xl` frame, 1 px stroke, 8 px gap → its round 28 px buttons; chat
  and start view, `ComposerFrame.tsx`); the browser's page (a native
  view that no corner clips: 6 px inside its card, `BrowserView.tsx`); the active session tab's close button
  (`pr-1` in the 10 px tab → its `rounded-sm` fits); the person's message
  bubble (`rounded-xl`, flush in the 14 px message row). Measured in the
  `?demo` mock with a script over every rounded pair, both themes. Left as
  they are: an agent's avatar in its message row (the avatar's own shape),
  icon buttons whose gap is about their box's radius, pills.
- **Fonts** (owner, 2026-11-27): one font everywhere, Inter 4, bundled
  (`src/assets/fonts/inter.woff2`: Latin + Latin Extended + the symbols the
  app shows, optical size pinned to 14, 140 KB; `scripts/build-fonts.sh`
  rebuilds it from google/fonts, OFL-1.1 with no Reserved Font Name, its
  licence in `Inter-OFL.txt` and in the open-source notices). `--font-sans`
  in styles.css `@theme`: Windows = Inter, then Segoe UI Variable / Segoe
  UI; macOS (`:root[data-os="mac"]`, set before paint in index.html) = the
  system font (SF) first, Inter after it. Code stays on the system monospace
  fonts (SF Mono, Cascadia Mono, Consolas). A visual's iframe gets the
  family names (`--rv-font`) but not the file, so on Windows its text is
  Segoe UI. The site: Geist for headings (`h1`–`h4`, `.hero-title`,
  `.ct-h1`), Inter for the rest, both written by `scripts/build-fonts.sh`
  (which hands them to the site's own `scripts/site-fonts.py`).
  `src/fonts.test.ts` and the site's tests hold all of it.
- **Icons need OPAQUE colors**: an SVG icon's strokes are painted one by
  one, so a translucent `color` doubles up where lines cross (bright dots on
  the globe, crosshairs…). Text/icon tokens (`--foreground`,
  `--muted-foreground`, `*-foreground`) are therefore opaque values
  pre-blended over `--background` (styles.css); to dim an icon use
  `opacity-NN` on the svg (composited once), never `text-x/NN`.
  Dividers inside a dialog or a sheet (border-t / -b / -y, divide-y rows,
  Separator, hr) are about half as loud (0.045 light, 0.035 dark; owner,
  2026-11-27: everything inside looked cut up); boxes, inputs and the
  dialog's own frame keep `--border`. `--color-border` is set again with it,
  as it is resolved at :root.
  Their stroke is 1.5, not Lucide's 2 (owner, 2026-11-27: heavy next to
  13px text at 16px):
  `ICON_STROKE` (lib/icon-stroke.ts) goes to `LucideProvider` at every
  window's root in main.tsx (and the island preview); an icon's own
  `strokeWidth` (the small ticks at 3) still wins. The site's icons are drawn at 1.5 too. `icon-stroke.test.ts`.
- **The sidebar's bottom is the person** (since 2026-11-26 the rail's foot:
  Usage, Settings, then `ProfileMenu compact`, the face alone, its menu
  opening to the right) (2026-10-25, owner):
  a line above it, then `Sidebar.tsx ProfileMenu` — the account's
  avatar (the sign-in's picture, `referrerPolicy=no-referrer`, else the
  initial; a person icon when nobody is signed in), its name (else the email
  before the @; "Not signed in" without an account),
  a paid plan, a chevron — and the Usage and Settings icons beside it (they
  left the chrome by the traffic lights). The name opens a menu: the email
  (or "An account is optional"), Settings (⌘, — a new shortcut), Usage,
  Language (System / English / Türkçe, saved at once; not offered for now, settings.md "English only for now"), Get help (the site's
  FAQ), Report a bug, What's new (the releases page), Learn more (website,
  privacy, terms), then Sign out (asked first) or Sign in. Nothing while the
  account loads. `casing-and-footer.test.ts` keeps it.
- **Readable on both themes, reachable by keyboard** (2026-10-22;
  keep these when adding UI): a face's name is in the text
  colour (its own colour was 1.4–3:1 on white cards; gone since 2026-12-22,
  chat.md **Quiet cards**); status text is `--warn` / `--ok` (light `rgb(166 66 6)` /
  `rgb(0 112 58)`, `appearance.test.ts` holds both ≥ 4.5:1 on every surface of
  every palette) or `text-{amber,emerald,sky}-700 dark:text-…-500`, never a bare
  `-500` on the light theme; text on `bg-ring` is `text-background`; a
  space's colour tints its name toward `--foreground` (`color-mix`, 55%); the
  terminal sets xterm's `minimumContrastRatio: 4.5` (its own ANSI white and
  bright colours vanished on the light panel); "pick one of a few" is
  `components/Segmented.tsx` (radiogroup, the chosen option is the Tab stop,
  arrows move it; five hand-made copies differed in radius, height and look);
  the theme tiles draw the chosen palette and accent (`ThemeMock`); hover-only
  row actions (⋯ menus, the provider header's "add account") also show on
  keyboard focus — `group-has-[:focus-visible]`, never `group-focus-within`
  (2026-10-25: a clicked row keeps focus, so its ⋯ stayed up after the pointer
  left; `primitives.test.ts` refuses `focus-within:`) — and no button sits
  inside another; editor tabs take
  ← → / Enter; a dock's other tabs shrink and end in "…" (the shown one keeps
  its name); fields focus with a firmer neutral border and a faint halo
  (`border-foreground/30`, `ring-foreground/[0.07]`), never the accent ring a
  click left on every input (owner 2026-10-22); the dialog close button and
  ⌘K's title are translated; the tray
  sets `<html lang>` ("LİMİTLER"); `useIsMobile` is always false (125% zoom of
  a 900 pt window turned the sidebar into a phone drawer under the lights).
- **The app draws its own controls** (2026-10-22: the browser's own looked
  crude): no browser checkbox / radio — `components/ui/checkbox.tsx`
  `Checkbox` / `Radio` draw a real `<input>` with `appearance: none` (labels,
  forms, keys and screen readers work as before; `className` only places it);
  no system alert for a yes / no question — `confirmDialog` (api.ts) goes to
  `ConfirmHost` (mounted in main.tsx for the main and session windows: a Radix
  Dialog at `Z_CONFIRM`, above Settings, the tour and sign-in, one question at
  a time, the yes button focused like the alert's default one, Esc / outside =
  no; every caller says what yes does, `{ yes: "delete" }`, and the button
  reads that, `lib/confirm-words.ts`, 2026-12-22: "Cancel / Continue" under
  "Discard them?" left open which one discards; a test finds a call without it) and only falls back to the tauri `ask` alert where no host is mounted;
  no browser tooltip for a `title` — `TitleTips` (main.tsx, every window but
  the island) moves a hovered element's `title` to `data-title` and draws a
  tip in the app's look (450 ms, at once within 600 ms of the last one),
  putting the title back on leave, press, key, wheel, scroll or blur — before
  any click handler, so React keeps its own value; meanwhile `title` is left
  empty, not removed, so a title React changes or drops under the pointer is
  seen: the tip goes and the old words never come back; a tip that only repeats a
  label shown in full is skipped (`repeatsLabel`); keyboard and screen-reader
  use never touch the attribute. A Settings row's control is as wide as
  what it shows (`SettingsParts Row`: no fixed column; 2026-10-27, owner: a
  14rem column stretched "Check now" and "Stable"); only text fields pass
  `field` and keep `w-56`. Toasts are the app's card too (2026-10-27,
  owner: sonner's `richColors` red fill + stroke read as a system alert):
  `ui/sonner.tsx` renders sonner `unstyled` with `.rv-toast*` classes
  (styles.css: `--popover` surface, border, 14px radius, the tone on the icon
  only, the action a filled pill); `richColors` is gone from App and
  SessionWindow. A toast is as wide as what it says (`width: max-content`, up to
  sonner's width, pinned to the toaster's side), stands over a message box that
  reaches its corner, so Send stays free (`composerLift`, 2026-12-22), and its icon, text and button
  share one centre line (owner, 2026-10-27: "0.0.8 is out" sat high, far from
  its Install button). Two Settings cards never stand back to back (their
  corners touched): rows of one topic share one `Card`. Number fields have no spin arrows and the
  time field's clock icon is quiet (styles.css). The limit card's list is a
  filled pill like the button beside it: an outlined control next to a filled
  one reads as shorter at the same 32px. `src/primitives.test.ts` keeps all of
  it. Verified in Chromium (Playwright) and WKWebView (a Swift harness): the
  sign-in ticks and their error ring, a question card's radios in both themes,
  a tip, the confirm over Settings (Esc closed only the confirm).
- **Never centre a box of text with a -50% translate** (2026-10-25: every
  dialog, "New session" and Scheduled tasks among them, read blurred): a box's
  size is fractional more often than not (19.5px lines, text widths), so
  `top-1/2 -translate-y-1/2` / `translate-x-[-50%]` puts its text between
  device pixels and WebKit draws it blurred. Measured in a WKWebView (a Swift
  harness capturing the real window with `screencapture -l`): a 301.5×211.3
  box centred by translate had 1.34 mid-tone pixels per bright one in its
  text, the same box centred by `inset-0 m-auto` 0.56 (sharp); whole-number
  sizes showed no difference on a Retina screen, which is why it hid. Layout
  offsets are snapped, translates aren't. So: `ui/dialog.tsx` is `fixed
  inset-0 m-auto h-fit` (what a native `<dialog>` does; Settings' own height
  still wins through tailwind-merge), the message rail is `inset-y-0 my-auto
  h-fit` and its preview card sits in a flex row, the Beta tab in a fixed flex
  column, "Jump to latest" is `inset-x-0 mx-auto w-fit`. **And pack the
  rows** (2026-10-26, seen in the real window): WebKit resolves `h-fit` with
  `inset-0` to the full height while a grid stretches its rows (a WKWebView
  probe: 520px for 86px of content; Chromium gives 86), so every dialog
  stood as tall as the window allowed. `ui/dialog.tsx` adds `content-start`;
  a dialog with a height of its own (Settings) takes `content-stretch`. An icon in a field
  may keep `-translate-y-1/2` (no text). `primitives.test.ts` pins these.
- **Tailwind v4 border colors**: `@theme inline` does NOT emit `--color-*`
  vars when the value is a `var()` reference — use plain `@theme`. Also v4's
  preflight leaves `border-color` at `currentColor` (bright text color!) —
  plain `border` utilities get NO color. Fixed via
  `@layer base { *,::before,::after { border-color: var(--border) } }` in
  styles.css. Verified: dark border = rgba(255,255,255,.055), not .9 white.
- **No blue progress** (owner, 2026-11-30): progress fills, wait rings,
  running spinners and "running" pills use the text colour (`bg-foreground`,
  `text-foreground`, `bg-foreground/10`), never `--ring`; in visuals a meter,
  a gauge and a bullet short of its target fill with `--rv-fg`. Blue stays for
  focus rings, links and checks. `src/blue-progress.test.ts` checks the
  components.
- **Focus rings only while walking with Tab** (owner, 2026-11-30; `lib/focus-mode.ts`,
  `src/focus-mode.test.ts`): `:focus-visible` alone drew rings after any
  typing (a menu, dialog or field the app focused right after a keystroke) and
  on every clicked text field. Tab / Shift-Tab puts `data-kbd` on `<html>`, a
  pointer press takes it off; without it styles.css drops outlines and
  Tailwind's ring shadow on `:focus`, and focus borders are written
  `kbd:focus-visible:border-…` (`@custom-variant kbd`). Rings stay for
  keyboard users, so "reachable by keyboard" still holds; write new focus
  borders with `kbd:`. A chosen item (`aria-checked` / `aria-selected` /
  `aria-pressed` true) is left out of that rule: on a picture tile or a
  swatch the ring means "selected", and the click that chose it leaves focus
  there (2026-12-07).
- **Menus hug what they hold** (owner, 2026-11-30): a `DropdownMenuContent` / `SubContent` never has a fixed `w-NN`,
  only `w-max max-w-NN` (the old width as the limit; the base keeps
  `min-w-[11rem]`); the menus on a Popover (SplitButton, ComposerMenu) do the
  same; a rail flyout's `width` is its `maxWidth` over `w-max min-w-[200px]`.
  Panels with a search field or a form (plugin directory, diff review, context
  ring, goal loop) keep their width. `src/my-avatar.test.ts` checks the menus.
