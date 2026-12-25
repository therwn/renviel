import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { api, type Provider, type Session } from "../api";
import { tt, useT } from "../i18n";
import { codeText } from "../lib/backend-codes";
import { sideRefusal, uncheckedFolder, type FolderTrustCard } from "../lib/folder-trust";
import { providerName } from "../providers";
import { SuggestionCard } from "./Suggestion";
import { CARD_INSET, PILL, StatusBadge } from "./AgentCard";
import { FaqLink } from "./FaqLink";

/** A side run refused for an untrusted folder (`sideRefusal`): the toast that
 *  says so, names the files (an added folder's by full path) and offers
 *  "Trust this folder" (the session's id and the refused CLI go to the
 *  backend, no path); the person tries again after. Returns the plain sentence
 *  for whoever keeps the error (a workflow's paused step), or null when `e` is
 *  another error, which the caller reports as before. */
export function toastFolderTrust(sessionId: string, e: unknown, onTrusted?: (s: Session) => void): string | null {
  const r = sideRefusal(e);
  if (!r) return null;
  const name = providerName(r.provider as Provider);
  const title = tt("chat.ftrust.title.refused", { name });
  const shown = r.files.slice(0, 4).join(", ");
  const more = r.files.length > 4 ? ` ${tt("chat.ftrust.more", { n: r.files.length - 4 })}` : "";
  toast.error(title, {
    description: `${tt("chat.ftrust.why", { name })}${shown ? ` ${shown}${more}` : ""}`,
    duration: 15_000,
    action: {
      label: tt("chat.ftrust.trust"),
      onClick: () =>
        void api
          .trustFolder(sessionId, r.provider)
          .then((s) => {
            onTrusted?.(s);
            toast.success(tt("chat.ftrust.sideTrusted"));
          })
          .catch((err) => toast.error(tt("chat.ftrust.err", { error: codeText(err) }))),
    },
  });
  return `${title} ${tt("chat.ftrust.sideHint")}`;
}

/** The folder holds project settings (hooks, MCP servers, plugins…) the CLI would
 *  run with the person's authority and the person hasn't trusted it: the turn ran
 *  without them or wasn't started. Or ("git") Claude Code refused git in a
 *  repository inside the untrusted folder; the files are those repositories,
 *  and "Trust this folder" is offered only when it brings git back there
 *  (`trustHelps`), else the card names adding the repository (also once the
 *  folder is trusted some other way: git is still refused there). A Claude
 *  walk for nested skills that couldn't finish (`NESTED_UNCHECKED`, joined
 *  onto an added folder's path) isn't a file: the card says so in its own
 *  words and names the folder. Plain text only: the file names are the
 *  folder's own. Security is Zuzu's (lib/agents.ts), so the card is Zuzu
 *  speaking, like Cursor's permission card (2026-10-18). */
export function FolderTrustNoticeCard({
  card,
  name,
  busy,
  onTrust,
  onResend,
  onDismiss,
}: {
  card: FolderTrustCard;
  name: string;
  busy: boolean;
  /** absent in a session window: the main window holds the button */
  onTrust?: () => Promise<void>;
  onResend: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  // a git card the trust doesn't help keeps saying how to get git there
  const trusted = card.trusted && card.trustHelps;
  // walks that couldn't finish: "" is the session's own folder
  const unchecked = card.files.map(uncheckedFolder).filter((f): f is string => f !== null);
  const files = card.files.filter((f) => uncheckedFolder(f) === null);
  const folderName = (f: string) => f || t("chat.ftrust.sessionFolder");
  const onlyUnchecked = unchecked.length > 0 && files.length === 0;
  // beside files it did find, each such folder is one more line of the list
  const items = onlyUnchecked
    ? unchecked.length === 1
      ? []
      : unchecked.map(folderName)
    : [...files, ...unchecked.map((f) => t("chat.ftrust.uncheckedItem", { folder: folderName(f) }))];
  const shown = items.slice(0, 6);
  const more = items.length - shown.length;
  return (
    <div role="group" aria-label={t("chat.ftrust.aria")} data-testid="folder-trust-card" className="contents">
      <SuggestionCard
        state="wait"
        topic="security"
        title={
          trusted
            ? t("chat.ftrust.title.trusted")
            : t(
                card.verdict === "refused"
                  ? "chat.ftrust.title.refused"
                  : card.verdict === "git"
                    ? "chat.ftrust.title.git"
                    : "chat.ftrust.title.restricted",
                { name },
              )
        }
        badge={!trusted && card.trustHelps && onTrust && <StatusBadge>{t("ws.approval.status")}</StatusBadge>}
        footer={
          <div className="flex flex-wrap items-center gap-1.5">
            {trusted ? (
              <button type="button" data-outcome="accepted" onClick={onResend} className={PILL.primary}>
                {t("chat.ftrust.resend")}
              </button>
            ) : !card.trustHelps ? (
              <button type="button" data-outcome="dismissed" onClick={onDismiss} className={PILL.quiet}>
                {t("chat.ftrust.gotIt")}
              </button>
            ) : onTrust ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  data-outcome="accepted"
                  onClick={() => void onTrust().catch((e) => toast.error(t("chat.ftrust.err", { error: codeText(e) })))}
                  className={PILL.primary}
                >
                  {busy ? t("chat.ftrust.trusting") : t("chat.ftrust.trust")}
                </button>
                <button type="button" data-outcome="dismissed" onClick={onDismiss} className={PILL.quiet}>
                  {t("chat.ftrust.later")}
                </button>
              </>
            ) : (
              <span className="text-label text-muted-foreground">{t("chat.ftrust.inMain")}</span>
            )}
          </div>
        }
      >
        <p className="text-body leading-relaxed text-foreground/80">
          {trusted
            ? card.verdict === "git"
              ? t("chat.ftrust.trustedNoteGit", { name })
              : t("chat.ftrust.trustedNote")
            : card.verdict === "refused"
              ? t("chat.ftrust.why", { name })
              : card.verdict === "git"
                ? t(card.trustHelps ? "chat.ftrust.whyGit" : "chat.ftrust.whyGitAdd", { name })
                : onlyUnchecked
                  ? unchecked.length > 1
                    ? t("chat.ftrust.whyUncheckedMany", { name })
                    : unchecked[0]
                      ? t("chat.ftrust.whyUncheckedIn", { name, folder: unchecked[0] })
                      : t("chat.ftrust.whyUnchecked", { name })
                  : t("chat.ftrust.whyRestricted", { name })}{" "}
          {!trusted && <FaqLink id="trust" className="text-label" />}
        </p>
        {shown.length > 0 && (
          <ul className={cn("mt-2 space-y-0.5 text-label", CARD_INSET, "py-2")}>
            {shown.map((f) => (
              <li key={f} className="truncate" title={f}>
                {f}
              </li>
            ))}
            {more > 0 && <li className="font-sans text-muted-foreground">{t("chat.ftrust.more", { n: more })}</li>}
          </ul>
        )}
      </SuggestionCard>
    </div>
  );
}
