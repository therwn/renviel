import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api, BinaryStatus, McpServer, Profile, Provider } from "../api";
import { ProviderLogo } from "./Sidebar";
import { INSTALL } from "../providers";
import { accountLine, uniqueAccountName } from "@/lib/account-name";
import { useInstallsRunning } from "@/lib/installs";
export { INSTALL };
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { t } from "../i18n";
import { pickedAccounts, setReach } from "@/lib/mcp-access";
import { envFieldText, envFieldValue, isMcpSecretRef } from "@/lib/mcp-secrets";
import { useMissingMcpSecrets } from "@/hooks/useMissingMcpSecrets";

let seq = 0;
/** stable client-side row id (React keys must survive edits and deletes) */
export const uid = () => `r${++seq}`;

/** MCP server names become config keys / CLI flag values */
export const MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** a server name as Claude Code / codex spell it in tool ids and config
 *  keys (engine::mcp_tool_name) — `a.b` and `a_b` end up the same */
const mcpToolName = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");

/** a server row just added, nothing typed in it yet: no error shows on it,
 *  and Save leaves it out */
export const blankMcpServer = (s: McpServer): boolean =>
  !s.name.trim() && !s.command.trim() && !s.args.some((a) => a.trim()) && !Object.entries(s.env).some(([k, v]) => k.trim() || v.trim());

/** Validation problems for one server within the full list (empty = valid). */
export function mcpErrors(srv: McpServer, all: McpServer[], lang: string | null = "en"): string[] {
  const errs: string[] = [];
  const name = srv.name.trim();
  const other = all.find(
    (x) => x.name.trim() !== name && mcpToolName(x.name.trim()) === mcpToolName(name)
  );
  if (!name) errs.push(t(lang, "settings.mcp.err.nameRequired"));
  else if (!MCP_NAME_RE.test(name)) errs.push(t(lang, "settings.mcp.err.nameChars"));
  else if (all.filter((x) => x.name.trim() === name).length > 1)
    errs.push(t(lang, "settings.mcp.err.duplicate", { name }));
  else if (other) errs.push(t(lang, "settings.mcp.err.collision", { name, other: other.name.trim() }));
  if (!srv.command.trim()) errs.push(t(lang, "settings.mcp.err.commandRequired"));
  return errs;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-1 text-caption font-medium text-muted-foreground">
      {children}
    </div>
  );
}

/** `stored` = the keychain reference the row came with (the retired
 *  Postgres entry's DSN, lib/mcp-secrets.ts `mcpSecretArg`) */
type ArgRow = { id: string; v: string; stored?: string };
/** `stored` = the keychain reference the row came with (lib/mcp-secrets.ts) */
type EnvRow = { id: string; k: string; v: string; show: boolean; stored?: string };

/**
 * One MCP server. Args and env are edited as rows held in local state — the
 * old single-line inputs re-derived their text from the parsed value on every
 * keystroke, which ate spaces and any env token without '='. Parsed values
 * are pushed up on each change; blank rows stay local until filled in.
 */
/** Which accounts get a server: all (the default) or the ones picked — a
 *  server's tool definitions ride along with every request its CLIs make,
 *  so one only some accounts need costs the others tokens. */
function McpAccounts({
  server,
  accounts,
  lang,
  onChange,
}: {
  server: McpServer;
  accounts: Profile[];
  lang?: string;
  onChange: (reach: Pick<McpServer, "profiles" | "off">) => void;
}) {
  const T = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
  // null = every account (lib/mcp-access.ts); the + menu switches it per account too
  const picked = pickedAccounts(server, accounts);
  const none = picked?.length === 0;
  // limited to accounts that are gone: it reaches nobody now
  const orphaned = none && !!server.profiles?.length && !accounts.some((a) => server.profiles!.includes(a.id));
  const chip = (on: boolean) =>
    cn(
      "inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-label transition-colors",
      on ? "border-ring/50 bg-ring/10 text-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
    );
  return (
    <div className="mt-3">
      <FieldLabel>{T("settings.mcp.accounts")}</FieldLabel>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={chip(picked === null)} onClick={() => onChange({ profiles: [], off: [] })}>
          {T("settings.mcp.allAccounts")}
        </button>
        {accounts.map((a) => {
          const on = !!picked?.includes(a.id);
          return (
            <button
              key={a.id}
              type="button"
              aria-pressed={on}
              title={accountLine(a, accounts)}
              className={chip(on)}
              onClick={() => {
                // from "All accounts" the first pick limits it to that one
                if (picked === null) return onChange({ profiles: [a.id], off: [] });
                const { profiles, off } = setReach(server, a.id, !on);
                onChange({ profiles, off });
              }}
            >
              <ProviderLogo provider={a.provider} />
              {uniqueAccountName(a, accounts)}
            </button>
          );
        })}
      </div>
      <p className={cn("mt-1 text-caption", orphaned ? "text-warn" : "text-muted-foreground")}>
        {T(orphaned ? "settings.mcp.accountsGone" : none ? "settings.mcp.accountsNone" : "settings.mcp.accountsHint")}
      </p>
    </div>
  );
}

