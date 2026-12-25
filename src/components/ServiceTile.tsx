// A service to sign in with: its mark, the account's own name and what it takes.
// The tiles of Add account (SignInDialog) and of the tour's accounts step.
import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { Check } from "lucide-react";
import type { Profile, Provider } from "../api";
import { SIGN_IN_UNAVAILABLE, signedOutProfile } from "../providers";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import type { TILES } from "@/lib/sign-in";
import { ProviderLogo } from "./ProviderLogo";

/** what the tile says of the accounts there are: signed in, or signed out with
 *  its chats waiting (picking it signs that one in again) */
export const tileState = (provider: Provider, profiles: Profile[], sessions: { profile_id: string }[]) =>
  signedOutProfile(profiles, sessions, provider) ? "out" : profiles.some((p) => p.provider === provider && p.account_hint && !p.endpoint) ? "in" : undefined;

export function ServiceTile({
  tile,
  state,
  first,
  className,
  ...rest
}: ComponentProps<"button"> & { tile: (typeof TILES)[number]; state?: "in" | "out"; first?: boolean }) {
  const t = useT();
  const no = SIGN_IN_UNAVAILABLE[tile.provider];
  return (
    <button
      type="button"
      data-first={first || undefined}
      data-tile={tile.provider}
      disabled={!!no}
      title={no ? t(no) : undefined}
      className={cn(
        "group flex min-w-0 cursor-pointer flex-col items-center justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-50",
        className,
      )}
      {...rest}
    >
      <Mark provider={tile.provider} size={28} className="transition-transform duration-300 ease-out group-hover:-translate-y-0.5" />
      <span className="mt-3.5 text-body leading-[18px] font-medium">{tile.name}</span>
      <span className="mt-0.5 flex items-center gap-1 text-label leading-4 text-muted-foreground">
        {state === "in" && <Check className="size-3" strokeWidth={2.5} aria-hidden />}
        {t(state === "in" ? "signIn.connected" : state === "out" ? "signIn.signedOut" : tile.desc)}
      </span>
    </button>
  );
}

/* ── the parts ── */

/** A mark by what is drawn of it: the drawings carry different margins, which
 *  left one smaller than its neighbours and off the edge the words start on. */
export function Mark({ provider, size, className }: { provider: Provider; size: number; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const art = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = art.current;
    if (!box.current || !el) return;
    el.style.transform = "none";
    // (offsetWidth over the painted width: a dialog that is still zooming in)
    const o = el.getBoundingClientRect();
    const zoom = o.width / el.offsetWidth || 1;
    const parts = [...el.querySelectorAll("svg *, img")].map((x) => x.getBoundingClientRect()).filter((b) => b.width > 0);
    if (!parts.length) return;
    const left = Math.min(...parts.map((b) => b.left));
    const top = Math.min(...parts.map((b) => b.top));
    const w = (Math.max(...parts.map((b) => b.right)) - left) / zoom;
    const h = (Math.max(...parts.map((b) => b.bottom)) - top) / zoom;
    // as tall as the line, a wide one a little lower
    const k = Math.min((size * 0.92) / h, (size * 1.08) / w);
    box.current.style.width = `${w * k}px`;
    el.style.transform = `translate(${-((left - o.left) / zoom) * k}px,${(size - h * k) / 2 - ((top - o.top) / zoom) * k}px) scale(${k})`;
  }, [provider, size]);
  return (
    <span ref={box} data-logo className={cn("relative block shrink-0", className)} style={{ height: size, width: size }}>
      <span ref={art} className="absolute top-0 left-0 block origin-top-left" style={{ width: size, height: size }}>
        <ProviderLogo provider={provider} className="size-full" />
      </span>
    </span>
  );
}
