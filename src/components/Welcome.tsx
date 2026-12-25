import { useEffect, useId, useState } from "react";
import { FolderOpen } from "lucide-react";
import { api, Profile, ProjectMeta, pickDir } from "../api";
import { folderAccount, welcomeAccount, welcomeSignedOut } from "../lib/folder-account";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ProviderLogo } from "./Sidebar";
import DotMatrixLoader from "./DotMatrixLoader";
import { EdgeLight } from "./EdgeLight";
import LoginBackdrop from "./LoginBackdrop";
import { useT } from "../i18n";
import { toastError } from "@/lib/error-text";
import { accountDetail, accountName, isAutoLabel } from "@/lib/account-name";
import { providerName } from "../providers";
import { enterKey } from "@/lib/ime";

// Welcome motion, scoped here (global styles.css is owned elsewhere; its old
// welcome-grid / welcome-stroke / holo-card classes are no longer used).
// The backdrop is the sign-in screen's own (owner, 2026-10-22: the same moving
// dots behind the new-session card; LoginBackdrop, which stops while the
// window is hidden and holds a still frame under reduced motion — its damped
// column fits this max-w-sm column as it fits the sign-in form). The card's
// edge light is the app's own <EdgeLight /> (a stroke only: the spectral
// colours never fill the card, owner 2026-10-21), laid on the card's border as
// the old ring was, the same pixels at every angle. The old ring turned a
// registered custom property in a conic-gradient, repainted every frame: 5.2 %
// of a core in WebContent plus 7.0 % GPU, against 0.0 % plus 0.0 % for the
// composited EdgeLight (WKWebView harness, 384×220, 2026-12-09). It pauses while the window is hidden (styles.css
// `:root[data-window-hidden]`) or behind another window (`.wl .edge-light-spin`
// in the back list), and is not drawn with reduced motion.
const WELCOME_CSS = `
.wl-enter{animation:wl-enter .5s cubic-bezier(.2,.8,.2,1) both}
@keyframes wl-enter{from{opacity:0;transform:translate3d(0,8px,0)}to{opacity:1;transform:none}}
.wl-card{position:relative}
:root[data-motion=reduce] .wl-enter{animation:none}`;

/** a signed-out account's name: its given one, else its service, with the
 *  account's label when two of that service are listed */
function signedOutName(p: Profile, all: Profile[]): string {
  if (!isAutoLabel(p)) return p.label;
  const twin = all.some((o) => o.id !== p.id && o.provider === p.provider && isAutoLabel(o));
  return twin ? `${providerName(p.provider)} · ${p.label}` : providerName(p.provider);
}

/** the edge light on the card's 1px border rather than just inside it */
const WL_EDGE = { inset: -1 } as const;

interface Props {
  profiles: Profile[];
  /** whose accounts have chats */
  sessions: { profile_id: string }[];
  onCreate: (profileId: string, workdir: string) => void;
  /** the sign-in window (SignInDialog) */
  onAddAccount: () => void;
  /** the same window for an account that is here and signed out */
  onSignIn: (profileId: string) => void;
  onProfilesRefresh: (profiles: Profile[]) => void;
  /** Settings → Default workdir */
  defaultWorkdir?: string | null;
  /** a folder's default account (settings.projects) is preselected for it */
  projects?: Record<string, ProjectMeta>;
  /** the account of the most recently active session (preselected after the folder's) */
  recentProfileId?: string | null;
}

