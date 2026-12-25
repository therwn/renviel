// An agent wants to make a picture (image_gen.rs, an approval of kind "image"):
// one row in the chat with the description, the account that makes it, Create
// and Don't allow. The account opens a menu over the chat, so the card keeps
// its size. What it spends is always on the card, and so is the whole
// description: it is what leaves for the account's service.
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { StreamEvent } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { showInvisible } from "@/lib/untrusted";
import { firstMaker, makerName, makerNote, makerShort, parseImageAsk, rememberMaker, type ImageMaker } from "@/lib/image-gen";
import { toastError } from "@/lib/error-text";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CARD_SURFACE, CARD_W, PILL, StatusBadge, useCardEsc, type CardEsc } from "./AgentCard";
import { ProviderLogo } from "./ProviderLogo";

type ApprovalEvent = Extract<StreamEvent, { type: "approval" }>;

/** The account that makes the picture: a pill that opens the list over the page. */
export function MakerMenu({
  accounts,
  value,
  onChange,
  disabled,
  side = "bottom",
}: {
  accounts: readonly ImageMaker[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  side?: "top" | "bottom";
}) {
  const t = useT();
  const cur = accounts.find((a) => a.id === value);
  if (!cur) return null;
  const name = makerName(cur, accounts);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className={cn(PILL.soft, "min-w-0 max-w-52 px-3")} aria-label={t("img.ask.account", { name })} data-testid="image-maker">
          <ProviderLogo provider={cur.provider} className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{makerShort(cur, accounts)}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={side} className="w-max min-w-64 max-w-[min(22rem,calc(100vw-2rem))]">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {accounts.map((a) => (
            <DropdownMenuRadioItem
              key={a.id}
              value={a.id}
              disabled={!!a.why}
              className="items-start gap-2.5 data-[disabled]:text-muted-foreground data-[disabled]:opacity-100"
            >
              <ProviderLogo provider={a.provider} className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                <span className="block truncate">{makerName(a, accounts)}</span>
                <span className="block text-caption leading-snug text-muted-foreground">{t(makerNote(a))}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ImageAskCard({
  e,
  escRef,
  onCreate,
  onDecline,
  onAddAccount,
}: {
  e: ApprovalEvent;
  escRef?: CardEsc;
  onCreate: (profileId: string) => Promise<void>;
  onDecline: () => Promise<void>;
  onAddAccount?: () => void;
}) {
  const t = useT();
  const ask = parseImageAsk(e.body);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  const titleId = useId();
  const descId = useId();
  const maker = picked ?? firstMaker(ask.accounts, ask.last);
  const cur = ask.accounts.find((a) => a.id === maker);
  const what = showInvisible(e.title);
  // the turn waits for this: bring it into view, and take the focus only when
  // nothing else holds it (never to a button: a stray Enter mustn't create)
  const box = useRef<HTMLDivElement>(null);
  const desc = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const a = document.activeElement;
    if (document.hasFocus() && (!a || a === document.body)) box.current?.focus({ preventScroll: true });
  }, []);
  // "Show all" only where the two lines cut something off
  useEffect(() => {
    const p = desc.current;
    if (!p || all || typeof ResizeObserver === "undefined") return;
    const look = () => setLong(p.scrollHeight > p.clientHeight + 1);
    look();
    const o = new ResizeObserver(look);
    o.observe(p);
    return () => o.disconnect();
  }, [what, all]);
  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
    } catch (err) {
      toastError(err);
      setBusy(false);
    }
  };
  const decline = () => void act(onDecline);
  useCardEsc(escRef, () => {
    if (!busy) decline();
  });
  return (
    <div
      ref={box}
      role="alertdialog"
      data-inline-card
      data-testid="image-ask"
      aria-labelledby={titleId}
      aria-describedby={descId}
      aria-busy={busy}
      tabIndex={-1}
      onKeyDown={(ev) => {
        // Esc on the card = Don't allow. The account menu is drawn elsewhere
        // but its keys come through here too: its Esc closes the menu alone
        if (ev.key === "Escape" && !busy && !ev.defaultPrevented && ev.currentTarget.contains(ev.target as Node)) {
          ev.preventDefault();
          ev.stopPropagation();
          decline();
        }
      }}
      className={cn(CARD_W, CARD_SURFACE, "@container w-full px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}
    >
      {/* one row or two by the card's width alone, never by the account's name */}
      <div className="flex flex-col gap-x-4 gap-y-2.5 @2xl:flex-row @2xl:items-center">
        <div className="min-w-0 @2xl:flex-1">
          <div id={titleId} className="flex items-center gap-2 font-medium">
            <StatusBadge tone="amber" busy={busy}>
              <span className="sr-only">{t("ws.approval.status")}</span>
            </StatusBadge>
            {maker ? t(ask.count > 1 ? "img.ask.titleMany" : "img.ask.title", { n: ask.count }) : t("img.ask.none")}
          </div>
          <p ref={desc} id={descId} className={cn("mt-0.5 whitespace-pre-wrap text-label leading-snug text-muted-foreground [overflow-wrap:anywhere]", !all && "line-clamp-2")}>
            {maker ? what : t("img.ask.noneDesc")}
          </p>
          {maker && (long || all) && (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll((o) => !o)}
              className="mt-0.5 rounded text-caption text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t(all ? "img.ask.less" : "img.ask.all")}
            </button>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 @2xl:shrink-0">
          {maker ? (
            <>
              <MakerMenu accounts={ask.accounts} value={maker} onChange={setPicked} disabled={busy} />
              <button
                type="button"
                className={PILL.primary}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await onCreate(maker);
                    rememberMaker(maker);
                  })
                }
              >
                {t("img.ask.create")}
              </button>
            </>
          ) : (
            onAddAccount && (
              <button
                type="button"
                className={PILL.primary}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await onDecline();
                    onAddAccount();
                  })
                }
              >
                {t("img.ask.add")}
              </button>
            )
          )}
          <button type="button" className={PILL.quiet} disabled={busy} onClick={decline}>
            {t(maker ? "img.ask.no" : "img.ask.notNow")}
          </button>
        </div>
      </div>
      {cur && (
        <p className="mt-2 text-caption leading-snug text-muted-foreground">
          {t(makerNote(cur))} {t("img.ask.once", { n: ask.cap })}
        </p>
      )}
    </div>
  );
}
