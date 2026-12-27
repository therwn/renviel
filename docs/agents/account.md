# Renviel account (auth)

Moved verbatim from `AGENTS.md` (Renviel account (auth)) on 2026-11-26; the index is in `AGENTS.md`.

## Renviel account (auth) — OPTIONAL since 2026-09-30

An account is OPTIONAL and unlocks nothing in the app; there is no guest mode
(2026-10-26).

- `src/lib/features.ts ACCOUNTS_ENABLED = true` (false = the suspended
  state: no sign-in, no Account page). The app opens straight into the
  workspace; the sign-in screen opens only when asked for (`App.tsx`:
  `LoginLayer` while `ACCOUNTS_ENABLED && loginOpen && !account`), from the
  sidebar's profile menu ("Sign in" under "Not signed in") or Settings →
  Renviel account. "Not now" or Esc closes it. Signing in closes it
  (`account-changed`). `lib/guest.ts`, `guest-ui.tsx`, every `App.allow()`
  gate, the account-count limit and the automations' `guest` skip reason
  are gone; `src/account.test.ts` keeps them gone (no source file names a
  guest gate, the layer renders only on `loginOpen`).
- **`LoginLayer` is a Radix Dialog layer on purpose**: it can open while a
  dialog is up, and a plain fixed overlay under an open Radix dialog is inert
  (pointer-events none) and loses typing to the dialog's focus trap. Settings
  is a page, not a dialog (2026-11-27), and closes when the person signs in or
  out from it.
