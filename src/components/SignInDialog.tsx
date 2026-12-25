// Add account and "Sign in again": one window for every sign-in, step by step
// (owner, 2026-12-24: a terminal is no way in for most people). The steps are
// lib/sign-in.ts; each CLI does its own signing in (login_profile), OpenCode
// and Pi through service_login.rs. A terminal is opened only when the person
// asks for it, or for a sign-in this system has no other way for.
// Renviel never takes an authorization code: a page that asks for one is
// finished in the CLI's own terminal sign-in.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toastError } from "@/lib/error-text";
import { Check, ChevronRight, Globe, LoaderCircle, Search, X } from "lucide-react";
import {
  api,
  CliMissingError,
  onLoginCode,
  onLoginStatus,
  onLoginUrl,
  onProfileMerged,
  type Profile,
  type Provider,
  type SignInService,
} from "../api";
import { autoProfileLabel, ENDPOINT_PROVIDERS, INSTALL, providerName, signedOutProfile, unfinishedProfiles } from "../providers";
import { useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { keepMovedFocus, Z_SIGN_IN } from "@/lib/layers";
import { reducedMotion } from "@/lib/appearance";
import type { FaqId } from "@/lib/links";
import { forgetModels } from "@/lib/models";
import { before, findRows, firstStep, forgetMade, isHost, keyPage, PAGE_OF, pageOf, rememberMade, serviceRows, showsCode, terminalOpened, TILES, tileName, waits, type ServiceRow, type Step } from "@/lib/sign-in";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { InstallProgress, useCliStatus, useGateText } from "./CliGate";
import { DotCode } from "./DotCode";
import DotMatrixLoader from "./DotMatrixLoader";
import { FaqLink } from "./FaqLink";
import { NoteLine } from "./NoteLine";
import { ProviderLogo } from "./ProviderLogo";
import { Mark, ServiceTile, tileState } from "./ServiceTile";
import { SignInDots, type Box } from "./SignInDots";

/** which account signs in; none = a new one, for `provider` if the person has
 *  picked it already */
export interface SignInRequest {
  id?: string;
  provider?: Provider;
}

interface Props {
  request: SignInRequest | null;
  profiles: Profile[];
  /** an account a session uses is never taken over for a new sign-in */
  sessions: { profile_id: string }[];
  /** "Allow API-key billing" is on */
  billing: boolean;
  onAllowBilling: () => Promise<void>;
  onAddProfile: (provider: Provider, label: string, isolate: boolean) => Promise<Profile | null>;
  /** reads the accounts again */
  onRefresh: () => Promise<unknown>;
  /** the custom-endpoint form (`isNew`: the account was made for it) */
  onEndpoint: (id: string, isNew: boolean) => void;
  onClose: () => void;
}

/** the window's own measures: 32 round everything, tiles of five dots */
const PAD = 32;
const TILE = 140;
const TILES_TOP = 106;
const HEIGHT = TILES_TOP + 2 * TILE + PAD;
/** the first dot sits half a step into the first tile */
const DOT_X = PAD + 14;
const DOT_Y = TILES_TOP + 14;

/** what to know before a sign-in, and the FAQ answer behind it */
const PRE: Record<Provider, I18nKey> = {
  codex: "signIn.pre.codex",
  claude: "signIn.pre.claude",
  copilot: "signIn.pre.copilot",
  antigravity: "addAccount.note.antigravity",
  cursor: "signIn.pre.cursor",
  grok: "signIn.pre.grok",
  opencode: "signIn.pre.host",
  pi: "signIn.pre.host",
};
const FAQ: Partial<Record<Provider, FaqId>> = { copilot: "accounts", antigravity: "antigravity" };

export default function SignInDialog(p: Props) {
  // the window keeps what it showed while it fades out
  const shown = useRef(p.request);
  // (opened again while it fades: a new one starts from the beginning)
  const opened = useRef(0);
  // what had the keyboard before the window: a dialog without a trigger gives it to no one
  const opener = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  if (p.request && !wasOpen.current) opener.current = document.activeElement;
  wasOpen.current = !!p.request;
  if (p.request && p.request !== shown.current) {
    shown.current = p.request;
    opened.current++;
  }
  const step = useRef<Step>({ p: "pick" });
  const close = useRef<() => void>(() => {});
  const hold = (e: { preventDefault(): void }) => (waits(step.current) || step.current.p === "key") && e.preventDefault();
  return (
    <Dialog open={!!p.request} onOpenChange={(o) => !o && close.current()}>
      <DialogContent
        className={cn("w-[624px] gap-0 p-0 sm:max-w-[calc(100%-2rem)]", Z_SIGN_IN)}
        overlayClassName={Z_SIGN_IN}
        showCloseButton={false}
        onInteractOutside={hold}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => {
          const el = opener.current;
          if (!(el instanceof HTMLElement) || !el.isConnected || el === document.body) return;
          keepMovedFocus(e);
          if (e.defaultPrevented) return;
          e.preventDefault();
          el.focus({ preventScroll: true });
        }}
      >
        {shown.current && <Flow key={opened.current} {...p} request={shown.current} stepRef={step} closeRef={close} />}
      </DialogContent>
    </Dialog>
  );
}

