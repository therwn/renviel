//! Dictation on Windows through the system's own speech recognition
//! (`Windows.Media.SpeechRecognition`): WebView2 exposes
//! `webkitSpeechRecognition` with no service behind it, so the composer's mic
//! did nothing there. Nothing is downloaded: the recogniser and its language
//! come with Windows (Settings → Time & language → Speech).
//!
//! One recogniser at a time, on a thread of its own that holds it: continuous
//! dictation with interim hypotheses, each reported to the window that asked
//! as `win-dictation` `{run, kind, text, error}` (kind = hypothesis | result |
//! end | error). `lib/win-dictation.ts` turns them into the Web Speech
//! events the composer already handles.
//!
//! The free-text dictation topic is Windows' "online speech recognition": with
//! that privacy switch off, compiling the constraints fails
//! (`0x80045509`), reported as `speech-privacy` (the toast opens the page).

use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct DictationEvent {
    pub run: u64,
    /// hypothesis | result | end | error
    pub kind: &'static str,
    pub text: String,
    /// for `error` and a failed `end`: no-speech | not-allowed |
    /// speech-privacy | audio-capture | network | language-not-supported | failed
    pub error: String,
}

static RUN: AtomicU64 = AtomicU64::new(0);

/// A failed session's status (`SpeechRecognitionResultStatus`) in the Web
/// Speech API's words; None = it ended normally.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn status_error(status: i32) -> Option<&'static str> {
    match status {
        0 | 5 => None,                    // Success, UserCanceled
        1 | 2 => Some("language-not-supported"), // TopicLanguageNotSupported, GrammarLanguageMismatch
        7 | 8 => Some("no-speech"),       // TimeoutExceeded, PauseLimitExceeded
        9 => Some("network"),             // NetworkFailure
        10 => Some("audio-capture"),      // MicrophoneUnavailable
        _ => Some("failed"),
    }
}

/// Windows has no dictation for the language asked for (the customer bit: ours)
const NO_LANGUAGE: u32 = 0xA004_5501;

/// The language of `known` that `tag` can be dictated in: itself, else another
/// region's (`en-GB` where Windows has `en-US`).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn closest_language<'a>(tag: &str, known: &'a [String]) -> Option<&'a str> {
    let main = |t: &str| t.split('-').next().unwrap_or_default().to_ascii_lowercase();
    known
        .iter()
        .find(|k| k.eq_ignore_ascii_case(tag))
        .or_else(|| known.iter().find(|k| main(k) == main(tag)))
        .map(String::as_str)
}

/// An HRESULT from starting in the Web Speech API's words.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn hresult_error(code: i32) -> &'static str {
    match code as u32 {
        0x8004_5509 => "speech-privacy",       // SPERR_SPEECH_PRIVACY_POLICY_NOT_ACCEPTED
        NO_LANGUAGE => "language-not-supported",
        0x8007_0005 => "not-allowed",          // E_ACCESSDENIED: the microphone's privacy switch
        0x8004_5503 | 0x8004_5504 => "audio-capture",
        _ => "failed",
    }
}