export default function Welcome({
  profiles,
  sessions,
  onCreate,
  onAddAccount,
  onSignIn,
  onProfilesRefresh,
  defaultWorkdir,
  projects,
  recentProfileId,
}: Props) {
  const [workdir, setWorkdir] = useState(defaultWorkdir ?? "");
  const [profileId, setProfileId] = useState("");
  // the folder's default account is preselected until the person picks one
  const [profilePicked, setProfilePicked] = useState(false);
  // else the last used one, else the only one (lib/folder-account.ts welcomeAccount)
  const chosenId = profilePicked
    ? profileId
    : welcomeAccount(folderAccount(projects, workdir, profiles)?.id, recentProfileId, profiles) || profileId;
  // the fields' names come from their visible labels
  const workdirId = useId();
  const accountId = useId();
  const t = useT();

  const loggedIn = profiles.filter((p) => p.account_hint);
  const needsLogin = loggedIn.length === 0;
  // every account signed out (a CLI's new version may ask for that): they and
  // their chats are still here, so signing in again comes before a new account
  const signedOut = needsLogin ? welcomeSignedOut(profiles, sessions, recentProfileId) : [];

  // a sign-in may end in its terminal after its window was closed: poll, and
  // the card flips to "start session" as soon as a profile gains credentials
  useEffect(() => {
    if (!needsLogin) return;
    const t = setInterval(async () => {
      // nobody sees the card flip while the window is hidden; the next look does
      if (document.hidden) return;
      try {
        onProfilesRefresh(await api.listProfiles());
      } catch {
        /* ignore */
      }
    }, 2500);
    return () => clearInterval(t);
  }, [needsLogin, onProfilesRefresh]);

  return (
    <div
      data-tauri-drag-region
      className="wl relative flex h-full items-center justify-center overflow-hidden"
    >
      <style>{WELCOME_CSS}</style>
      {/* invisible top strip keeps the window draggable on this screen */}
      <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-10" />
      {/* the sign-in screen's moving dots, damped behind the column */}
      <LoginBackdrop />
      <div className="relative w-full max-w-sm space-y-6 px-6">
        <div className="wl-enter text-center">
          {/* brand mark, not a loading state: one centre-out reveal, then
            static (no idle animation cost), hidden from screen readers */}
          <DotMatrixLoader size={64} label="" once className="mx-auto mb-4 block" />
          <h2 className="text-3xl font-bold tracking-tight">Renviel</h2>
          <p className="mt-1.5 text-body leading-relaxed text-muted-foreground">
            {t("welcome.tagline1")}
          </p>
        </div>

        {needsLogin ? (
          <Card className="wl-enter wl-card border-border/70 bg-card/90" style={{ animationDelay: "80ms" }}>
            {/* on the border, where the old ring was (EdgeLight sits inside it) */}
            <EdgeLight style={WL_EDGE} />
            <CardContent className="space-y-3">
              <div>
                <div className="text-title font-semibold">
                  {t(signedOut.length ? "welcome.againTitle" : "welcome.connectTitle")}
                </div>
                <p className="mt-0.5 text-label leading-snug text-muted-foreground">
                  {t(signedOut.length ? "welcome.againDesc" : "welcome.connectDesc")}
                </p>
              </div>

              {signedOut.map((p) => (
                <Button key={p.id} className="w-full" onClick={(e) => (e.currentTarget.focus(), onSignIn(p.id))}>
                  <ProviderLogo provider={p.provider} className="size-4 shrink-0" />
                  <span className="truncate">{t("welcome.again", { name: signedOutName(p, signedOut) })}</span>
                </Button>
              ))}
              <Button
                className="w-full"
                variant={signedOut.length ? "ghost" : "default"}
                onClick={(e) => (e.currentTarget.focus(), onAddAccount())}
              >
                {t("signIn.title")}
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card className="wl-enter wl-card border-border/70 bg-card/90" style={{ animationDelay: "80ms" }}>
            {/* on the border, where the old ring was (EdgeLight sits inside it) */}
            <EdgeLight style={WL_EDGE} />
            <CardContent className="space-y-3">
              <Field>
                <FieldLabel htmlFor={workdirId}>{t("welcome.workdir")}</FieldLabel>
                <FieldContent>
                  <InputGroup>
                    <InputGroupInput
                      id={workdirId}
                      placeholder={t("welcome.workdirPlaceholder")}
                      value={workdir}
                      onChange={(e) => setWorkdir(e.target.value)}
                      onKeyDown={(e) => {
                        if (enterKey(e) && workdir.trim() && chosenId)
                          onCreate(chosenId, workdir.trim());
                      }}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
                        variant="ghost"
                        title={t("welcome.pickFolder")}
                        aria-label={t("welcome.pickFolder")}
                        onClick={async () => {
                          const d = await pickDir();
                          if (d) setWorkdir(d);
                        }}
                      >
                        <FolderOpen />
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                </FieldContent>
              </Field>
              <Field>
                <FieldLabel htmlFor={accountId}>{t("welcome.profile")}</FieldLabel>
                <FieldContent>
                  <Select
                    value={chosenId}
                    onValueChange={(v) => {
                      setProfileId(v);
                      setProfilePicked(true);
                    }}
                  >
                    <SelectTrigger id={accountId} className="w-full">
                      <SelectValue placeholder={t("welcome.pickProfile")} />
                    </SelectTrigger>
                    <SelectContent>
                      {loggedIn.map((pr) => (
                        <SelectItem key={pr.id} value={pr.id}>
                          <span className="flex items-center gap-2">
                            <ProviderLogo provider={pr.provider} />
                            {accountName(pr)}
                            {accountDetail(pr, loggedIn) && (
                              <span className="text-muted-foreground">
                                · {accountDetail(pr, loggedIn)}
                              </span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldContent>
              </Field>
              <Button
                className="w-full"
                disabled={!workdir.trim() || !chosenId}
                onClick={() => onCreate(chosenId, workdir.trim())}
              >
                {t("welcome.startSession")}
              </Button>
              {/* a session in a folder of its own under ~/.renviel/scratch */}
              <button
                type="button"
                disabled={!chosenId}
                className="mx-auto block min-h-6 px-1 text-label text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                onClick={() =>
                  void api
                    .scratchFolder()
                    .then((dir) => onCreate(chosenId, dir))
                    .catch((e) => toastError(e))
                }
              >
                {t("sidebar.startNoProject")}
              </button>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
