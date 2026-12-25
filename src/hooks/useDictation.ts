import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../api";
import { useT, type I18nKey } from "../i18n";
import { dictationFailure, dictationOs } from "@/lib/dictation";
import { DictatedText } from "@/lib/dictation-text";
import { cleanDictation } from "@/lib/dictation-words";
import { hasWinDictation, WinSpeechRecognition } from "@/lib/win-dictation";

// Dictation into a message box: the chat's and the start view's (MicButton.tsx
// draws the button). The Web Speech API where the webview has one, the
// system's own recogniser on Windows.

/** the runtime turned out to have no recognition service (WebView2): no box
 *  offers it again until the next launch */
let noService = false;

export interface Dictation {
  listening: boolean;
  /** false: the button is off and `label` says why */
  can: boolean;
  label: I18nKey;
  toggle: () => void;
  /** drops what is still being heard: for a send, and before whatever
   *  replaces the box's whole text */
  abort: () => void;
  /** the person changed the text by hand: the words heard next go into that */
  typed: (text: string) => void;
}

/** `text` = what is in the box now, `write` puts the text with the words heard
 *  so far back into it. */
export function useDictation(text: string, write: (text: string) => void): Dictation {
  const t = useT();
  const SpeechRec = useMemo(
    () =>
      // Windows: the system's own recogniser (WebView2's has no service)
      hasWinDictation()
        ? WinSpeechRecognition
        : (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition,
    [],
  );
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);
  const [dead, setDead] = useState(noService);
  const recRef = useRef<any>(null);
  const box = useRef<DictatedText | null>(null);
  const writeRef = useRef(write);
  writeRef.current = write;
  const can = !!SpeechRec && supported && !dead;

  useEffect(() => {
    api
      .dictationSupported()
      .then(setSupported)
      .catch(() => {});
  }, []);

  // mic button off: stop() still delivers the final result for the audio
  // heard so far, so the recognizer stays current (its handlers keep
  // writing the box) until it ends
  const stop = () => {
    setListening(false);
    recRef.current?.stop();
  };
  // send / session switch / unmount, and whatever replaces the whole text
  // (edit, cancel edit, a picked shortcut or starter): the text is gone or
  // belongs elsewhere. A late result after stop() rewrote the box with the
  // sent text (or another session's draft, or the draft over a message
  // opened for editing), so detach first and abort, which drops it.
  const abort = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    setListening(false);
    if (!rec) return;
    rec.onresult = rec.onerror = rec.onend = null;
    try {
      rec.abort();
    } catch {
      /* already ended */
    }
  }, []);
  useEffect(() => abort, [abort]);

  const toggle = () => {
    if (listening) {
      stop();
      return;
    }
    if (!can) return;
    abort(); // a stopped one still waiting for its final result
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || "en-US";
    const into = new DictatedText(text);
    box.current = into;
    // results / end of a recognizer that is no longer current are ignored
    rec.onresult = (ev: any) => {
      if (recRef.current !== rec) return;
      let settled = "";
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        // the person's own words, fillers out (Settings → Personalization → Dictation)
        if (r.isFinal) settled += cleanDictation(r[0].transcript);
        else interim += r[0].transcript;
      }
      writeRef.current(into.hear(settled, interim));
    };
    // say why it stopped — a silent reset looked like a broken button
    rec.onerror = (ev: any) => {
      if (recRef.current !== rec) return;
      abort();
      const message = typeof ev?.message === "string" ? ev.message : "";
      const f = dictationFailure(ev?.error, dictationOs(), message);
      if (f.unavailable) {
        noService = true;
        setDead(true);
      }
      if (!f.key) return;
      const msg = t(f.key, { error: message || String(ev?.error ?? "") });
      // the page that fixes it, one click away (System Settings / Windows Settings)
      const pane = f.settings;
      const action = pane
        ? { label: t("chat.dictation.openSettings"), onClick: () => void api.openSystemSettings(pane).catch(() => {}) }
        : undefined;
      if (f.info) toast(msg, { action });
      else toast.error(msg, { action, duration: pane ? 12_000 : undefined });
    };
    rec.onend = () => {
      if (recRef.current !== rec) return;
      recRef.current = null;
      setListening(false);
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch (e) {
      recRef.current = null;
      toast.error(t("chat.dictation.err.failed", { error: String(e) }));
    }
  };

  const label: I18nKey = can
    ? listening
      ? "chat.dictation.stop"
      : "chat.dictation.start"
    : SpeechRec && !dead
      ? "chat.dictation.needsBundle"
      : "chat.dictation.unsupported";
  const typed = (next: string) => {
    if (recRef.current) box.current?.typed(next);
  };
  return { listening, can, label, toggle, abort, typed };
}