- **Agreements (LoginScreen)**: TWO required checkboxes UNDER the sign-in
  methods (owner's layout, 2026-09-30) — the Terms of Use and the Privacy
  Policy. No method (email code, GitHub, Google) starts before both are
  ticked; trying first lights the block up in red (buttons aren't dead, the
  ticks are below the fold). The app sends `LEGAL_VERSION`
  (`src/lib/legal.ts`, a date) as `consent` on `/auth/*/start`; the worker
  (whose own LEGAL_VERSION the site's tests keep equal) refuses a
  sign-in without one (older builds are told to update), and stores it with the account: what was accepted, by version; deleting
  the account removes it. Bump both LEGAL_VERSIONs (and the pages' dates)
  only when the texts change in a way that needs a fresh acceptance — not for
  making them more general — because a bump makes the worker refuse builds
  that still send the older date until they update. The sign-in screen itself (owner's layout): the app icon, "Renviel" and the app's
  tagline (`welcome.tagline1`), email code, GitHub / Google (labels centred), the two
  ticks with no frame or heading, and "Not now" as plain text at 65%
  opacity (100% on hover) with nothing under it — no language switch (it follows
  Settings → Appearance, "system" by default).
- **Sign-in backdrop** (2026-09-30: a looping dot-matrix
  background): `LoginBackdrop.tsx`, painted by `LoginLayer` behind the form
  (`LoginScreen` has no background of its own). Three files: `lib/login-scene.ts`
  = the model (pure, no DOM: `buildScene(w, h, seed)`, `sampleScene(scene, t,
  frame)`), `lib/login-paint.ts` = the drawing (`bakeStill` once per size/theme,
  `paint` per frame; the lit dots stay a fill each: a lone full-turn arc is an
  ellipse to WebKit, cheap, and batching them by colour and alpha measured no
  gain on 2026-12-09), the component = lifecycle; `src/login-scene.test.ts`
  covers the model. **What it is (the owner's brief, after two rejected
  versions): a RANDOM dot-matrix animation — no icon, no logo, no picture, no
  story — at the app's dot scale** (28px pitch, 1px dots, foreground at 10%;
  the test keeps `PITCH`, `DOT_R` and the 10% there). **Welcome (the
  new-session screen) draws this same backdrop** since 2026-10-22 (owner: the
  first page's animation behind the new session too): its own drifting
  `.wl-grid` and pointer spotlight are gone, `<LoginBackdrop />` sits behind
  its card (the test checks both). Five interference waves
  (random direction and phase, whole cycles per loop) drift over the grid and
  light the dots where their sum crests — soft, ever-changing patches, in a hue
  from two slow wide waves where brightest (the app's spectral edge,
  `EdgeLight`: sky, violet, fuchsia, mint; deeper on the light theme) — and
  ~28% of the dots twinkle at their own random moments, 1–3 times a loop. Dots
  keep Welcome's scale: brightness carries the motion, a lit dot only grows to
  ~1.6px (what Welcome's pointer-lit dots are). A new random seed and start
  point on every opening, so no two launches look the same (`?scene=` dev
  freeze uses the default seed). **History, so it isn't repeated**: v1 (an
  orbit of ✦ stars with packets, blooms, halos, a comet) read as "a fish";
  v2 (clean ellipse, ✦ sparkles, rings) still read as an icon/logo. Don't bring
  back any designed motif — a ring, a star, a path, a mark — and no filled
  patches of light: on a dot grid they read as creatures or logos. **Loop
  rules**: everything is a function of u = t / `LOOP_S` (28 s, like Welcome's
  drift) built from continuous pieces; wave cycles per loop must be whole
  numbers or the loop gets a seam (the tests cross the wrap and check the light
  is the same on both sides, that a thirtieth of a second never jumps, and that
  some of the grid — never most of it — is lit at every moment, at several
  skies). No dice at frame time: the seeded `rng` builds the sky once per size
  and seed. A mask damps what sits behind the form (its column ±196px, ±286px
  tall, soft edge): effects to ~20%, the lattice to ~55%, so the text keeps its
  contrast (a test checks it) — keep those constants in step with the form
  (max-w-sm, ~500px tall). **Cost**: ~0.15 ms and ~800 dots a frame at
  1280×840 (≈1 ms and 7000 dots at 4K; the lattice is baked into one bitmap and
  blitted), ≤ 30 fps (`LOGIN_FPS`, ~60 until 2026-12-09), canvas and bake each ≤ ~8 MP (`MAX_PIXELS`, dpr ≤ 2),
  rebuilt at most every 100 ms while a window edge is dragged. It runs on
  `lib/frame-loop.ts`: it STOPS while `document.hidden` (tray / minimised —
  also a window fully covered by others: WebKit then stops painting it, so a
  screenshot of it shows an empty window), while another window is in front
  (`lib/window-front.ts`, since 2026-12-09) and while the canvas is off screen;
  its clock is the time in front, so it goes on where it stopped;
  holds one still frame (`STILL_T`) under `prefers-reduced-motion`, follows the
  theme through a MutationObserver on `<html class>`, and opens once with a
  centre-out CSS mask (`--lb-r`, dropped on `animationend`). No provider marks
  or names in it (trademarks, below). Dev: `vite` in a plain browser shows it;
  `?scene=<seconds>` freezes it at that moment (DEV only, compiled out).

**Anonymous usage counts** (replace accounts for "how many use it"):
`src-tauri/src/usage_ping.rs` POSTs `{v, os, first, day, month}` to
`<auth_base>/v1/ping` every 15 min while the app runs, in the builds release.sh makes
(`official_build`); a debug build or one made from source sends nothing (only
with `RENVIEL_USAGE_PING=1`). Nothing goes out before the first-run tour is
finished or skipped (`usage_ping::due`, `settings.onboarded`): the tour's first
step has one line about them with the privacy policy's link, in a build that is
counted. **There is no setting for them** (removed 2026-12-27): they are described in the
privacy policy and on the docs' Your data page, and what is sent and what those texts
say must stay the same. `usage_stats: false` is a choice from versions up to 0.0.73, which had
a switch: it is kept (Settings → Reset too, and an import never changes it, `IMPORT_NEVER`), and
that copy sends nothing. No id, IP address or user agent is
stored; the server only adds to counters. `INTERVAL` never gets shorter: every
ping costs the server a request and a write.
The time of the last ping stays in `usage-ping.json` (`at`, never sent): a
restart waits for the rest of the 15 minutes (`left`), so one app is not
counted as open twice.
`usage_ping::tests::pings_local_worker` (ignored) runs it against a local worker.

Conversations stay local; the account backend only handles identity +
the plan field.

- **Server**: `https://auth.renviel.com`, a repository of its own. What the app
  relies on: `GET /auth/github|google/start?challenge=<sha256(verifier)>&consent=<date>`
  ends in `renviel://auth?code=…` (a 2-minute one-time code; the session token
  never rides the deep link), `POST /auth/exchange {code, verifier}` mints the
  90-day session, `POST /auth/email/start` (with `lang`, the e-mail's language) + `/auth/email/verify` do the email
  code, `GET /me`, `POST /logout`, `GET /sessions`, `POST /logout/others`,
  `DELETE /me`.
- **App**: `account.json` under `~/.renviel/` stores profile metadata only —
  the bearer token lives in macOS Keychain / Windows Credential Manager via
  `keyring` (plaintext `token` field in older account.json files migrates on
  first read). Token never reaches the frontend — `AccountInfo` is the
  public view. `account_login` generates a PKCE verifier kept in
  `AppState.pending_login` (15 min); `handle_auth_url` ignores any
  `renviel://auth` link when no sign-in is pending, so a foreign link can't
  swap the account. Commands: `get_account`, `account_login(provider, consent)`,
  `account_email_start(email, consent)` (both check `consent_version`),
  `account_dev_login`
  (debug-only bypass button), `account_logout`, `account_refresh` (boot-time
  `/me` validation — 401 clears local auth: signed out), `account_sessions`
  / `account_revoke_others`, `account_delete`. **A refusal travels as a code**
  (`account_api.rs refusal`: status plus the words of `error` → `account:…`,
  shown by `lib/backend-codes.ts`); requests are made with
  `http_status_as_error(false)`, or ureq drops the body with the reason. A 401
  in the service's own words signs that account out here (`account_answer`);
  a proxy's page never does. A token the launch couldn't read from the
  keychain is looked for once more when the person does something (not by the
  launch check: the prompt would come straight back), outside the store's
  lock, and is never sent empty (`account_token`). With no item at all the
  account is signed out at launch (`Store::load`). Deep link via
  `tauri-plugin-deep-link` (`renviel` scheme in tauri.conf.json +
  `CFBundleURLTypes` in Info.plist for the dev bundle) — callback handled in
  `setup` via the `deep-link://new-url` event + argv scan (Windows cold
  start); a second launch forwards its argv to the running app
  (`tauri-plugin-single-instance` on Windows; on macOS `instance_gate.rs`,
  a socket in the account's own temp folder, since the plugin's fixed
  `/tmp` socket is shared by every account of the Mac: 2026-12-02;
  both ends check the other is this account, tested by asking for another
  uid, not with a real second account).
  Frontend reacts to `account-changed` / `account-error` events.
- **Dev override** (debug builds only — release ignores both, and a
  leftover `dev-bypass` token fails `/me` and signs out): `RENVIEL_AUTH_URL`
  points commands at a `wrangler dev` instance; `RENVIEL_DEV_ACCOUNT=1`
  bypasses login with a synthetic account. The `<repo>/tools` binary lookup
  is debug-only too (release would let anyone plant e.g. `C:\tools`).
