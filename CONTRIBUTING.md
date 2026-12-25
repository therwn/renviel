# Contributing to Renviel

Thanks for your interest. Renviel is in beta, and this guide covers how to
build it, check a change and send it.

## Before you start

Outside contributions are accepted only under a contributor license
agreement (CLA). Until the agreement is set up, pull requests from outside
the project can't be merged. Bug reports and ideas are welcome any time:
use GitHub issues, **Report a bug** in the app's profile menu or
https://renviel.com/contact. A security problem goes by email instead, as
[SECURITY.md](SECURITY.md) says.

For a larger change, write first and describe what you want to do, so no
work is wasted.

## Building

You need:

- macOS 13 or later, or 64-bit Windows 10 or 11 (Renviel doesn't support Linux)
- Node.js 22.12 or later
- Rust (stable), through https://rustup.rs
- git
- On macOS, Xcode's command line tools; on Windows, the Visual Studio C++
  build tools and WebView2

```bash
npm i
npx tauri dev
```

A build from source uses the same data folder (`~/.renviel`) and sign-ins as
an installed Renviel, so quit the installed one first. It doesn't take
updates: pull and build again. `npx tauri build` makes an installer without
signing it. A build you make yourself sends no anonymous usage counts.

The browser alone runs the interface against a mock backend:

```bash
npm run dev        # then open http://localhost:1420/?demo
```

## Checks

Run these before sending a change. All of them must pass.

```bash
npm test                                   # vitest
npm run build                              # typecheck + vite build
(cd src-tauri && cargo clippy --all-targets -- -D warnings)
(cd src-tauri && cargo test)
src-tauri/scripts/check-windows.sh         # Windows typecheck, runs on macOS
```

## Rules for a change

- Read `AGENTS.md` first: its rules, and an index of the `docs/agents/` files
  that record how each part works and why, including decisions that look odd
  until you know the reason.
- New code works on macOS and Windows. Don't call Unix-only tools from shared
  code; pick a per-OS branch instead.
- Add or update tests with the change.
- If the change makes renviel.com or docs.renviel.com untrue, say in the pull
  request which page: the site has its own repository and we change it with
  the release.
- Keep the app's tone: short, plain sentences, no em dashes.
- Never commit secrets, tokens or personal paths.

## License

By contributing you agree that your contribution is licensed under the
Apache License 2.0, as described in [LICENSE](LICENSE), and covered by the
contributor license agreement once it is in place.

The Renviel name, logo and icon are not covered by that license: see
[TRADEMARKS.md](TRADEMARKS.md) and [NOTICE](NOTICE).
