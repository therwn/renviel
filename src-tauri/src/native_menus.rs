//! The menus the OS draws for Renviel, in the UI's language: the menu-bar /
//! tray icon's right-click menu (Show / Quit) and, on macOS, the app's menu
//! bar (Windows has none). Built at launch with the stored language
//! ("system" is resolved by the window, so it starts English) and rebuilt
//! when the main window says which language it shows (`set_menu_language`,
//! App.tsx).
//!
//! The macOS menu bar is Tauri's default one with its words translated: the
//! same predefined items (their key equivalents and selectors are the
//! system's), so ⌘C / ⌘V / ⌘Z in a text field, ⌘W, ⌘M and ⌘Q work as before.
//! Its own items are Settings…, and the documentation and the report form
//! under Help (main.rs `on_app_menu`).
//!
//! The items AppKit adds by itself (Writing Tools, AutoFill, Start Dictation,
//! Emoji & Symbols, Minimize All, Fill, Center, Quit and Keep Windows…) speak
//! the bundle's language: Info.plist lists the ones offered (`en` for now)
//! in `CFBundleLocalizations`, and `pin_appkit_language` puts a chosen language
//! in the app's own `AppleLanguages` default (none for "system", so the
//! Mac's own order decides). AppKit reads it at launch: a change shows from
//! the next start.

use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Runtime};

/// The tray icon's id (`TrayIconBuilder::with_id`), for relabelling its menu.
pub const TRAY_ID: &str = "main";

/// Whether a language can be chosen (src/i18n.ts LANG_CHOICE, the same switch):
/// off, the menus are English whatever is stored.
pub const LANG_CHOICE: bool = false;

/// The stored setting as the menus may use it at launch, before the window
/// says which language it shows.
pub fn offered(setting: &str) -> &str {
    if LANG_CHOICE {
        setting
    } else {
        "en"
    }
}

/// The language the menus show now ("en" | "tr").
static SHOWN: Mutex<String> = Mutex::new(String::new());

/// "tr" for Turkish, "en" for anything else (a stored "system" included).
pub fn lang_of(setting: &str) -> &'static str {
    if setting.trim().eq_ignore_ascii_case("tr") {
        "tr"
    } else {
        "en"
    }
}

/// The language AppKit should use for its own items, from the stored
/// setting: `Some` for a chosen one, `None` for "system" (and anything else).
#[cfg(any(target_os = "macos", test))]
pub fn appkit_language(setting: &str) -> Option<&'static str> {
    match setting.trim().to_ascii_lowercase().as_str() {
        "tr" => Some("tr"),
        "en" => Some("en"),
        _ => None,
    }
}

/// Write (or, for "system", clear) the app's own `AppleLanguages` default,
/// so AppKit's items are in the UI's language from the next launch; called
/// at startup before AppKit starts, and again when the language changes.
#[cfg(target_os = "macos")]
pub fn pin_appkit_language(setting: &str) {
    use objc2_foundation::{NSArray, NSString, NSUserDefaults};
    let key = NSString::from_str("AppleLanguages");
    let defaults = NSUserDefaults::standardUserDefaults();
    let chosen = if LANG_CHOICE { appkit_language(setting) } else { None };
    match chosen {
        Some(lang) => {
            let list = NSArray::from_retained_slice(&[NSString::from_str(lang)]);
            // SAFETY: an NSArray of NSStrings is a property-list value, the
            // type AppleLanguages holds
            unsafe { defaults.setObject_forKey(Some(&list), &key) };
        }
        None => defaults.removeObjectForKey(&key),
    }
}

/// The words of both menus in one language.
#[derive(Debug, PartialEq)]
pub struct Words {
    pub show: &'static str,
    pub quit: &'static str,
    pub about: &'static str,
    pub settings: &'static str,
    pub services: &'static str,
    pub hide: &'static str,
    pub hide_others: &'static str,
    pub file: &'static str,
    pub close_window: &'static str,
    pub edit: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view: &'static str,
    pub fullscreen: &'static str,
    pub window: &'static str,
    pub minimize: &'static str,
    pub zoom: &'static str,
    pub help: &'static str,
    pub docs: &'static str,
    pub report: &'static str,
}