function Flow(p: Props & { request: SignInRequest; stepRef: { current: Step }; closeRef: { current: () => void } }) {
  const t = useT();
  const fixed = useRef(p.profiles.find((x) => x.id === p.request.id) ?? null).current;
  const [step, setStep] = useState<Step>(() => firstStep(fixed?.provider ?? p.request.provider));
  p.stepRef.current = step;
  const provider = step.p === "pick" ? null : step.provider;
  const service = "service" in step ? step.service : undefined;
  const gate = useCliStatus(provider);
  const gateText = useGateText(provider ?? "codex", gate);
  // Grok Build 2 signs in on another page than 1 (asked again once it is installed)
  const [grok2, setGrok2] = useState(false);
  const grokReady = provider === "grok" && !!gate.status?.ready;
  useEffect(() => {
    if (!grokReady) return setGrok2(false);
    let gone = false;
    api
      .grokSignsInThroughCursor()
      .then((two) => !gone && setGrok2(two))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [grokReady]);
  const [page, setPage] = useState<{ url: string; code: string | null; opened: boolean; manual?: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [light, setLight] = useState<Box | null>(null);
  const [services, setServices] = useState<{ provider: Provider; list: SignInService[] | null } | null>(null);
  const face = useRef<HTMLDivElement>(null);
  /** where the picked tile's mark was: it moves to its place in the next step */
  const from = useRef<DOMRect | null>(null);

  /** the account being signed in; `made` here, so it goes if nothing comes of it */
  const account = useRef<{ id: string; provider: Provider; made: boolean } | null>(fixed && { id: fixed.id, provider: fixed.provider, made: false });
  /** a step's answers count only while it is the newest */
  const run = useRef(0);
  const live = useRef(p);
  live.current = p;
  const tr = useRef(t);
  tr.current = t;

  const go = useCallback((s: Step) => {
    run.current++;
    setLight(null);
    setStep(s);
  }, []);

  /** the start of a sign-in on its way to the CLI: whether it opened a
   *  terminal, and so whether the account may go, is known once it answers */
  const starting = useRef<Promise<unknown>>(Promise.resolve());
  const began = <T,>(job: Promise<T>): Promise<T> => {
    starting.current = job.catch(() => {});
    return job;
  };
  /** accounts on their way out (Claude's own sign-out takes seconds): never
   *  picked up again meanwhile */
  const leaving = useRef(new Set<string>());
  /** `unwanted`: gone even with a name in it (a sign-in stopped half way) */
  const drop = async (unwanted = false) => {
    const a = account.current;
    if (fixed || !a) return;
    account.current = null;
    setServices(null); // (`has` is what that account holds)
    if (a.made) leaving.current.add(a.id);
    await starting.current;
    if (!a.made) return;
    // closed just as the browser said it was done: the sign-in is in already
    const now = await api.listProfiles().catch(() => null);
    if (!unwanted && now?.find((x) => x.id === a.id)?.account_hint) forgetModels(a.id);
    else await api.deleteProfile(a.id).catch(() => {});
    forgetMade(a.id);
    leaving.current.delete(a.id);
    await live.current.onRefresh().catch(() => {});
  };
  const closed = useRef(false);
  // one at a time: two clicks would make two accounts
  const making = useRef<Promise<unknown>>(Promise.resolve());
  const ensure = (want: Provider, endpoint = false): Promise<string | null> => {
    const job = making.current.then(() => take(want, endpoint));
    making.current = job.catch(() => {});
    return job;
  };
  const take = async (want: Provider, endpoint: boolean): Promise<string | null> => {
    if (closed.current) return null;
    // (a signed-out account's chats stay with its service, never an endpoint's)
    const free = (id: string) => !endpoint || !live.current.sessions.some((s) => s.profile_id === id);
    if (account.current?.provider === want && free(account.current.id)) return account.current.id;
    await drop();
    // one signed out, or left over from a sign-in that never ended, before a
    // new one (read afresh: it may have ended in its terminal since)
    const now = (await api.listProfiles().catch(() => live.current.profiles)).filter((x) => !leaving.current.has(x.id));
    const { sessions } = live.current;
    const left = (endpoint ? undefined : signedOutProfile(now, sessions, want)) ?? unfinishedProfiles(now, sessions).find((x) => x.provider === want && !x.endpoint);
    const pr = left ?? (await live.current.onAddProfile(want, autoProfileLabel(want, now), true));
    if (!pr) return null;
    account.current = { id: pr.id, provider: want, made: !left };
    if (!left) rememberMade(pr.id);
    if (closed.current) {
      await drop();
      return null;
    }
    return pr.id;
  };
  const stop = () => {
    if (account.current) void api.loginCancel(account.current.id).catch(() => {});
  };

  /** the browser said it was done a moment ago and the CLI is still storing it:
   *  stopped now, the sign-in was lost, or left half done (Claude writes the
   *  name before the token) */
  const ending = async (): Promise<boolean> => {
    const a = account.current;
    if (step.p !== "web" || !a || named.current) return false;
    const now = await api.listProfiles().catch(() => null);
    return !!now?.find((x) => x.id === a.id)?.account_hint;
  };

  const close = () => {
    closed.current = true;
    run.current++;
    if (step.p !== "done") {
      void ending().then((yes) => {
        if (yes) return stays(account.current); // (it ends without the window)
        stop();
        // (one in a terminal goes on there)
        return drop();
      });
    }
    p.onClose();
  };
  p.closeRef.current = close;

  const back = async () => {
    const to = before(step, !!fixed);
    if (!to) return close();
    const n = run.current;
    // its last step comes by itself; a second click means it: a CLI that never
    // ends must not keep the person here
    const yes = !finishing && (await ending());
    if (n !== run.current) return;
    if (yes) return setFinishing(true);
    if (step.p === "web" || step.p === "terminal" || to.p === "pick") stop();
    // (stopped half way it may hold a name without a sign-in: never tried again)
    if (to.p === "pick" || finishing) void drop(finishing);
    setFinishing(false);
    go(to);
  };

  const done = (s: Step) => {
    stays(account.current);
    setServices(null); // (what the account holds has changed)
    if (s.p !== "pick") go({ p: "done", provider: s.provider, service: "service" in s ? s.service : undefined });
  };

  const fail = (s: Step, e?: unknown) => {
    if (s.p === "pick") return;
    if (e instanceof CliMissingError) return go({ p: "pre", provider: s.provider });
    setFailed(e instanceof Error ? e.message : null);
    go({ p: "fail", provider: s.provider, service: "service" in s ? s.service : undefined });
  };

  /** a sign-in in a terminal goes on whatever happens to this window: its
   *  account stays, and the next sign-in to this service takes it up again */
  const stays = (a: { id: string; made: boolean } | null) => {
    if (!a) return;
    a.made = false;
    forgetMade(a.id);
  };

  const openTerminal = async (who: Provider) => {
    go({ p: "terminal", provider: who });
    const n = run.current;
    const id = await ensure(who);
    if (n !== run.current) return;
    if (!id) return fail({ p: "terminal", provider: who });
    const a = account.current;
    try {
      // (the hidden one first: two would share a port)
      await api.loginCancel(id).catch(() => {});
      if (n !== run.current) return;
      await began(
        api.loginProfile(id, true).then(() => {
          terminalOpened();
          stays(a);
        }),
      );
    } catch (e) {
      if (n === run.current) fail({ p: "terminal", provider: who }, e);
    }
  };

  /** a page or a code came: what ends without one never got to the browser */
  const arrived = useRef(false);
  /** the account had a name when the sign-in began */
  const named = useRef(false);
  /** signed in, the CLI is still storing it */
  const [finishing, setFinishing] = useState(false);

  const begin = async (who: Provider, svc?: SignInService) => {
    setPage(null);
    arrived.current = false;
    named.current = true; // (until the account is known)
    setFinishing(false);
    const s: Step = { p: "web", provider: who, service: svc };
    go(s);
    const n = run.current;
    const id = await ensure(who);
    if (n !== run.current) return;
    if (!id) return fail(s);
    const a = account.current;
    // (read afresh: App's list may be older than the name)
    const now = await api.listProfiles().catch(() => live.current.profiles);
    if (n !== run.current) return;
    named.current = !!now.find((x) => x.id === id)?.account_hint;
    try {
      if (svc) {
        const pg = await began(api.serviceLoginWeb(id, svc.id));
        if (n === run.current) {
          arrived.current = true;
          setPage(pg);
        }
      } else {
        const how = await began(
          api.loginProfile(id).then((x) => {
            if (x === "terminal") {
              terminalOpened();
              stays(a);
            }
            return x;
          }),
        );
        if (how === "terminal" && n === run.current) go({ p: "terminal", provider: who });
      }
    } catch (e) {
      if (n === run.current) fail(s, e);
    }
  };

  // the CLI first when it is missing, then on by itself
  const start = (who: Provider) => {
    const on = () => (isHost(who) ? go({ p: "list", provider: who }) : void begin(who));
    if (gate.status?.ready) return on();
    go({ p: "install", provider: who });
    const n = run.current;
    gate.start(() => n === run.current && on());
  };

  // how it ended, and what the CLI printed meanwhile
  const stepNow = useRef(step);
  stepNow.current = step;
  useEffect(() => {
    const mine = (id: string) => id === account.current?.id;
    const at = () => stepNow.current;
    const offs = [
      onLoginStatus(({ id, ok }) => {
        if (!mine(id)) return;
        // signed in after all: never an account to clear away
        if (ok) stays(account.current);
        if (at().p !== "web" && at().p !== "terminal") return;
        if (ok) done(at());
        else if (at().p === "web") fail(at(), arrived.current ? undefined : new Error(tr.current("signIn.fail.start")));
      }),
      onLoginUrl(({ id, url, manual }) => {
        if (!mine(id)) return;
        arrived.current = true;
        setPage((c) => ({ url, code: c?.code ?? null, opened: true, manual }));
      }),
      onLoginCode(({ id, code }) => {
        if (!mine(id)) return;
        arrived.current = true;
        setPage((c) => ({ url: c?.url ?? "", opened: true, manual: c?.manual, code }));
      }),
      // the account was here already (App says so): nothing to add
      onProfileMerged(({ id }) => {
        if (!mine(id)) return;
        account.current = null;
        live.current.onClose();
      }),
    ];
    return () => {
      offs.forEach((o) => void o.then((f) => f()));
    };
  }, []);

  // a terminal says nothing when it is done: the account's name does
  const hadName = !!p.profiles.find((x) => x.id === account.current?.id)?.account_hint;
  const [nameless, setNameless] = useState(false);
  useEffect(() => {
    if (step.p !== "terminal") return;
    setNameless(!hadName);
    const h = setInterval(() => void live.current.onRefresh().catch(() => {}), 2000);
    return () => clearInterval(h);
  }, [step.p]);
  useEffect(() => {
    if (step.p === "terminal" && nameless && hadName) done(step);
  }, [hadName, nameless, step.p]);

  // a CLI installed by hand from its guide: looked for again on the way back
  const byHand = step.p === "pre" && !!gate.status && !gate.status.ready && !gate.status.auto;
  const look = gate.refresh;
  useEffect(() => {
    if (!byHand) return;
    const on = () => void look();
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [byHand, look]);

  // the services, once the CLI is there
  const load = async (who: Provider) => {
    const n = run.current;
    setServices(null);
    const id = await ensure(who);
    if (n !== run.current) return;
    const list = id ? await api.serviceLoginList(id).catch(() => null) : null;
    if (n === run.current) setServices({ provider: who, list });
  };
  useEffect(() => {
    if (step.p !== "list" || !gate.status) return;
    if (!gate.status.ready) go({ p: "pre", provider: step.provider });
    else if (services?.provider !== step.provider || !services.list) void load(step.provider);
  }, [step, gate.status?.ready]);

  // the mark travels from its tile; the keyboard goes to what comes next
  useLayoutEffect(() => {
    const el = face.current;
    const mark = el?.querySelector<HTMLElement>("[data-mark]");
    const a = from.current;
    from.current = null;
    if (a && mark && !reducedMotion()) {
      const b = mark.getBoundingClientRect();
      mark.animate(
        [{ transform: `translate(${a.left + a.width / 2 - b.left - b.width / 2}px,${a.top + a.height / 2 - b.top - b.height / 2}px) scale(${a.height / b.height})` }, { transform: "none" }],
        { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
    (el?.querySelector<HTMLElement>("[data-first]") ?? el)?.focus({ preventScroll: true });
    // (Start is asleep until the CLI was looked for: no focus goes there before)
  }, [step.p, !!page, step.p === "pre" && !!gate.status]);

  const name = service ? rowName(service, step.p === "key" || (step.p === "done" && !service.web) ? "key" : "web") : provider ? tileName(provider) : "";
  const host = provider ? tileName(provider) : "";
  const linkTerminal = provider && provider !== "antigravity";

  const body = (): ReactNode => {
    switch (step.p) {
      case "pick":
        return (
          <>
            <header className="pr-10">
              <DialogTitle className="text-display leading-[26px] font-semibold tracking-tight">{t("signIn.title")}</DialogTitle>
              <DialogDescription className="mt-0.5 text-body">{t("signIn.desc")}</DialogDescription>
            </header>
            <div
              className="absolute inset-x-0 grid grid-cols-4"
              style={{ top: TILES_TOP - PAD }}
              onPointerLeave={() => setLight(null)}
              onBlur={() => setLight(null)}
            >
              {TILES.map((x, i) => {
                const lit = (e: { currentTarget: HTMLElement }) => {
                  const el = e.currentTarget;
                  setLight({ x: PAD + el.offsetLeft, y: TILES_TOP + el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
                };
                return (
                  <ServiceTile
                    key={x.provider}
                    tile={x}
                    state={tileState(x.provider, p.profiles, p.sessions)}
                    first={i === 0}
                    className="h-[140px]"
                    onPointerEnter={lit}
                    onFocus={(e) => e.currentTarget.matches(":focus-visible") && lit(e)}
                    onClick={(e) => {
                      from.current = e.currentTarget.querySelector("[data-logo]")?.getBoundingClientRect() ?? null;
                      go(firstStep(x.provider));
                    }}
                  />
                );
              })}
            </div>
          </>
        );

      case "pre": {
        const st = gate.status;
        const manual = !!st && !st.ready && !st.auto;
        const signed = p.profiles.some((a) => a.provider === step.provider && a.account_hint && !a.endpoint);
        const title: I18nKey = fixed?.account_hint ? "signIn.pre.again" : signed && !fixed ? "signIn.pre.more" : "signIn.pre.title";
        return (
          <Panel
            mark={<Mark provider={step.provider} size={40} />}
            title={t(title, { name })}
            text={
              <>
                {t(step.provider === "grok" && grok2 ? "signIn.pre.grok2" : PRE[step.provider], { name })}
                {FAQ[step.provider] && (
                  <>
                    {" "}
                    <FaqLink id={FAQ[step.provider]!} />
                  </>
                )}
                {st && !st.ready && <span className="mt-2 block">{st.path && st.node_need ? gateText.body : t(manual ? "signIn.pre.manual" : "signIn.pre.install", { name: providerName(step.provider) })}</span>}
              </>
            }
            onBack={() => void back()}
            backLabel={fixed ? t("signIn.cancel") : undefined}
          >
            <Foot>
              {!fixed && ENDPOINT_PROVIDERS.includes(step.provider) && (
                <Button
                  variant="ghost"
                  onClick={async () => {
                    const id = await ensure(step.provider, true);
                    if (!id || !account.current) return; // (a second click)
                    const isNew = account.current.made;
                    account.current = null;
                    p.onClose();
                    p.onEndpoint(id, isNew);
                  }}
                >
                  {t("signIn.pre.endpoint")}
                </Button>
              )}
              {manual ? (
                <Button data-first onClick={() => void api.openUrl(INSTALL[step.provider].url).catch(() => {})}>
                  {t("signIn.pre.guide")}
                </Button>
              ) : (
                <Button data-first disabled={!st} onClick={() => start(step.provider)}>
                  {t(!st || st.ready ? (isHost(step.provider) ? "signIn.pre.installGo" : "signIn.pre.start") : isHost(step.provider) ? "signIn.pre.installGo" : "signIn.pre.installStart")}
                </Button>
              )}
            </Foot>
          </Panel>
        );
      }

      case "install":
        return (
          <Panel
            mark={<Mark provider={step.provider} size={40} />}
            title={t(gateText.error ? "signIn.install.failed" : "signIn.install.title", { name: providerName(step.provider) })}
            text={gateText.error ? undefined : t(isHost(step.provider) ? "signIn.install.bodyHost" : "signIn.install.body")}
            onBack={() => void back()}
          >
            <div className="mt-6 max-w-[420px] text-label">
              {gateText.error ? (
                <NoteLine tone="bad" textClassName="line-clamp-4">
                  {gateText.error}
                </NoteLine>
              ) : (
                gateText.stage && <InstallProgress stage={gateText.stage} track={gateText.track} />
              )}
            </div>
            {gateText.error && (
              <Foot>
                <Button data-first onClick={() => start(step.provider)}>
                  {t("signIn.retry")}
                </Button>
              </Foot>
            )}
          </Panel>
        );

      case "list":
        return (
          <ServiceList
            host={host}
            list={services?.provider === step.provider ? services : null}
            onBack={() => void back()}
            backLabel={fixed ? t("signIn.cancel") : undefined}
            onRetry={() => void load(step.provider)}
            onTerminal={() => void openTerminal(step.provider)}
            onPick={(r, el) => {
              from.current = el;
              go({ p: r.way === "web" ? "ask" : "key", provider: step.provider, service: r.service });
            }}
          />
        );

      case "ask":
        return (
          <Panel
            mark={<ServiceMark row={rowOf(step.service, "web")} host={step.provider} />}
            title={t("signIn.pre.title", { name })}
            text={`${t("signIn.ask.body", { name, host, page: pageOf(step.service.id, name) })}${showsCode(step.provider, step.service.id) ? ` ${t("signIn.ask.code")}` : ""}${step.service.has === "key" ? ` ${t("signIn.ask.replaces", { host })}` : ""}`}
            onBack={() => void back()}
          >
            <Foot>
              <Button data-first onClick={() => void begin(step.provider, step.service)}>
                {t("signIn.pre.start")}
              </Button>
            </Foot>
          </Panel>
        );

      case "key":
        return (
          <KeyForm
            key={step.service.id}
            service={step.service}
            name={name}
            host={host}
            mark={<ServiceMark row={rowOf(step.service, "key")} host={step.provider} />}
            billing={p.billing}
            onBack={() => void back()}
            onSave={async (key, allow) => {
              const n = run.current;
              const id = await ensure(step.provider);
              if (!id) return false;
              const a = account.current;
              await began(api.serviceLoginKey(id, step.service.id, key));
              stays(a); // the key is in: whatever comes next, the account stays
              forgetModels(id);
              if (allow) await p.onAllowBilling().catch((e) => toastError(e));
              await p.onRefresh().catch(() => {});
              if (n === run.current) done({ ...step, service: { ...step.service, web: false } });
              return true;
            }}
          />
        );

      case "web": {
        const pageName = service ? pageOf(service.id, name) : step.provider === "grok" && grok2 ? PAGE_OF.cursor : PAGE_OF[step.provider];
        const mark = service ? <ServiceMark row={rowOf(service, "web")} host={step.provider} /> : <Mark provider={step.provider} size={40} />;
        const waiting = t(finishing ? "signIn.web.finishing" : "signIn.web.waiting");
        const trouble = linkTerminal && !finishing && (
          <QuietLink onClick={() => void openTerminal(step.provider)}>{t(page?.code ? "signIn.code.trouble" : "signIn.web.trouble")}</QuietLink>
        );
        if (!page) {
          return <Panel mark={mark} title={t("signIn.web.opening")} onBack={() => void back()} backLabel={t("signIn.cancel")} wait={waiting} extra={trouble} />;
        }
        const reopen = () => {
          void api.openUrl(page.url).catch(() => {});
          setPage({ ...page, opened: true });
        };
        if (page.code) {
          // Grok 2 shows its code only to be compared; its address doesn't hold it
          const same = page.url.includes(page.code) || (step.provider === "grok" && grok2);
          return (
            <Panel
              mark={mark}
              title={t(same ? "signIn.code.same" : "signIn.code.title", { page: pageName })}
              text={t(same ? "signIn.code.sameBody" : "signIn.code.body")}
              onBack={() => void back()}
              backLabel={t("signIn.cancel")}
              wait={finishing ? waiting : page.opened ? t("signIn.code.waiting") : undefined}
              extra={page.opened && trouble}
            >
              <div className="mt-5">
                <DotCode code={page.code} />
              </div>
              <Foot>
                {page.opened && page.url && (
                  <Button variant="secondary" onClick={reopen}>
                    {t("signIn.web.reopen")}
                  </Button>
                )}
                {!same ? <CopyCode code={page.code} then={page.opened ? undefined : reopen} /> : !page.opened && (
                  <Button data-first onClick={reopen}>
                    {t("signIn.code.open")}
                  </Button>
                )}
              </Foot>
            </Panel>
          );
        }
        return (
          <Panel mark={mark} title={t("signIn.web.title")} text={t("signIn.web.body", { page: pageName })} onBack={() => void back()} backLabel={t("signIn.cancel")} wait={waiting} extra={trouble}>
            {!page.manual && page.url && (
              <Foot>
                <Button data-first variant="secondary" onClick={reopen}>
                  {t("signIn.web.reopen")}
                </Button>
              </Foot>
            )}
          </Panel>
        );
      }

      case "terminal":
        return (
          <Panel
            mark={<Mark provider={step.provider} size={40} />}
            title={t("signIn.term.title")}
            text={t(step.provider === "pi" ? "signIn.term.pi" : "signIn.term.body")}
            onBack={() => void back()}
            wait={nameless ? t("signIn.web.waiting") : undefined}
          >
            {hadName && (
              <Foot>
                <Button data-first onClick={() => p.onClose()}>
                  {t("signIn.finish")}
                </Button>
              </Foot>
            )}
          </Panel>
        );

      case "fail":
        return (
          <Panel
            mark={service ? <ServiceMark row={rowOf(service, "web")} host={step.provider} /> : <Mark provider={step.provider} size={40} />}
            title={t("signIn.fail.title")}
            text={failed ?? t("signIn.fail.body")}
            onBack={() => void back()}
          >
            <Foot>
              {linkTerminal && (
                <Button variant="ghost" onClick={() => void openTerminal(step.provider)}>
                  {t("signIn.fail.terminal")}
                </Button>
              )}
              <Button data-first onClick={() => void begin(step.provider, service)}>
                {t("signIn.retry")}
              </Button>
            </Foot>
          </Panel>
        );

      case "done":
        return (
          <Panel
            mark={service ? <ServiceMark row={rowOf(service, service.web ? "web" : "key")} host={step.provider} /> : <Mark provider={step.provider} size={40} />}
            tick
            title={t(service && !service.web ? "signIn.done.key" : "signIn.done.title", { name })}
            text={service ? t(service.web ? "signIn.done.host" : "signIn.done.keyBody", { name, host }) : t("signIn.done.body")}
          >
            <Foot>
              {isHost(step.provider) ? (
                <Button variant="ghost" onClick={() => go({ p: "list", provider: step.provider })}>
                  {t("signIn.done.moreService")}
                </Button>
              ) : (
                !fixed && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      account.current = null;
                      go({ p: "pick" });
                    }}
                  >
                    {t("signIn.done.more")}
                  </Button>
                )
              )}
              <Button data-first onClick={close}>
                {t("signIn.finish")}
              </Button>
            </Foot>
          </Panel>
        );
    }
  };

  return (
    <div ref={face} tabIndex={-1} data-step={step.p} className="relative overflow-hidden rounded-[inherit] outline-none" style={{ height: HEIGHT, padding: PAD }}>
      <SignInDots x0={DOT_X} y0={DOT_Y} light={light} awake={step.p === "web" || step.p === "terminal" || (step.p === "install" && !gateText.error)} />
      {/* (keyed: a step's own fields and focus start afresh) */}
      <div key={step.p} className="relative flex h-full flex-col">
        {body()}
      </div>
      <DialogClose
        aria-label={t("dialog.close")}
        className="absolute top-[31px] right-7 grid size-7 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-4" aria-hidden />
      </DialogClose>
    </div>
  );
}

const rowOf = (s: SignInService, way: "web" | "key"): ServiceRow => serviceRows([{ ...s, web: way === "web", key: way === "key" }])[way][0];
const rowName = (s: SignInService, way: "web" | "key") => rowOf(s, way).name;

/** One step: the mark, the heading and the first line always in the same
 *  place, Back at the bottom left, what goes on at the bottom right. */
function Panel(p: {
  mark: ReactNode;
  tick?: boolean;
  title: string;
  text?: ReactNode;
  /** said beside the app's moving mark */
  wait?: string;
  /** a quiet way out, under it */
  extra?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div data-mark className="relative h-10 w-max shrink-0">
        {p.mark}
        {p.tick && (
          <span className="absolute -right-2 -bottom-2 grid size-[22px] place-items-center rounded-full bg-primary text-primary-foreground ring-[3px] ring-background">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
        )}
      </div>
      <DialogTitle className="mt-6 text-display leading-[26px] font-semibold tracking-tight">{p.title}</DialogTitle>
      <DialogDescription asChild>
        <div className="mt-1.5 max-w-[460px] text-body leading-5 text-pretty text-muted-foreground">{p.text}</div>
      </DialogDescription>
      {p.children}
      {p.wait && (
        <div role="status" className="mt-5 flex items-center gap-2.5 text-body text-muted-foreground">
          <DotMatrixLoader size={18} label="" />
          {p.wait}
        </div>
      )}
      {p.extra && <div className="mt-3">{p.extra}</div>}
      {p.onBack && (
        <Button variant="ghost" className="mt-auto -ml-4 self-start text-muted-foreground" onClick={p.onBack}>
          {p.backLabel ?? t("signIn.back")}
        </Button>
      )}
    </>
  );
}

/** the buttons that go on, on Back's line */
const Foot = ({ children }: { children: ReactNode }) => <div className="absolute right-0 bottom-0 z-10 flex items-center gap-2">{children}</div>;

function QuietLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="cursor-pointer rounded text-left text-label text-muted-foreground underline decoration-foreground/25 underline-offset-[3px] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

/** a service's own mark where the app has it, else the CLI it goes through */
function ServiceMark({ row, host }: { row: ServiceRow; host: Provider }) {
  return <Mark provider={row.mark ?? host} size={40} />;
}

function CopyCode({ code, then }: { code: string; then?: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const h = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(h);
  }, [copied]);
  return (
    <Button
      data-first
      onClick={() => {
        void navigator.clipboard
          .writeText(code)
          .then(() => setCopied(true))
          .catch(() => {})
          .finally(then);
      }}
    >
      {t(then ? "signIn.code.copyOpen" : copied ? "signIn.code.copied" : "signIn.code.copy")}
    </Button>
  );
}

function ServiceList(p: {
  host: string;
  /** null while it loads; `list` null = it didn't */
  list: { list: SignInService[] | null } | null;
  onPick: (row: ServiceRow, mark: DOMRect | null) => void;
  onBack: () => void;
  backLabel?: string;
  onRetry: () => void;
  onTerminal: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => serviceRows(p.list?.list ?? []), [p.list]);
  const web = findRows(rows.web, q);
  const key = findRows(rows.key, q);
  useEffect(() => {
    if (p.list?.list) field.current?.focus({ preventScroll: true });
  }, [!!p.list?.list]);
  const row = (r: ServiceRow) => (
    <button
      key={r.way + r.service.id}
      type="button"
      data-service={r.service.id}
      onClick={(e) => p.onPick(r, r.way === "web" ? (e.currentTarget.querySelector("[data-logo]")?.getBoundingClientRect() ?? null) : null)}
      className="group flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-body outline-none [content-visibility:auto] [contain-intrinsic-size:auto_36px] hover:bg-accent focus-visible:bg-accent"
    >
      {r.way === "web" && (
        <span data-logo className="grid size-4 shrink-0 place-items-center">
          {r.mark ? <ProviderLogo provider={r.mark} className="size-4" /> : <Globe className="size-4 text-muted-foreground" aria-hidden />}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
      {r.desc && <span className="shrink-0 text-label text-muted-foreground">{t(r.desc)}</span>}
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100" aria-hidden />
    </button>
  );
  return (
    <>
      <DialogTitle className="pr-10 text-display leading-[26px] font-semibold tracking-tight">{t("signIn.list.title", { name: p.host })}</DialogTitle>
      <DialogDescription className="sr-only">{t("signIn.desc")}</DialogDescription>
      {!p.list ? (
        <div role="status" className="mt-6 flex items-center gap-2.5 text-body text-muted-foreground">
          <DotMatrixLoader size={18} label="" />
          {t("signIn.list.loading")}
        </div>
      ) : !p.list.list ? (
        <div className="mt-6 flex items-center gap-3 text-body">
          <span className="text-muted-foreground">{t("signIn.list.failed")}</span>
          <Button size="sm" variant="secondary" onClick={p.onRetry}>
            {t("signIn.retry")}
          </Button>
        </div>
      ) : (
        <>
          <div className="relative mt-4 shrink-0">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input ref={field} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("signIn.list.search")} aria-label={t("signIn.list.search")} className="bg-background pl-9" />
          </div>
          <div className="-mx-2.5 mt-2 mb-3 min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]" style={{ maskImage: "linear-gradient(#000 calc(100% - 28px),transparent)" }}>
            {web.map(row)}
            {key.length > 0 && !q.trim() && <div className="px-2.5 pt-3 pb-1 text-label text-muted-foreground">{t("signIn.list.key")}</div>}
            {key.map(row)}
            {!web.length && !key.length && (
              <div className="flex items-center gap-3 px-2.5 py-3 text-body">
                <span className="text-muted-foreground">{t("signIn.list.none", { q: q.trim() })}</span>
                <QuietLink
                  onClick={() => {
                    setQ("");
                    field.current?.focus();
                  }}
                >
                  {t("signIn.list.all")}
                </QuietLink>
              </div>
            )}
            <div className="h-7" />
          </div>
        </>
      )}
      <div className="mt-auto flex shrink-0 items-center justify-between">
        <Button variant="ghost" className="-ml-4 text-muted-foreground" onClick={p.onBack}>
          {p.backLabel ?? t("signIn.back")}
        </Button>
        <QuietLink onClick={p.onTerminal}>{t("signIn.list.terminal")}</QuietLink>
      </div>
    </>
  );
}

function KeyForm(p: {
  service: SignInService;
  name: string;
  host: string;
  mark: ReactNode;
  billing: boolean;
  onBack: () => void;
  /** throws when it couldn't be saved */
  onSave: (key: string, allow: boolean) => Promise<boolean>;
}) {
  const t = useT();
  const [error, setError] = useState<I18nKey | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const url = keyPage(p.service.id);
  const asks = p.service.switch && !p.billing;
  const { plan } = p.service;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const key = field.current?.value.trim() ?? "";
    const wrong: I18nKey | null = !key ? "signIn.key.empty" : /\s/.test(key) ? "signIn.key.spaces" : asks && !box.current?.checked ? "signIn.key.tick" : null;
    setError(wrong);
    if (wrong) return (wrong === "signIn.key.tick" ? box : field).current?.focus();
    setBusy(true);
    const ok = await p.onSave(key, asks).catch(() => false);
    setBusy(false);
    if (!ok) setError("signIn.key.failed");
  };
  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="contents">
      <Panel mark={p.mark} title={t("signIn.key.title", { name: p.name })} text={t("signIn.key.body", { host: p.host })} onBack={busy ? undefined : p.onBack}>
        <Input
          ref={field}
          data-first
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("signIn.key.placeholder")}
          aria-label={t("signIn.key.placeholder")}
          aria-invalid={error === "signIn.key.empty" || error === "signIn.key.spaces" || undefined}
          onChange={() => setError(null)}
          className="mt-5 h-9 shrink-0 bg-background"
        />
        {url && (
          <div className="mt-2.5">
            <QuietLink onClick={() => void api.openUrl(url).catch(() => {})}>{t("signIn.key.get", { name: p.name })}</QuietLink>
          </div>
        )}
        {asks ? (
          <label className="mt-4 flex max-w-[460px] cursor-pointer items-start gap-2.5 text-body leading-5">
            <Checkbox ref={box} className="mt-[3px]" onChange={() => setError(null)} />
            {t(plan ? "signIn.key.consentPlan" : "signIn.key.consent", { name: p.name, host: p.host })}
          </label>
        ) : (
          <div className="mt-4 text-body text-muted-foreground">{t(plan ? "signIn.key.plan" : "signIn.key.pays", { name: p.name })}</div>
        )}
        {/* (one line for both: two pushed Back down) */}
        {!error && p.service.has === "web" && (
          <NoteLine className="mt-3">{t("signIn.key.replaces", { name: rowName(p.service, "web"), host: p.host })}</NoteLine>
        )}
        <div role="alert" className={error ? "mt-3" : undefined}>
          {error && <NoteLine tone="bad">{t(error)}</NoteLine>}
        </div>
        <Foot>
          <Button type="submit" disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" aria-hidden />}
            {t(busy ? "signIn.key.connecting" : "signIn.key.connect")}
          </Button>
        </Foot>
      </Panel>
    </form>
  );
}
