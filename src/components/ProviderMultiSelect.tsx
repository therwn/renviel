import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import type { Provider } from "../api";
import type { I18nKey } from "../i18n";
import { providerName } from "../providers";
import { cn } from "@/lib/utils";
import { enterKey } from "@/lib/ime";
import { foldCase, foldIncludes } from "@/lib/search";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ProviderLogo } from "./Sidebar";

// Settings → Usage's provider filter: one field holding the picked
// providers as removable chips and a search box, and a panel under it listing
// every provider with a tick on the picked ones. Nothing picked = all. Built on
// Radix Popover + CSS (`.ms-chip`, `.ms-panel` in styles.css), no motion lib.
//
// Keys, in the box: ↑ / ↓ move, Enter picks or unpicks, Backspace on an empty
// box removes the last chip, Esc closes the panel (a second Esc, Settings).

/** chips shown in the field; the rest go behind "+N" */
const CHIPS = 2;

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

export function ProviderMultiSelect({
  value,
  providers,
  accountCount,
  onChange,
  T,
}: {
  /** the picked providers; empty = all */
  value: Provider[];
  providers: Provider[];
  accountCount: (p: Provider) => number;
  onChange: (v: Provider[]) => void;
  T: Tr;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const q = foldCase(query.trim());
    return q ? providers.filter((p) => foldIncludes(providerName(p), q) || foldIncludes(p, q)) : providers;
  }, [providers, query]);

  const toggle = (p: Provider) => {
    const next = value.includes(p) ? value.filter((x) => x !== p) : [...value, p];
    // every provider picked is the same as none: the chips go and "All" shows
    onChange(next.length === providers.length ? [] : providers.filter((x) => next.includes(x)));
    setQuery("");
  };
  // the field holds two chips at most, so it doesn't keep growing; the rest
  // sit behind "+N", which lists them (each removable) where it was clicked
  const chip = (p: Provider) => (
    <span
      key={p}
      className="ms-chip inline-flex h-5 max-w-28 items-center gap-1 rounded-md bg-foreground/[0.08] pl-1.5 pr-0.5 text-caption font-medium"
    >
      <ProviderLogo provider={p} className="size-3 shrink-0" />
      <span className="truncate">{providerName(p)}</span>
      <button
        type="button"
        aria-label={T("settings.usage.removeProvider", { name: providerName(p) })}
        onClick={() => onChange(value.filter((x) => x !== p))}
        className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
  useEffect(() => {
    if (value.length <= CHIPS) setMoreOpen(false);
  }, [value.length]);
  const show = () => {
    setOpen(true);
    input.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      const n = shown.length;
      if (n) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (enterKey(e)) {
      e.preventDefault();
      if (!open) return setOpen(true);
      const p = shown[Math.min(active, shown.length - 1)];
      if (p) toggle(p);
    } else if (e.key === "Backspace" && !query && value.length) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div
          ref={field}
          role="group"
          aria-label={T("settings.history.filterAria")}
          onMouseDown={(e) => {
            // the field is one big target: chips, gaps and the box all open it
            if (e.target instanceof HTMLElement && e.target.closest("button")) return;
            e.preventDefault();
            show();
          }}
          className={cn(
            "flex min-h-8 w-fit min-w-40 max-w-[min(100%,20rem)] cursor-text items-center gap-1 rounded-lg border border-border bg-background/40 py-1 pl-1.5 pr-1 transition-[border-color,box-shadow]",
            open && "border-ring/60 ring-2 ring-ring/20"
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {value.slice(0, CHIPS).map(chip)}
            {value.length > CHIPS && (
              <Popover open={moreOpen} onOpenChange={setMoreOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={T("settings.usage.moreProviders", { n: value.length - CHIPS })}
                    className="ms-chip inline-flex h-5 items-center rounded-md bg-foreground/[0.08] px-1.5 text-caption font-medium tabular-nums text-muted-foreground transition-colors hover:bg-foreground/[0.14] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-foreground/[0.14] data-[state=open]:text-foreground"
                  >
                    +{value.length - CHIPS}
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  sideOffset={6}
                  onOpenAutoFocus={(e) => e.preventDefault()}
                  className="ms-panel flex w-auto max-w-64 flex-wrap gap-1 rounded-xl p-1.5"
                >
                  {value.slice(CHIPS).map(chip)}
                </PopoverContent>
              </Popover>
            )}
            <input
              ref={input}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onKeyDown={onKeyDown}
              role="combobox"
              // its placeholder goes once a chip is picked: a name of its own
              aria-label={T("settings.usage.providers")}
              aria-expanded={open}
              aria-autocomplete="list"
              aria-controls="usage-provider-list"
              placeholder={value.length ? "" : T("settings.usage.allProviders")}
              size={1}
              // with chips the box is only as wide as what is typed (plus the
              // caret), so the field ends right after the last chip
              style={value.length ? { width: `calc(${query.length}ch + 2px)` } : undefined}
              className={cn(
                "h-5 min-w-0 bg-transparent text-label outline-none placeholder:text-muted-foreground",
                value.length ? "-ml-0.5 px-0" : "w-28 flex-1 px-1"
              )}
            />
          </div>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            onClick={() => (open ? setOpen(false) : show())}
            className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <ChevronsUpDown className="size-3.5" />
          </button>
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        // the box keeps the focus: typing goes on filtering the list
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (field.current?.contains(e.target as Node)) e.preventDefault();
        }}
        className="ms-panel w-(--radix-popover-trigger-width) min-w-52 rounded-xl p-1"
      >
        <div id="usage-provider-list" role="listbox" aria-multiselectable className="max-h-64 overflow-y-auto">
          {shown.map((p, i) => {
            const on = value.includes(p);
            return (
              <div
                key={p}
                role="option"
                aria-selected={on}
                onMouseMove={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggle(p)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-body transition-colors",
                  i === active && "bg-accent",
                  !on && "text-muted-foreground",
                  on && "text-foreground"
                )}
              >
                <ProviderLogo provider={p} className="size-3.5 shrink-0" />
                <span className="flex-1 truncate">{providerName(p)}</span>
                <span className="w-5 shrink-0 text-right text-caption tabular-nums text-muted-foreground">
                  {accountCount(p) || ""}
                </span>
                <Check
                  className={cn("size-3.5 shrink-0 transition-[opacity,transform] duration-150", on ? "scale-100 opacity-100" : "scale-75 opacity-0")}
                  aria-hidden
                />
              </div>
            );
          })}
          {shown.length === 0 && (
            <p className="px-2 py-3 text-center text-label text-muted-foreground">{T("settings.usage.noMatch")}</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