pub fn words(lang: &str) -> Words {
    if lang_of(lang) == "tr" {
        Words {
            show: "Renviel'i Göster",
            quit: "Renviel'den Çık",
            about: "Renviel Hakkında",
            settings: "Ayarlar…",
            services: "Servisler",
            hide: "Renviel'i Gizle",
            hide_others: "Diğerlerini Gizle",
            file: "Dosya",
            close_window: "Pencereyi Kapat",
            edit: "Düzen",
            undo: "Geri Al",
            redo: "Yinele",
            cut: "Kes",
            copy: "Kopyala",
            paste: "Yapıştır",
            select_all: "Tümünü Seç",
            view: "Görünüm",
            fullscreen: "Tam Ekran",
            window: "Pencere",
            minimize: "Küçült",
            zoom: "Büyüt",
            help: "Yardım",
            docs: "Renviel Belgeleri",
            report: "Sorun Bildir…",
        }
    } else {
        Words {
            show: "Show Renviel",
            quit: "Quit Renviel",
            about: "About Renviel",
            settings: "Settings…",
            services: "Services",
            hide: "Hide Renviel",
            hide_others: "Hide Others",
            file: "File",
            close_window: "Close Window",
            edit: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            view: "View",
            fullscreen: "Toggle Full Screen",
            window: "Window",
            minimize: "Minimize",
            zoom: "Zoom",
            help: "Help",
            docs: "Renviel Documentation",
            report: "Report a Problem…",
        }
    }
}

/// The tray icon's menu: Show (id `show`) and Quit (id `quit`); the tray's
/// own `on_menu_event` handles both.
pub fn tray_menu<R: Runtime>(app: &AppHandle<R>, lang: &str) -> tauri::Result<Menu<R>> {
    let w = words(lang);
    let show = MenuItem::with_id(app, "show", w.show, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", w.quit, true, None::<&str>)?;
    Menu::with_items(app, &[&show, &quit])
}

/// The menu bar's own items (the rest are the system's predefined ones).
#[cfg(target_os = "macos")]
pub const SETTINGS_ID: &str = "app-settings";
#[cfg(any(target_os = "macos", test))]
const DOCS_ID: &str = "app-docs";
#[cfg(any(target_os = "macos", test))]
const REPORT_ID: &str = "app-report";

/// The page a Help item opens in the browser, in the menu's language. The
/// report form gets the version and the OS only, like About's link
/// (src/lib/links.ts `reportIssueUrl`).
#[cfg(any(target_os = "macos", test))]
pub fn help_url(id: &str, version: &str) -> Option<String> {
    let tr = *SHOWN.lock().unwrap() == "tr";
    match id {
        DOCS_ID => Some(format!("https://docs.renviel.com/{}", if tr { "?lang=tr" } else { "" })),
        REPORT_ID => Some(format!(
            "https://renviel.com/contact?type=bug&v={version}&os=macOS{}",
            if tr { "&lang=tr" } else { "" }
        )),
        _ => None,
    }
}

/// The macOS menu bar: Tauri's default menu (tauri::menu::Menu::default)
/// in `lang`, with Settings… and the Help menu's two pages (an empty Help
/// menu read as broken, 2026-12-22).
#[cfg(target_os = "macos")]
pub fn app_menu<R: Runtime>(app: &AppHandle<R>, lang: &str) -> tauri::Result<Menu<R>> {
    use tauri::menu::{AboutMetadata, PredefinedMenuItem as P, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
    let w = words(lang);
    let pkg = app.package_info();
    let config = app.config();
    let about = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };
    let app_sub = Submenu::with_items(
        app,
        pkg.name.clone(),
        true,
        &[
            &P::about(app, Some(w.about), Some(about))?,
            &P::separator(app)?,
            // no key beside it: ⌘, is the window's, and the person can move it
            &MenuItem::with_id(app, SETTINGS_ID, w.settings, true, None::<&str>)?,
            &P::separator(app)?,
            &P::services(app, Some(w.services))?,
            &P::separator(app)?,
            &P::hide(app, Some(w.hide))?,
            &P::hide_others(app, Some(w.hide_others))?,
            &P::separator(app)?,
            &P::quit(app, Some(w.quit))?,
        ],
    )?;
    let file = Submenu::with_items(app, w.file, true, &[&P::close_window(app, Some(w.close_window))?])?;
    let edit = Submenu::with_items(
        app,
        w.edit,
        true,
        &[
            &P::undo(app, Some(w.undo))?,
            &P::redo(app, Some(w.redo))?,
            &P::separator(app)?,
            &P::cut(app, Some(w.cut))?,
            &P::copy(app, Some(w.copy))?,
            &P::paste(app, Some(w.paste))?,
            &P::select_all(app, Some(w.select_all))?,
        ],
    )?;
    let view = Submenu::with_items(app, w.view, true, &[&P::fullscreen(app, Some(w.fullscreen))?])?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        w.window,
        true,
        &[
            &P::minimize(app, Some(w.minimize))?,
            &P::maximize(app, Some(w.zoom))?,
            &P::separator(app)?,
            &P::close_window(app, Some(w.close_window))?,
        ],
    )?;
    let help = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        w.help,
        true,
        &[
            &MenuItem::with_id(app, DOCS_ID, w.docs, true, None::<&str>)?,
            &MenuItem::with_id(app, REPORT_ID, w.report, true, None::<&str>)?,
        ],
    )?;
    Menu::with_items(app, &[&app_sub, &file, &edit, &view, &window, &help])
}

