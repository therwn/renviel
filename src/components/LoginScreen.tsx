import { useEffect, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { LoaderCircle, Mail } from "lucide-react";
import { api } from "../api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { enterKey } from "@/lib/ime";
import { currentLang, useT } from "../i18n";
import { codeText } from "../lib/backend-codes";
import { legalUrl } from "../lib/links";
import { LEGAL_VERSION } from "../lib/legal";
import appIcon from "../assets/app-icon.png";
import LoginBackdrop from "./LoginBackdrop";
import { Checkbox } from "@/components/ui/checkbox";

// lucide-react dropped brand icons — inline the two provider marks
function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2.17c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.72-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.25 5.67.41.35.77 1.05.77 2.12v3.14c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path
        fill="#4285F4"
        d="M23.5 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.09 3.56-5.16 3.56-8.81Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.87-3c-1.07.72-2.44 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A11.99 11.99 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.28A7.2 7.2 0 0 1 4.89 12c0-.79.14-1.56.38-2.28V6.63H1.29a12 12 0 0 0 0 10.74l3.98-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44A11.97 11.97 0 0 0 12 0 11.99 11.99 0 0 0 1.29 6.63l3.98 3.09c.95-2.85 3.6-4.95 6.73-4.95Z"
      />
    </svg>
  );
}

/**
 * The sign-in screen — opened from the sidebar's profile menu or Settings →
 * Renviel account. The account is optional and the app works the same without one;
 * "Not now" (or Esc) closes it. Three methods: email OTP
 * (in-app, no password) and GitHub/Google OAuth via the system browser +
 * renviel:// deep link. The agreements (Terms of Use and Privacy Policy) sit
 * under the methods; none of them starts before both are ticked (trying
 * without highlights the ticks), and the worker also refuses a sign-in that
 * carries no consent version (LEGAL_VERSION), so an older build can't skip it.
 */
// system browser via the allow-listed open_url command (http/https only)
const legalLink = (url: string, label: string) => (
  <button
    type="button"
    onClick={() => void api.openUrl(url).catch(() => {})}
    className="underline underline-offset-2 hover:text-muted-foreground"
  >
    {label}
  </button>
);

/** the backdrop's dots must not show through a field or a button: what sits
 *  behind them is blurred away (the canvas is a plain layer, no blend mode) */
const GLASS = "bg-background/60 backdrop-blur-md dark:bg-background/60";

/** "I accept the {link}." → the sentence with `node` in place of {link} */
function withLink(text: string, node: React.ReactNode) {
  const [a, b = ""] = text.split("{link}");
  return (
    <>
      {a}
      {node}
      {b}
    </>
  );
}

function Consent({
  checked,
  onChange,
  error,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  /** tried to sign in without ticking: an unticked box shows red */
  error?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-label leading-snug text-foreground/90">
      <Checkbox
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className={cn("mt-0.5", error && !checked && "rounded-[4px] outline outline-2 outline-offset-1 outline-destructive")}
      />
      <span>{children}</span>
    </label>
  );
}

