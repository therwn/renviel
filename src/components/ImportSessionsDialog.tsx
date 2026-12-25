import { useEffect, useMemo, useState } from "react";
import { History, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { api, Profile, Provider, Session, TerminalSession } from "../api";
import { resolveLang, useT } from "../i18n";
import { baseName } from "@/lib/platform";
import { filterSessions, fmtSize, importMode, importTarget, importTargets } from "@/lib/import-sessions";
import { providerName } from "../providers";
import { ProviderLogo } from "./Sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { accountDetail, accountName } from "@/lib/account-name";
import { NoteLine } from "./NoteLine";

const FILTERS: ("all" | Provider)[] = ["all", "claude", "codex"];

/** "Continue a terminal session": the conversations started with Claude Code
 *  or Codex outside Renviel, offered newest first. One click brings one in as
 *  a session of the chosen account (backend: import_sessions.rs) — the same
 *  provider's CLI resumes its own transcript, another provider carries on
 *  from a handoff note. */
export function ImportSessionsDialog({
  open,
  onOpenChange,
  profiles,
  language,
  onImported,
  onOpenSession,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  profiles: Profile[];
  language?: string | null;
  /** the session that was made (the caller shows it) */
  onImported: (s: Session) => void;
  /** an already imported one: take the person there */
  onOpenSession: (id: string) => void;
}) {
  const t = useT();
  const [list, setList] = useState<TerminalSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | Provider>("all");
  const [choice, setChoice] = useState("auto");
  // resume the CLI's own session when the account is of the same provider
  const [native, setNative] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const targets = importTargets(profiles);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setList(null);
    setError(null);
    setQuery("");
    setBusy(null);
    api
      .listTerminalSessions()
      .then((l) => alive && setList(l))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [open]);

  const shown = useMemo(() => filterSessions(list ?? [], query, filter), [list, query, filter]);
  const when = (sec: number) =>
    new Date(sec * 1000).toLocaleDateString(resolveLang(language), { year: "numeric", month: "short", day: "numeric" });

  const run = async (row: TerminalSession) => {
    const target = importTarget(row, profiles, choice);
    if (!target || busy) return;
    setBusy(row.id);
    try {
      const s = await api.importTerminalSession(row.provider, row.id, target.id, native);
      onOpenChange(false);
      onImported(s);
    } catch (e) {
      toast.error(t("ws.import.failed", { error: String(e) }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="size-4" /> {t("ws.import.title")}
          </DialogTitle>
          <DialogDescription>{t("ws.import.desc")}</DialogDescription>
        </DialogHeader>
        {targets.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-body text-muted-foreground">
            {t("ws.import.noAccount")}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-40 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("ws.import.search")}
                  aria-label={t("ws.import.search")}
                  className="h-8 pl-8 text-body"
                />
              </div>
              <div className="flex gap-1" role="group" aria-label={t("ws.import.title")}>
                {FILTERS.map((f) => (
                  <Button
                    key={f}
                    size="sm"
                    variant={filter === f ? "secondary" : "ghost"}
                    className="h-8 px-2.5 text-label"
                    aria-pressed={filter === f}
                    onClick={() => setFilter(f)}
                  >
                    {f === "all" ? t("ws.import.all") : providerName(f)}
                  </Button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2 text-label text-muted-foreground">
              <span className="shrink-0">{t("ws.import.with")}</span>
              <Select value={choice} onValueChange={setChoice}>
                <SelectTrigger size="sm" className="w-full max-w-xs" aria-label={t("ws.import.with")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t("ws.import.auto")}</SelectItem>
                  {targets.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <ProviderLogo provider={p.provider} />
                      {accountName(p)}
                      {accountDetail(p, targets) && <span className="text-muted-foreground">· {accountDetail(p, targets)}</span>}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex cursor-pointer items-start gap-2 text-label text-muted-foreground">
              <Checkbox
                checked={native}
                onChange={(e) => setNative(e.target.checked)}
                className="mt-0.5"
              />
              <span>{t("ws.import.nativeOpt")}</span>
            </label>
            <ScrollArea className="max-h-[46vh] rounded-lg border border-border">
              {list === null && !error && (
                <div className="flex items-center justify-center gap-2 px-3 py-8 text-body text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" /> {t("ws.import.loading")}
                </div>
              )}
              {error && <NoteLine className="justify-center px-3 py-6">{t("ws.import.err", { error })}</NoteLine>}
              {list !== null && shown.length === 0 && (
                <p className="px-3 py-8 text-center text-body text-muted-foreground">
                  {list.length === 0 ? t("ws.import.empty") : t("ws.import.none")}
                </p>
              )}
              <ul className="divide-y divide-border">
                {shown.map((row) => {
                  const target = importTarget(row, profiles, choice);
                  const mode = importMode(row, target, native);
                  const done = row.imported_as != null;
                  return (
                    <li key={`${row.provider}:${row.id}`} className="flex items-center gap-3 px-3 py-2.5">
                      <ProviderLogo provider={row.provider} className="size-5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body font-medium" title={row.title}>
                          {row.title}
                        </div>
                        <div className="truncate text-label text-muted-foreground" title={row.cwd}>
                          {baseName(row.cwd) || row.cwd} · {when(row.updated_at)} · {fmtSize(row.size)}
                          {!done && target && (
                            <span className="ml-1.5">
                              · {mode === "native" ? t("ws.import.native") : t("ws.import.note")}
                            </span>
                          )}
                        </div>
                      </div>
                      {done ? (
                        row.imported_as ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 shrink-0 px-2 text-label"
                            onClick={() => {
                              onOpenChange(false);
                              onOpenSession(row.imported_as!);
                            }}
                          >
                            {t("ws.import.open")}
                          </Button>
                        ) : (
                          <span className="shrink-0 px-2 text-label text-muted-foreground">{t("ws.import.done")}</span>
                        )
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 gap-1 px-2.5 text-label"
                          disabled={!target || busy !== null}
                          onClick={() => void run(row)}
                        >
                          {busy === row.id && <Loader2 className="size-3 animate-spin" />}
                          {busy === row.id ? t("ws.import.working") : t("ws.import.action")}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </ScrollArea>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