/// Words the menus in `lang` ("en" | "tr"); nothing to do when they already
/// show it.
pub fn apply<R: Runtime>(app: &AppHandle<R>, lang: &str) -> tauri::Result<()> {
    let lang = lang_of(lang);
    {
        let mut shown = SHOWN.lock().unwrap();
        if *shown == lang {
            return Ok(());
        }
        *shown = lang.to_string();
    }
    #[cfg(target_os = "macos")]
    app.set_menu(app_menu(app, lang)?)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(tray_menu(app, lang)?))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appkit_gets_a_chosen_language_and_none_for_system() {
        assert_eq!(appkit_language("tr"), Some("tr"));
        assert_eq!(appkit_language(" EN "), Some("en"));
        // "system": the Mac's own language order decides
        assert_eq!(appkit_language("system"), None);
        assert_eq!(appkit_language(""), None);
    }

    #[test]
    fn the_menus_speak_the_ui_language() {
        assert_eq!(lang_of("tr"), "tr");
        assert_eq!(lang_of("en"), "en");
        // "system" is the window's to resolve: English until it says
        assert_eq!(lang_of("system"), "en");
        let (en, tr) = (words("en"), words("tr"));
        assert_eq!((en.show, en.quit), ("Show Renviel", "Quit Renviel"));
        assert_eq!((tr.show, tr.quit), ("Renviel'i Göster", "Renviel'den Çık"));
        assert_eq!((tr.edit, tr.view, tr.window, tr.help), ("Düzen", "Görünüm", "Pencere", "Yardım"));
        // Help opens the site's pages; anything else is not Help's
        assert!(help_url(DOCS_ID, "0.0.1").unwrap().starts_with("https://docs.renviel.com/"));
        assert!(help_url(REPORT_ID, "0.0.1").unwrap().starts_with("https://renviel.com/contact?type=bug&v=0.0.1&os=macOS"));
        assert_eq!(help_url("quit", "0.0.1"), None);
        // every word is translated (a brand name alone would be the same)
        let en_words = format!("{en:?}");
        let tr_words = format!("{tr:?}");
        for (e, t) in en_words.split(", ").zip(tr_words.split(", ")) {
            assert_ne!(e, t, "an untranslated menu word");
        }
    }
}