export function LoginScreen({
  error,
  onAttempt,
  onClose,
}: {
  /** what the browser's half of a sign-in ended with (account-error) */
  error: string | null;
  /** a new try starts: the last one's `error` is dropped */
  onAttempt: () => void;
  /** "Not now": back to the app, nothing changes */
  onClose: () => void;
}) {
  const t = useT();
  // the two agreements; every sign-in method waits for both. Trying before
  // they are ticked lights them up instead of leaving a dead button.
  const [ok, setOk] = useState({ terms: false, privacy: false });
  const ready = ok.terms && ok.privacy;
  const [tried, setTried] = useState(false);
  const needAgreement = () => {
    setTried(true);
    return false;
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [code, setCode] = useState("");
  // matches the worker's OTP_RESEND_MS throttle
  const [resendIn, setResendIn] = useState(0);
  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);

  // a sign-in in the browser that failed is no longer waited for
  useEffect(() => {
    if (error) setBusy((b) => (b === "github" || b === "google" ? null : b));
  }, [error]);

  const shownError = localError ?? (error ? codeText(error) : null);
  const clearErrors = () => {
    setLocalError(null);
    onAttempt();
  };

  const login = (provider: "github" | "google") => {
    if (!ready) return void needAgreement();
    clearErrors();
    setBusy(provider);
    api.accountLogin(provider, LEGAL_VERSION).catch((e) => {
      setLocalError(codeText(e));
      setBusy(null);
    });
    // stays busy until account-changed lands — the user is in the browser
  };

  const sendCode = async () => {
    if (!email.trim()) return;
    if (!ready) return void needAgreement();
    clearErrors();
    setBusy("email");
    try {
      await api.accountEmailStart(email.trim(), LEGAL_VERSION, currentLang());
      setOtpSent(true);
      setResendIn(60);
    } catch (e) {
      setLocalError(codeText(e));
    }
    setBusy(null);
  };

  const verifyCode = async () => {
    if (!code.trim()) return;
    clearErrors();
    setBusy("verify");
    try {
      await api.accountEmailVerify(email.trim(), code.trim());
      // account-changed event opens the gate — nothing else to do
    } catch (e) {
      setLocalError(codeText(e));
      setBusy(null);
    }
  };

  return (
    // centred when there is room, scrolls when there isn't (m-auto below);
    // no background of its own — LoginLayer paints the moving one behind it
    <div className="relative flex h-full w-full flex-col overflow-y-auto">
      <div className="m-auto w-full max-w-sm px-6 py-10">
        <div className="mb-6 text-center">
          <img
            src={appIcon}
            alt=""
            className="mx-auto mb-4 size-14 rounded-[22%] shadow-sm ring-1 ring-black/10"
          />
          <h1 className="text-display font-semibold tracking-tight">Renviel</h1>
          <p className="mt-1.5 text-body text-muted-foreground">
            {t("welcome.tagline1")}
          </p>
        </div>

        {/* passwordless email */}
        {!otpSent ? (
          <div className="flex gap-2">
            <Input
              type="email"
              placeholder={t("login.emailPlaceholder")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => enterKey(e) && sendCode()}
              className={cn(GLASS, "h-8")}
              autoFocus
            />
            <Button
              className="h-8 shrink-0 gap-1.5"
              onClick={sendCode}
              disabled={busy === "email" || !email.includes("@")}
            >
              {busy === "email" ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Mail className="size-4" />
              )}
              {t("login.sendCode")}
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder={t("login.codePlaceholder")}
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                onKeyDown={(e) => enterKey(e) && verifyCode()}
                className={cn(GLASS, "h-8 text-center text-title tracking-[0.3em]")}
                autoFocus
              />
              <Button
                className="h-8 shrink-0"
                onClick={verifyCode}
                disabled={busy === "verify" || code.length !== 6}
              >
                {busy === "verify" ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  t("login.verify")
                )}
              </Button>
            </div>
            <p className="text-center text-label text-muted-foreground">
              {t("login.codeSent", { email })}
            </p>
            <div className="flex items-center justify-center gap-3 text-label">
              {resendIn > 0 ? (
                <span className="text-muted-foreground/60">
                  {t("login.resendIn", { s: resendIn })}
                </span>
              ) : (
                <button
                  className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  onClick={sendCode}
                >
                  {t("login.resend")}
                </button>
              )}
              <span className="text-muted-foreground/30">·</span>
              <button
                className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                onClick={() => {
                  setOtpSent(false);
                  setCode("");
                  clearErrors();
                }}
              >
                {t("login.differentEmail")}
              </button>
            </div>
          </div>
        )}

        <div className="my-5 flex items-center gap-3">
          <div className="h-px flex-1 bg-border" />
          <span className="text-caption text-muted-foreground">
            {t("login.orContinue")}
          </span>
          <div className="h-px flex-1 bg-border" />
        </div>

        <div className="space-y-2.5">
          <Button
            variant="outline"
            className={cn(GLASS, "h-8 w-full justify-center gap-3 px-4")}
            onClick={() => login("github")}
          >
            {busy === "github" ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <GitHubMark className="size-4" />
            )}
            {t("login.github")}
          </Button>
          <Button
            variant="outline"
            className={cn(GLASS, "h-8 w-full justify-center gap-3 px-4")}
            onClick={() => login("google")}
          >
            {busy === "google" ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <GoogleMark className="size-4" />
            )}
            {t("login.google")}
          </Button>
        </div>

        {(busy === "github" || busy === "google") && !shownError && (
          <p className="mt-4 text-center text-label text-muted-foreground">
            {t("login.waiting")}
          </p>
        )}
        {shownError && (
          <p className="mt-4 text-center text-label text-destructive">
            {shownError}
          </p>
        )}

        {/* the agreements — under the sign-in methods, which wait for both.
            Trying first turns the ticks red and says so. */}
        <div className="mt-5 space-y-2.5">
          <Consent checked={ok.terms} error={tried && !ready} onChange={(v) => setOk((o) => ({ ...o, terms: v }))}>
            {withLink(t("login.consent.terms"), legalLink(legalUrl("terms"), t("login.terms")))}
          </Consent>
          <Consent checked={ok.privacy} error={tried && !ready} onChange={(v) => setOk((o) => ({ ...o, privacy: v }))}>
            {withLink(t("login.consent.privacy"), legalLink(legalUrl("privacy"), t("login.privacyLink")))}
          </Consent>
          {tried && !ready && (
            <p role="alert" className="text-caption text-destructive">
              {t("login.consent.hint")}
            </p>
          )}
        </div>

        {/* the way back: plain text, quiet until hovered, under a divider */}
        <div className="mt-6 h-px bg-border" />
        <button
          type="button"
          onClick={onClose}
          className="mx-auto mt-5 block rounded px-2 py-1 text-body opacity-65 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("login.notNow")}
        </button>

        {/* vite dev only — synthetic local account, compiled out of prod */}
        {import.meta.env.DEV && (
          <button
            className="mt-6 w-full text-center text-caption text-muted-foreground/50 underline underline-offset-4 hover:text-muted-foreground"
            onClick={() => api.accountDevLogin().catch((e) => setLocalError(codeText(e)))}
          >
            {t("login.dev")}
          </button>
        )}
      </div>
    </div>
  );
}

type LoginProps = Parameters<typeof LoginScreen>[0];

/** The sign-in screen as a modal layer of its own. It can open while a dialog
 *  is already up: a plain fixed overlay under an open
 *  Radix dialog is dead — the dialog makes the rest of the page inert and its
 *  focus trap takes typing back. As a layer opened later it is the top one:
 *  clickable, focusable, and the page behind is inert. Esc or "Not now"
 *  closes it; a click outside can't (the layer covers the window). */
export function LoginLayer(props: LoginProps) {
  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          className="fixed inset-0 z-[100] bg-background outline-none"
          aria-describedby={undefined}
          onEscapeKeyDown={() => props.onClose()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogPrimitive.Title className="sr-only">Renviel</DialogPrimitive.Title>
          {/* a fixed stage: the form scrolls over it */}
          <LoginBackdrop />
          <LoginScreen {...props} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
