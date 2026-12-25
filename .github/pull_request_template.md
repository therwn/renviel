<!-- Pull requests from outside the project wait for the contributor license
agreement and can't be merged until it is in place (CONTRIBUTING.md). A bug
report or an idea is welcome as an issue any time. -->

## What changes

## How it was checked

- [ ] `npm test` and `npm run build`
- [ ] `cargo clippy --all-targets -- -D warnings` and `cargo test` (in `src-tauri`)
- [ ] `src-tauri/scripts/check-windows.sh`, if Rust changed
- [ ] renviel.com and docs.renviel.com still tell the truth, or the page to change is named here
