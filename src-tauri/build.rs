fn main() {
    // release.sh stamps every build of a release with one time: the updater
    // compares it with the feed's `pub_date`, so a rebuilt 1.0.0 still
    // reaches installed 1.0.0 copies while the version stays put (see
    // main::update_is_newer). Local builds get 0 = only a higher version
    // counts as an update.
    println!("cargo:rerun-if-env-changed=RENVIEL_BUILD_TS");
    let ts = std::env::var("RENVIEL_BUILD_TS")
        .ok()
        .filter(|s| s.parse::<i64>().is_ok())
        .unwrap_or_else(|| "0".into());
    println!("cargo:rustc-env=RENVIEL_BUILD_TS={ts}");
    tauri_build::build()
}