export function McpServerEditor({
  server,
  errors,
  onChange,
  onRemove,
  lang,
  accounts = [],
  arrive = false,
}: {
  server: McpServer;
  errors: string[];
  onChange: (s: McpServer) => void;
  onRemove: () => void;
  /** settings.language */
  lang?: string;
  /** signed-in accounts the server can be limited to */
  accounts?: Profile[];
  /** Settings was opened to give this server its key (the + menu's "Add key"):
   *  the card in view, the caret in its first empty value */
  arrive?: boolean;
}) {
  const T = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
  const cardRef = useRef<HTMLDivElement>(null);
  const arrived = useRef(false);
  useEffect(() => {
    // Settings stays mounted while hidden: the next "Add key" arrives again
    if (!arrive) arrived.current = false;
    if (!arrive || arrived.current) return;
    const id = requestAnimationFrame(() => {
      arrived.current = true;
      cardRef.current?.scrollIntoView({ block: "center" });
      const values = [...(cardRef.current?.querySelectorAll<HTMLInputElement>("input[type=password]") ?? [])];
      values.find((x) => !x.value)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [arrive]);
  const [args, setArgs] = useState<ArgRow[]>(() =>
    server.args.map((v) => ({ id: uid(), v, stored: isMcpSecretRef(v) ? v : undefined }))
  );
  const [env, setEnv] = useState<EnvRow[]>(() =>
    Object.entries(server.env).map(([k, v]) => ({ id: uid(), k, v, show: false, stored: isMcpSecretRef(v) ? v : undefined }))
  );
  // a reference whose item this computer doesn't hold shows as missing
  const missing = useMissingMcpSecrets([server]);
  const [test, setTest] = useState<
    { state: "idle" } | { state: "running" } | { state: "ok"; msg: string } | { state: "fail"; msg: string }
  >({ state: "idle" });

  const push = (a: ArgRow[], e: EnvRow[], patch: Partial<McpServer> = {}) =>
    onChange({
      ...server,
      ...patch,
      args: a.map((r) => r.v).filter((v) => v !== ""),
      env: Object.fromEntries(
        e.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v])
      ),
    });
  const updArgs = (a: ArgRow[]) => {
    setArgs(a);
    push(a, env);
  };
  const updEnv = (e: EnvRow[]) => {
    setEnv(e);
    push(args, e);
  };

  const runTest = async () => {
    setTest({ state: "running" });
    try {
      const info = await api.mcpTest(server);
      setTest({ state: "ok", msg: info });
    } catch (e) {
      setTest({ state: "fail", msg: String(e) });
    }
  };

  const label = server.name.trim() || T("settings.mcp.server");

  return (
    <div
      ref={cardRef}
      className={cn(
        "rounded-xl border bg-secondary/30 p-3",
        errors.length ? "border-destructive/50" : "border-border"
      )}
    >
      <div className="flex items-end gap-2">
        <div className="w-36 shrink-0">
          <FieldLabel>{T("settings.mcp.name")}</FieldLabel>
          <Input
            value={server.name}
            placeholder={T("settings.mcp.namePlaceholder")}
            aria-label={T("settings.mcp.nameAria")}
            className="text-label"
            onChange={(e) => onChange({ ...server, name: e.target.value })}
          />
        </div>
        <div className="min-w-0 flex-1">
          <FieldLabel>{T("settings.mcp.command")}</FieldLabel>
          <Input
            value={server.command}
            placeholder={T("settings.mcp.commandPlaceholder")}
            aria-label={T("settings.mcp.command")}
            className="text-label"
            onChange={(e) => onChange({ ...server, command: e.target.value })}
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={test.state === "running" || !server.command.trim()}
          onClick={runTest}
          title={T("settings.mcp.testTitle")}
        >
          {test.state === "running" ? <Loader2 className="animate-spin" /> : <Zap />}
          {T("settings.mcp.test")}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={T("settings.mcp.removeAria", { name: label })}
          title={T("settings.mcp.removeTitle")}
          className="text-muted-foreground hover:text-destructive"
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>

      {/* one account needs no choice, unless the + menu switched the server off for it */}
      {(accounts.length > 1 || (accounts.length === 1 && pickedAccounts(server, accounts) !== null)) && (
        <McpAccounts
          server={server}
          accounts={accounts}
          lang={lang}
          onChange={(reach) => onChange({ ...server, ...reach })}
        />
      )}

      <div className="mt-3">
        <FieldLabel>{T("settings.mcp.args")}</FieldLabel>
        <div className="flex flex-col gap-1.5">
          {args.map((r, i) => (
            <div key={r.id} className="flex items-center gap-1.5">
              {/* a stored arg (the retired Postgres DSN) is shown like a stored env value */}
              <Input
                value={envFieldText(r.v)}
                type={isMcpSecretRef(r.v) ? "password" : undefined}
                aria-label={T("settings.mcp.argAria", { n: i + 1 })}
                placeholder={
                  !isMcpSecretRef(r.v)
                    ? i === 0
                      ? "-y"
                      : T("settings.mcp.argPlaceholder")
                    : T(missing.has(r.v) ? "settings.mcp.valueMissing" : "settings.mcp.valueStored")
                }
                title={
                  !isMcpSecretRef(r.v)
                    ? undefined
                    : T(missing.has(r.v) ? "settings.mcp.valueMissingTitle" : "settings.mcp.valueStoredTitle")
                }
                className={cn("text-label", missing.has(r.v) && "border-warn/60 placeholder:text-warn")}
                onChange={(e) =>
                  updArgs(args.map((x) => (x.id === r.id ? { ...x, v: envFieldValue(e.target.value, x.stored) } : x)))
                }
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={T("settings.mcp.removeArgAria", { n: i + 1 })}
                className="text-muted-foreground hover:text-destructive"
                onClick={() => updArgs(args.filter((x) => x.id !== r.id))}
              >
                <X />
              </Button>
            </div>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 self-start gap-1 px-2 text-label text-muted-foreground"
            onClick={() => setArgs([...args, { id: uid(), v: "" }])}
          >
            <Plus className="size-3.5" /> {T("settings.mcp.addArg")}
          </Button>
        </div>
      </div>

      <div className="mt-2">
        <FieldLabel>{T("settings.mcp.env")}</FieldLabel>
        <div className="flex flex-col gap-1.5">
          {env.map((r, i) => (
            <div key={r.id} className="flex items-center gap-1.5">
              <Input
                value={r.k}
                aria-label={T("settings.mcp.varNameAria", { n: i + 1 })}
                placeholder="KEY"
                className="w-40 shrink-0 text-label"
                onChange={(e) =>
                  updEnv(env.map((x) => (x.id === r.id ? { ...x, k: e.target.value } : x)))
                }
              />
              <div className="relative min-w-0 flex-1">
                {/* a saved value stays in the system keychain: the field shows
                    that it is there (or that this computer's keychain lacks
                    it), and what is typed replaces it */}
                <Input
                  value={envFieldText(r.v)}
                  type={r.show ? "text" : "password"}
                  autoComplete="off"
                  aria-label={T("settings.mcp.varValueAria", { n: i + 1 })}
                  placeholder={T(
                    !isMcpSecretRef(r.v)
                      ? "settings.mcp.valuePlaceholder"
                      : missing.has(r.v)
                        ? "settings.mcp.valueMissing"
                        : "settings.mcp.valueStored"
                  )}
                  title={
                    !isMcpSecretRef(r.v)
                      ? undefined
                      : T(missing.has(r.v) ? "settings.mcp.valueMissingTitle" : "settings.mcp.valueStoredTitle")
                  }
                  className={cn("pr-8 text-label", missing.has(r.v) && "border-warn/60 placeholder:text-warn")}
                  onChange={(e) =>
                    updEnv(env.map((x) => (x.id === r.id ? { ...x, v: envFieldValue(e.target.value, x.stored) } : x)))
                  }
                />
                {!isMcpSecretRef(r.v) && (
                  <button
                    type="button"
                    aria-label={r.show ? T("settings.mcp.hideValue") : T("settings.mcp.showValue")}
                    className="absolute right-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      setEnv(env.map((x) => (x.id === r.id ? { ...x, show: !x.show } : x)))
                    }
                  >
                    {r.show ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                )}
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={T("settings.mcp.removeVarAria", { n: i + 1 })}
                className="text-muted-foreground hover:text-destructive"
                onClick={() => updEnv(env.filter((x) => x.id !== r.id))}
              >
                <X />
              </Button>
            </div>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 self-start gap-1 px-2 text-label text-muted-foreground"
            onClick={() => setEnv([...env, { id: uid(), k: "", v: "", show: true }])}
          >
            <Plus className="size-3.5" /> {T("settings.mcp.addVar")}
          </Button>
        </div>
      </div>

      {errors.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-label text-destructive">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {test.state === "ok" && (
        <div className="mt-2 flex items-center gap-1.5 text-label text-ok">
          <CheckCircle2 className="size-3.5" /> {T("settings.mcp.connected", { msg: test.msg })}
        </div>
      )}
      {test.state === "fail" && (
        <div className="mt-2 flex items-start gap-1.5 text-label text-destructive">
          <CircleAlert className="mt-px size-3.5 shrink-0" />
          <span className="break-all">{test.msg}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Live "which binary will run" line under a provider's path override —
 * resolves the typed (unsaved) value, shows `--version`, and flags a typed
 * path that doesn't exist (the backend silently falls back to auto-detect).
 */
/** how to install each provider CLI — npm package when there is one,
 *  otherwise the official install docs */

export function BinaryStatusLine({
  provider,
  bin,
  value,
  lang,
  signedIn = false,
}: {
  provider: Provider;
  bin: string;
  value: string;
  /** settings.language */
  lang?: string;
  /** a signed-in account exists — a missing CLI is then a real error;
   *  otherwise it's just "not installed" */
  signedIn?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [st, setSt] = useState<BinaryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const seqRef = useRef(0);
  const installing = useInstallsRunning().has(provider);

  // a one-click install elsewhere → check again
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent).detail === provider && setNonce((n) => n + 1);
    window.addEventListener("renviel:cli-installed", on);
    return () => window.removeEventListener("renviel:cli-installed", on);
  }, [provider]);

  useEffect(() => {
    const my = ++seqRef.current;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .checkBinary(provider, value.trim() || null)
        .then((r) => my === seqRef.current && setSt(r))
        .catch((e) =>
          my === seqRef.current &&
          setSt({ path: null, source: "missing", override_missing: false, version: null, error: String(e) })
        )
        .finally(() => my === seqRef.current && setLoading(false));
    }, 400);
    return () => clearTimeout(timer);
  }, [provider, value, nonce]);

  return (
    <div className="flex items-start gap-2 px-3.5 pb-3 text-label">
      <div className="min-w-0 flex-1 space-y-0.5">
        {loading || !st ? (
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> {t(lang, "settings.bin.checking", { bin })}
          </div>
        ) : (
          <>
            {st.override_missing && (
              <div className="flex items-center gap-1.5 text-warn">
                <CircleAlert className="size-3.5 shrink-0" />
                {t(lang, st.path ? "settings.bin.missingFallback" : "settings.bin.missing")}
              </div>
            )}
            {st.path ? (
              <div className="flex items-center gap-1.5">
                {st.error ? (
                  <CircleAlert className="size-3.5 shrink-0 text-warn" />
                ) : (
                  <CheckCircle2 className="size-3.5 shrink-0 text-ok" />
                )}
                <span className="truncate font-mono text-muted-foreground" title={st.path}>
                  {st.path}
                </span>
                <span className="shrink-0 rounded bg-secondary px-1 text-caption text-muted-foreground">
                  {t(lang, st.source === "override" ? "settings.bin.custom" : "settings.bin.auto")}
                </span>
              </div>
            ) : (
              <div className="space-y-1">
                <div
                  className={cn(
                    "flex items-center gap-1.5",
                    signedIn ? "text-destructive" : "text-muted-foreground"
                  )}
                >
                  <CircleAlert className="size-3.5 shrink-0" />
                  {signedIn
                    ? t(lang, "settings.bin.notFound", { bin })
                    : t(lang, "settings.bin.notInstalled", { bin })}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 pl-5">
                  {INSTALL[provider].cmd && (
                    <button
                      type="button"
                      title={t(lang, "settings.bin.copyCmd")}
                      onClick={() => {
                        navigator.clipboard
                          .writeText(INSTALL[provider].cmd!)
                          .then(() => {
                            setCopied(true);
                            setTimeout(() => setCopied(false), 1500);
                          })
                          .catch(() => {});
                      }}
                      className="rounded-md border border-border bg-background/60 px-1.5 py-0.5 font-mono text-caption text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {copied ? t(lang, "settings.bin.copied") : INSTALL[provider].cmd}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={installing}
                    onClick={() => window.dispatchEvent(new CustomEvent("renviel:install-cli", { detail: provider }))}
                    className="rounded-md bg-primary px-2 py-0.5 text-caption font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  >
                    {t(lang, "app.install.install")}
                  </button>
                  <button
                    type="button"
                    onClick={() => api.openUrl(INSTALL[provider].url).catch(() => {})}
                    className="text-caption text-ring underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t(lang, "settings.bin.installGuide")}
                  </button>
                </div>
              </div>
            )}
            {st.path && (st.version || st.error) && (
              <div className={cn("truncate pl-5", st.error ? "text-warn" : "text-muted-foreground")}>
                {st.version ?? t(lang, "settings.bin.versionFailed", { error: st.error ?? "" })}
              </div>
            )}
          </>
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t(lang, "settings.bin.recheckAria", { bin })}
        title={t(lang, "settings.bin.recheck")}
        className="text-muted-foreground"
        disabled={loading}
        onClick={() => setNonce((n) => n + 1)}
      >
        <RefreshCw />
      </Button>
    </div>
  );
}

/** "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) … Safari" → "macOS · Safari" */
export function deviceLabel(ua: string | null | undefined, lang: string | null = "en"): string {
  if (!ua) return t(lang, "settings.device.unknown");
  if (/^ureq\b/i.test(ua)) return t(lang, "settings.device.app");
  const os = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : null;
  const parts = [os, browser].filter(Boolean);
  return parts.length ? parts.join(" · ") : ua.slice(0, 40);
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  /** accessible name — the visible Row label isn't programmatically linked */
  label: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        // 24px tall (20 was under the 24px target)
        "relative h-6 w-10 shrink-0 rounded-full transition-colors",
        // off: a track that reads against the card (bg-muted was 1.1:1 there)
        checked ? "bg-ring" : "bg-foreground/20"
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 size-5 rounded-full bg-white shadow transition-all",
          checked ? "left-[18px]" : "left-0.5"
        )}
      />
    </button>
  );
}

// ---- the settings pages' building blocks (SettingsModal, AppearanceSettings)

export function Row({
  label,
  desc,
  children,
  field = false,
}: {
  label: string;
  desc?: React.ReactNode;
  children: React.ReactNode;
  /** a text field: it keeps a width of its own. Anything else — a button, a
   *  select, a switch — is as wide as what it shows (owner, 2026-10-27: a
   *  fixed column stretched "Check now" and "Stable" across it) */
  field?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-3">
      <div className="min-w-0">
        <div className="text-body font-medium">{label}</div>
        {desc && (
          <div className="mt-0.5 text-label leading-snug text-muted-foreground">
            {desc}
          </div>
        )}
      </div>
      <div className={field ? "flex w-56 shrink-0 justify-end" : "flex min-w-0 max-w-[60%] shrink-0 justify-end"}>{children}</div>
    </div>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="divide-y divide-border rounded-xl border border-border bg-secondary/30">
      {children}
    </div>
  );
}

export function GroupTitle({ children }: { children: React.ReactNode }) {
  return (
    // mt-8 everywhere but the top of the page (styles.css [data-settings-page]):
    // a first-child rule here also cleared it for a section that is a
    // component's first child, so Usage → Prices touched what was above it
    // (owner, 2026-11-27)
    <div data-group-title className="mb-3 mt-8 text-label font-medium text-muted-foreground">
      {children}
    </div>
  );
}