#[tauri::command(async)]
pub fn win_dictation_start(app: tauri::AppHandle, window: tauri::Window, lang: Option<String>) -> Result<u64, String> {
    let run = RUN.fetch_add(1, Ordering::SeqCst) + 1;
    let lang = lang.filter(|l| !l.is_empty() && l.len() <= 35 && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    os::start(app, window.label().to_string(), run, lang)?;
    Ok(run)
}

#[tauri::command]
pub fn win_dictation_stop(run: u64) {
    os::stop(run);
}

#[cfg(target_os = "windows")]
mod os {
    use super::{closest_language, hresult_error, status_error, DictationEvent};
    use std::sync::mpsc;
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};
    use windows::core::HSTRING;
    use windows::Foundation::TypedEventHandler;
    use windows::Globalization::Language;
    use windows::Media::SpeechRecognition::{
        SpeechContinuousRecognitionCompletedEventArgs, SpeechContinuousRecognitionResultGeneratedEventArgs, SpeechContinuousRecognitionSession,
        SpeechRecognitionHypothesisGeneratedEventArgs, SpeechRecognitionResultStatus, SpeechRecognizer,
    };

    /// (a code of ours, not one of Windows')
    const LANGUAGE_NOT_SUPPORTED: windows::core::HRESULT = windows::core::HRESULT(super::NO_LANGUAGE as i32);

    /// the running recogniser: its run and the line that stops its thread
    static CURRENT: Mutex<Option<(u64, mpsc::Sender<()>)>> = Mutex::new(None);

    fn emit(app: &AppHandle, label: &str, ev: DictationEvent) {
        let _ = app.emit_to(label, "win-dictation", ev);
    }

    pub fn start(app: AppHandle, label: String, run: u64, lang: Option<String>) -> Result<(), String> {
        // one at a time: a new start ends the one before
        if let Some((_, tx)) = CURRENT.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(());
        }
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        std::thread::spawn(move || {
            let setup = (|| -> windows::core::Result<SpeechRecognizer> {
                let rec = match lang.as_deref() {
                    // a language Windows has no dictation for is said, not
                    // written down in the system's own language instead
                    Some(tag) => {
                        let known: Vec<String> = SpeechRecognizer::SupportedTopicLanguages()?
                            .into_iter()
                            .filter_map(|l| l.LanguageTag().ok().map(|t| t.to_string_lossy()))
                            .collect();
                        let Some(tag) = closest_language(tag, &known) else {
                            return Err(windows::core::Error::new(LANGUAGE_NOT_SUPPORTED, tag));
                        };
                        SpeechRecognizer::Create(&Language::CreateLanguage(&HSTRING::from(tag))?)?
                    }
                    None => SpeechRecognizer::new()?,
                };
                // no constraint = the free-text dictation topic
                let compiled = rec.CompileConstraintsAsync()?.get()?;
                let status = compiled.Status()?;
                if status != SpeechRecognitionResultStatus::Success {
                    // (it used to say "speech privacy" for every reason)
                    let code = match status_error(status.0) {
                        Some("language-not-supported") => LANGUAGE_NOT_SUPPORTED,
                        Some("audio-capture") => windows::core::HRESULT(0x8004_5503u32 as i32),
                        _ => windows::core::HRESULT(0x8000_4005u32 as i32), // E_FAIL
                    };
                    return Err(windows::core::Error::new(code, format!("compile status {}", status.0)));
                }
                let (a, l) = (app.clone(), label.clone());
                rec.HypothesisGenerated(&TypedEventHandler::<SpeechRecognizer, SpeechRecognitionHypothesisGeneratedEventArgs>::new(move |_, args| {
                    let text = args.ok()?.Hypothesis()?.Text()?.to_string_lossy();
                    emit(&a, &l, DictationEvent { run, kind: "hypothesis", text, error: String::new() });
                    Ok(())
                }))?;
                let session = rec.ContinuousRecognitionSession()?;
                let (a, l) = (app.clone(), label.clone());
                session.ResultGenerated(&TypedEventHandler::<SpeechContinuousRecognitionSession, SpeechContinuousRecognitionResultGeneratedEventArgs>::new(move |_, args| {
                    let result = args.ok()?.Result()?;
                    if result.Status()? == SpeechRecognitionResultStatus::Success {
                        emit(&a, &l, DictationEvent { run, kind: "result", text: result.Text()?.to_string_lossy(), error: String::new() });
                    }
                    Ok(())
                }))?;
                let (a, l) = (app.clone(), label.clone());
                session.Completed(&TypedEventHandler::<SpeechContinuousRecognitionSession, SpeechContinuousRecognitionCompletedEventArgs>::new(move |_, args| {
                    let status = args.ok()?.Status()?;
                    let error = status_error(status.0).unwrap_or_default().to_string();
                    emit(&a, &l, DictationEvent { run, kind: "end", text: String::new(), error });
                    Ok(())
                }))?;
                session.StartAsync()?.get()?;
                Ok(rec)
            })();
            let rec = match setup {
                Ok(r) => {
                    let _ = ready_tx.send(Ok(()));
                    r
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("dictation:{}:{}", hresult_error(e.code().0), e.message())));
                    return;
                }
            };
            // the recogniser lives on this thread until stopped (or the app ends)
            let _ = stop_rx.recv();
            let _ = rec.ContinuousRecognitionSession().and_then(|s| s.StopAsync()).and_then(|a| a.get());
        });
        match ready_rx.recv_timeout(Duration::from_secs(20)) {
            Ok(Ok(())) => {
                *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some((run, stop_tx));
                Ok(())
            }
            Ok(Err(e)) => Err(e),
            Err(_) => {
                let _ = stop_tx.send(());
                Err("dictation:failed:the speech recognizer didn't start".into())
            }
        }
    }

    pub fn stop(run: u64) {
        let mut cur = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
        if cur.as_ref().is_some_and(|(r, _)| *r == run) {
            if let Some((_, tx)) = cur.take() {
                let _ = tx.send(());
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod os {
    pub fn start(_app: tauri::AppHandle, _label: String, _run: u64, _lang: Option<String>) -> Result<(), String> {
        Err("dictation:failed:only on Windows".into())
    }

    pub fn stop(_run: u64) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_and_codes_read_like_web_speech_errors() {
        assert_eq!(status_error(0), None);
        assert_eq!(status_error(5), None);
        assert_eq!(status_error(7), Some("no-speech"));
        assert_eq!(status_error(10), Some("audio-capture"));
        assert_eq!(status_error(9), Some("network"));
        assert_eq!(hresult_error(0x8004_5509u32 as i32), "speech-privacy");
        assert_eq!(hresult_error(NO_LANGUAGE as i32), "language-not-supported");
        let known = ["en-US".to_string(), "de-DE".to_string()];
        assert_eq!(closest_language("en-us", &known), Some("en-US"));
        assert_eq!(closest_language("en-GB", &known), Some("en-US"));
        assert_eq!(closest_language("tr-TR", &known), None);
        assert_eq!(hresult_error(0x8007_0005u32 as i32), "not-allowed");
        assert_eq!(hresult_error(1), "failed");
    }
}
