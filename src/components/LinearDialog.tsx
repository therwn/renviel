import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, MessageSquarePlus, Search } from "lucide-react";
import { toast } from "sonner";
import { api, LinearRow } from "../api";
import { currentLang, useT } from "../i18n";
import { cn } from "@/lib/utils";
import { agoText } from "@/lib/issues";
import { linearErrorText, linearKeyBad, linearPrompt } from "@/lib/linear";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NoteLine } from "./NoteLine";

// "Start from a Linear issue": the open issues of the person's Linear
// workspace (linear.rs — their own personal API key in the OS keychain,
// reads only), searchable, each with one way in: fill the open session's
// message with it. Nothing is sent: the person reads and sends. The key is
// typed here once and never comes back: the backend only says "connected".

const LINK = "https://linear.app/settings/account/security";

export function LinearDialog({
  open,
  onOpenChange,
  onFill,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** the prompt for the open session's composer */
  onFill: (prompt: string, issue: LinearRow) => void;
}) {
  const t = useT();
  // null = asking the backend; false = a key is needed
  const [connected, setConnected] = useState<boolean | null>(null);
  const [key, setKey] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [mine, setMine] = useState(false);
  const [rows, setRows] = useState<LinearRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) {
      // the typed key never outlives the dialog
      setKey("");
      setKeyError(null);
      setQuery("");
      setMine(false);
      setWorking(null);
      return;
    }
    let live = true;
    setConnected(null);
    void api
      .linearStatus()
      .then((c) => live && setConnected(c))
      .catch(() => live && setConnected(false));
    return () => {
      live = false;
    };
  }, [open]);

  // the list: once connected and as the search / filter change (typing waits a moment)
  useEffect(() => {
    if (!open || connected !== true) return;
    const n = ++seq.current;
    setRows(null);
    setError(null);
    const h = setTimeout(
      () => {
        api
          .linearIssues(query, mine)
          .then((r) => n === seq.current && setRows(r))
          .catch((e) => {
            if (n !== seq.current) return;
            setRows([]);
            setError(linearErrorText(e, t));
            // a key Linear no longer accepts: ask for another
            if (linearKeyBad(e)) setConnected(false);
          });
      },
      query ? 300 : 0
    );
    return () => clearTimeout(h);
    // `t` only changes with the language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, connected, query, mine]);

  const connect = async () => {
    if (!key.trim() || connecting) return;
    setConnecting(true);
    setKeyError(null);
    try {
      const who = await api.linearConnect(key.trim());
      setKey("");
      setConnected(true);
      toast.success(t("ws.linear.connected", { name: who.org ? `${who.name} · ${who.org}` : who.name }));
    } catch (e) {
      setKeyError(linearErrorText(e, t));
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    await api.linearDisconnect().catch(() => {});
    setConnected(false);
    setRows(null);
    toast.success(t("ws.linear.disconnected"));
  };

  const fill = async (row: LinearRow) => {
    if (working) return;
    setWorking(row.id);
    try {
      onFill(linearPrompt(await api.linearIssue(row.id), t), row);
    } catch (e) {
      toast.error(t("ws.linear.failed", { id: row.identifier, error: linearErrorText(e, t) }));
    } finally {
      setWorking(null);
    }
  };

  const lang = currentLang();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{connected === false ? t("ws.linear.connect.title") : t("ws.linear.title")}</DialogTitle>
          <DialogDescription>{connected === false ? t("ws.linear.connect.desc") : t("ws.linear.desc")}</DialogDescription>
        </DialogHeader>
        {connected === null ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : connected === false ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void connect();
            }}
          >
            <Input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="lin_api_…"
              aria-label={t("ws.linear.key")}
              autoComplete="off"
              spellCheck={false}
              autoFocus
              className="h-8 text-body md:text-body"
            />
            {keyError && <NoteLine tone="bad">{keyError}</NoteLine>}
            {error && !keyError && <p className="text-label text-muted-foreground">{error}</p>}
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void api.openUrl(LINK).catch(() => {})} className="flex items-center gap-1 text-label text-muted-foreground hover:text-foreground hover:underline">
                <ExternalLink className="size-3" aria-hidden />
                {t("ws.linear.connect.create")}
              </button>
              <span className="flex-1" />
              <Button type="submit" size="sm" disabled={!key.trim() || connecting}>
                {connecting && <Loader2 className="size-3.5 animate-spin" />}
                {t("ws.linear.connect")}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("ws.linear.search")}
                  aria-label={t("ws.linear.search")}
                  className="h-8 pl-8 text-body md:text-body"
                  autoFocus
                />
              </div>
              <button
                type="button"
                aria-pressed={mine}
                onClick={() => setMine((m) => !m)}
                className={cn(
                  "h-8 shrink-0 rounded-md border px-2.5 text-label transition-colors",
                  mine ? "border-ring bg-accent text-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                {t("ws.linear.mine")}
              </button>
            </div>
            <div className="-mx-1 min-h-[8rem] flex-1 overflow-y-auto px-1" aria-live="polite">
              {rows === null ? (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
                </div>
              ) : error ? (
                <p className="py-8 text-center text-body leading-relaxed text-muted-foreground">{error}</p>
              ) : rows.length === 0 ? (
                <p className="py-8 text-center text-body text-muted-foreground">{query || mine ? t("ws.linear.noMatch") : t("ws.linear.none")}</p>
              ) : (
                <ul className="flex flex-col gap-2 pb-1">
                  {rows.map((r) => {
                    const ago = agoText(r.updated_at, lang);
                    return (
                      <li key={r.id} className="rounded-lg border border-border px-3 py-2">
                        <div className="flex items-start gap-2">
                          <span className="mt-px shrink-0 font-mono text-label text-muted-foreground">{r.identifier}</span>
                          <button
                            type="button"
                            onClick={() => void api.openUrl(r.url).catch(() => {})}
                            title={t("ws.linear.openWeb")}
                            className="min-w-0 flex-1 text-left text-body font-medium leading-snug hover:underline"
                          >
                            {r.title}
                          </button>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                          <span className="rounded-full border border-border px-1.5 py-px text-caption">{r.state}</span>
                          {r.priority && r.priority !== "No priority" && <span>{r.priority}</span>}
                          {r.labels.slice(0, 3).map((l) => (
                            <span key={l} className="rounded-full border border-border px-1.5 py-px text-caption">
                              {l}
                            </span>
                          ))}
                          {r.assignee && <span className="truncate">@{r.assignee}</span>}
                          {ago && <span className="tabular-nums">· {ago}</span>}
                        </div>
                        <div className="mt-2">
                          <Button size="sm" variant="outline" className="h-7 text-label" disabled={!!working} onClick={() => void fill(r)}>
                            {working === r.id ? <Loader2 className="size-3.5 animate-spin" /> : <MessageSquarePlus className="size-3.5" />}
                            {t("ws.linear.fill")}
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="flex items-center gap-3 border-t border-border pt-2 text-label text-muted-foreground">
              <button type="button" onClick={() => setConnected(false)} className="hover:text-foreground hover:underline">
                {t("ws.linear.newKey")}
              </button>
              <button type="button" onClick={() => void disconnect()} className="hover:text-foreground hover:underline">
                {t("ws.linear.disconnect")}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
