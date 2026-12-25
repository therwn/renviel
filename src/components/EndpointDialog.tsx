// A Claude Code or Codex account on a custom model endpoint: the CLI stays the
// vendor's own, unmodified; it is pointed at another address (OpenRouter, Z.ai,
// DeepSeek, MiniMax, a gateway of your own) and signed with a token that lives
// in the OS keychain. endpoint_configure checks the shape of what is typed and
// sends nothing anywhere: the token is first used by a turn the person starts.
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog, Profile } from "../api";
import { ENDPOINT_PRESETS, providerName } from "../providers";
import { tt, useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { enterKey } from "@/lib/ime";
import { Z_SIGN_IN } from "@/lib/layers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ProviderLogo } from "./Sidebar";
import { FaqLink } from "./FaqLink";
import { NoteLine } from "./NoteLine";

/** the CLI's own name, for the sentence that says what is unchanged */
const CLI_NAME: Record<string, string> = { claude: "Claude Code", codex: "Codex CLI" };

/** an `endpoint:*` error code → the sentence the form shows */
export function endpointError(code: string, t: (k: I18nKey) => string): string {
  const c = code.replace(/^Error: /, "");
  if (c === "endpoint:url:scheme" || c === "endpoint:url:http" || c === "endpoint:url:host" || c === "endpoint:url:length")
    return t("endpoint.err.url");
  if (c.startsWith("endpoint:url:")) return t("endpoint.err.urlChars");
  if (c === "endpoint:token") return t("endpoint.err.token");
  if (c === "endpoint:token-missing") return t("endpoint.err.tokenMissing");
  if (c === "endpoint:token-needed") return t("endpoint.err.tokenNeeded");
  if (c === "endpoint:model") return t("endpoint.err.model");
  if (c === "endpoint:busy") return t("endpoint.err.busy");
  if (c === "endpoint:provider") return t("endpoint.err.provider");
  return c;
}

export default function EndpointDialog({
  profile,
  isNew,
  onClose,
  onDone,
}: {
  profile: Profile | null;
  /** the account was made for this form: closing without saving removes it */
  isNew: boolean;
  onClose: () => void;
  onDone: (p: Profile) => void;
}) {
  const t = useT();
  const provider = profile?.provider ?? "claude";
  const known = ENDPOINT_PRESETS.find((p) => p.id === profile?.endpoint?.preset);
  const [preset, setPreset] = useState(known?.id ?? "openrouter");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [model, setModel] = useState("");
  const [fast, setFast] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec = useMemo(() => ENDPOINT_PRESETS.find((p) => p.id === preset) ?? ENDPOINT_PRESETS[0], [preset]);
  const urlFor = (id: string) => {
    const s = ENDPOINT_PRESETS.find((p) => p.id === id);
    return (provider === "codex" ? s?.codexUrl : s?.claudeUrl) ?? "";
  };

  // a new form each time it opens: the saved endpoint, or the first preset
  useEffect(() => {
    if (!profile) return;
    const ep = profile.endpoint;
    const first = ep?.preset ?? "openrouter";
    setPreset(first);
    setUrl(ep?.base_url ?? urlFor(first));
    setToken("");
    // suggested model names are Claude Code's (its aliases map onto them); Codex
    // names its own model, so there is nothing to suggest
    const suggest = (pick: (p: (typeof ENDPOINT_PRESETS)[number]) => string | undefined) =>
      provider === "claude" ? (pick(ENDPOINT_PRESETS.find((p) => p.id === first) ?? ENDPOINT_PRESETS[0]) ?? "") : "";
    setModel(ep?.model ?? (ep ? "" : suggest((p) => p.model)));
    setFast(ep?.fast_model ?? (ep ? "" : suggest((p) => p.fastModel)));
    setError(null);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id]);

  const pick = (id: string) => {
    setPreset(id);
    const s = ENDPOINT_PRESETS.find((p) => p.id === id);
    setUrl(urlFor(id));
    setModel(provider === "claude" ? (s?.model ?? "") : "");
    setFast(provider === "claude" ? (s?.fastModel ?? "") : "");
  };

  const save = async () => {
    if (!profile || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await api.endpointConfigure(profile.id, {
        preset,
        base_url: url.trim(),
        token: token.trim() || null,
        model: model.trim() || null,
        fast_model: provider === "claude" ? fast.trim() || null : null,
      });
      toast.success(tt("endpoint.saved"));
      onDone(saved);
    } catch (e) {
      setError(endpointError(String(e), (k) => tt(k)));
    } finally {
      setBusy(false);
    }
  };

  const back = async () => {
    if (!profile?.endpoint || busy) return;
    if (!(await confirmDialog(tt("endpoint.backConfirm"), tt("endpoint.use"), { yes: "remove" }))) return;
    setBusy(true);
    try {
      onDone(await api.endpointClear(profile.id));
      toast.success(tt("endpoint.cleared"));
    } catch (e) {
      setError(endpointError(String(e), (k) => tt(k)));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    onClose();
  };

  const name = CLI_NAME[provider] ?? providerName(provider);
  return (
    <Dialog open={!!profile} onOpenChange={(o) => !o && cancel()}>
      <DialogContent className={cn("sm:max-w-md", Z_SIGN_IN)} overlayClassName={Z_SIGN_IN}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ProviderLogo provider={provider} />
            {t("endpoint.title")}
          </DialogTitle>
          <DialogDescription>{t("endpoint.desc", { cli: name, vendor: providerName(provider) })}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-label text-muted-foreground">{t("endpoint.preset")}</span>
            <Select value={preset} onValueChange={pick}>
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={Z_SIGN_IN}>
                {ENDPOINT_PRESETS.filter((p) => provider !== "codex" || p.codexUrl || p.id === "custom").map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.id === "custom" ? tt("endpoint.title") : p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>

          <label className="block space-y-1">
            <span className="text-label text-muted-foreground">{t("endpoint.url")}</span>
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://"
              className="text-label"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="block text-label text-muted-foreground">
              {t(provider === "codex" ? "endpoint.urlHint.codex" : "endpoint.urlHint.claude")}
            </span>
          </label>

          <label className="block space-y-1">
            <span className="flex items-center justify-between text-label text-muted-foreground">
              <span>{t("endpoint.token")}</span>
              {spec.keyPage && (
                <button
                  type="button"
                  onClick={() => void api.openUrl(spec.keyPage!).catch(() => {})}
                  className="flex items-center gap-1 text-ring underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t("endpoint.getKey")} <ExternalLink className="size-3" />
                </button>
              )}
            </span>
            <Input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => enterKey(e) && void save()}
              placeholder={profile?.endpoint ? t("endpoint.tokenKeep") : ""}
              className="text-label"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className={cn("grid gap-2", provider === "claude" && "grid-cols-2")}>
            <label className="block space-y-1">
              <span className="text-label text-muted-foreground">{t("endpoint.model")}</span>
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="text-label"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {provider === "claude" && (
              <label className="block space-y-1">
                <span className="text-label text-muted-foreground">{t("endpoint.fastModel")}</span>
                <Input
                  value={fast}
                  onChange={(e) => setFast(e.target.value)}
                  className="text-label"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            )}
          </div>
          <div className="text-label text-muted-foreground">{t("endpoint.modelHint")}</div>

          <div className="text-label text-muted-foreground">{t("endpoint.billing")}</div>
          {spec.plan && (
            <NoteLine>
              {t("endpoint.plan")} <FaqLink id="personal" />
            </NoteLine>
          )}
          {error && (
            <NoteLine tone="bad" textClassName="line-clamp-3">
              {error}
            </NoteLine>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          {profile?.endpoint && !isNew ? (
            <Button variant="ghost" className="text-muted-foreground" disabled={busy} onClick={() => void back()}>
              {t("endpoint.back")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={cancel}>
              {t("cliGate.cancel")}
            </Button>
            <Button onClick={() => void save()} disabled={!url.trim() || busy} className="gap-1.5">
              {busy && <LoaderCircle className="size-4 animate-spin" />}
              {t("endpoint.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
