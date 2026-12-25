import { memo, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, Rocket, TriangleAlert } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { DEPLOY_HOST_NAME, type Deploy } from "@/lib/deploy";
import { CARD_FOOT, CARD_HEAD, CARD_IN_STACK, CARD_INSET, CARD_STACK, CARD_SURFACE, CARD_W, CardHeader, PILL, StatusBadge } from "./AgentCard";

const BADGE = { running: "neutral", ok: "green", failed: "red", unknown: "amber" } as const;

/** A deploy the agent ran, as a card under the turn: where it went, how it
 *  went, the address it printed (opened like a link in the answer: the
 *  in-app browser, ⌘/Ctrl-click outside) and the command itself. Read from
 *  the command row only (lib/deploy.ts): nothing is fetched or checked. */
export function DeployCard({
  d,
  onOpen,
  onOpenOutside,
  stacked,
}: {
  d: Deploy;
  onOpen: (url: string) => void;
  onOpenOutside: (url: string) => void;
  /** one of several in a `DeployCards` stack: as wide as the widest */
  stacked?: boolean;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const host = DEPLOY_HOST_NAME[d.host];
  const icon =
    d.status === "running" ? <Loader2 className="animate-spin" /> : d.status === "failed" ? <TriangleAlert /> : <Rocket />;
  const url = d.url;
  return (
    <div className={cn(stacked ? CARD_IN_STACK : CARD_W, CARD_SURFACE)} data-testid="deploy-card" role="group" aria-label={t(`chat.deploy.${d.status}`, { host })}>
      <div className={CARD_HEAD}>
        <CardHeader
          icon={icon}
          title={t(`chat.deploy.${d.status}`, { host })}
          sub={d.target && d.status !== "failed" ? t(d.target === "production" ? "chat.deploy.production" : "chat.deploy.preview") : undefined}
          desc={d.status === "unknown" ? t("chat.deploy.unknownDesc") : undefined}
          badge={
            <StatusBadge tone={BADGE[d.status]} busy={d.status === "running"}>
              {t(`chat.deploy.badge.${d.status}`)}
            </StatusBadge>
          }
        />
      </div>
      <div className="flex flex-col gap-2 px-4 pb-4">
        {url ? (
          <a
            href={url}
            title={url}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (e.metaKey || e.ctrlKey) onOpenOutside(url);
              else onOpen(url);
            }}
            className={cn(
              CARD_INSET,
              "group flex min-w-0 items-center gap-2 text-label transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            )}
          >
            <span className="min-w-0 truncate">{url.replace(/^https?:\/\//, "")}</span>
            <ExternalLink className="ml-auto size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          </a>
        ) : d.error ? (
          <pre className={cn(CARD_INSET, "m-0 whitespace-pre-wrap font-sans text-label leading-relaxed [overflow-wrap:anywhere]")}>
            {d.error}
          </pre>
        ) : (
          d.status === "ok" && <div className="text-label text-muted-foreground">{t("chat.deploy.noUrl")}</div>
        )}
        <div className="flex min-w-0 items-center gap-2 text-label text-muted-foreground">
          <span className="min-w-0 truncate" title={d.command}>
            $ {d.command.split("\n")[0]}
          </span>
          {d.exitCode != null && d.exitCode !== 0 && (
            <span className="shrink-0 tabular-nums">{t("chat.deploy.exit", { code: d.exitCode })}</span>
          )}
        </div>
      </div>
      {url && (
        <div className={CARD_FOOT}>
          <button type="button" className={PILL.primary} onClick={(e) => (e.metaKey || e.ctrlKey ? onOpenOutside(url) : onOpen(url))}>
            <ExternalLink className="size-3.5" aria-hidden />
            {t("chat.deploy.open")}
          </button>
          <button
            type="button"
            className={PILL.soft}
            onClick={() => {
              void navigator.clipboard?.writeText(url).then(
                () => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                },
                () => {}
              );
            }}
          >
            {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
            {t(copied ? "chat.deploy.copied" : "chat.deploy.copy")}
          </button>
        </div>
      )}
    </div>
  );
}

/** A turn's deploy cards: one is placed like any card; several share the
 *  widest one's width (CARD_STACK), so their right edges line up. */
export const DeployCards = memo(function DeployCards({
  deploys,
  onOpen,
  onOpenOutside,
}: {
  deploys: Deploy[];
  onOpen: (url: string) => void;
  onOpenOutside: (url: string) => void;
}) {
  if (deploys.length === 0) return null;
  if (deploys.length === 1)
    return <DeployCard d={deploys[0]} onOpen={onOpen} onOpenOutside={onOpenOutside} />;
  return (
    <div className={CARD_STACK} data-testid="deploy-stack">
      {deploys.map((d) => (
        <DeployCard key={d.host} d={d} onOpen={onOpen} onOpenOutside={onOpenOutside} stacked />
      ))}
    </div>
  );
});
