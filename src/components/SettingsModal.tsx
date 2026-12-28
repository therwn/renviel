import { accountDetail, accountName, accountSignIn, providerAccountName, signInText } from "@/lib/account-name";
import { loginEndText, loginEndsIn } from "@/lib/login-expiry";
import { AppShortcuts } from "./AppShortcuts";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import {
  api,
  confirmDialog,
  AccountInfo,
  AccountSession,
  McpServer,
  ModelInfo,
  Profile,
  Provider,
  Session,
  SessionInfo,
  SessionSummary,
  Settings,
  Shortcut,
} from "../api";
import { PROVIDERS, permOrder, providerName } from "../providers";
import { ProviderLogo } from "./Sidebar";
import { QuickActionsEditor } from "./QuickActions";
import { CustomClisEditor } from "./CustomClis";
import { SetupSyncRow } from "./SetupSyncRow";
import {
  BinaryStatusLine,
  deviceLabel,
  McpServerEditor,
  blankMcpServer,
  mcpErrors,
  Card,
  GroupTitle,
  Row,
  Switch,
  uid,
} from "./SettingsParts";
import { ComputerUseSettings } from "./ComputerUseSettings";
import { CaptureTextRow } from "./CaptureTextRow";
import { ImageGenSettings } from "./ImageGenSettings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BarChart3,
  Bell,
  Check,
  ChevronRight,
  ArrowUpRight,
  Download,
  FolderOpen,
  Info,
  KeyRound,
  Pencil,
  RotateCcw,
  Upload,
  X,
  CircleUserRound,
  Cpu,
  Database,
  History,
  LogOut,
  MonitorSmartphone,
  Network,
  Search,
  Palette,
  Smile,
  Plus,
  SlashSquare,
  Trash2,
  UserRound,
  Wrench,
  Brain,
  type LucideIcon,
  ExternalLink,
  HardDrive,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { enterKey } from "@/lib/ime";
import { foldCase, foldIncludes } from "@/lib/search";
import { importedCommands, importList, importRunCount, parseSettingsImport, reviewImport, SettingsImportError, unshadowShortcuts } from "@/lib/settings-import";
import { keepOwnMcpValues, settingsForExport } from "@/lib/mcp-secrets";
import { Segmented } from "./Segmented";
import { fmtTok } from "@/lib/usage-stats";
import UsagePage from "./UsagePage";
import { TopBar } from "./TopBar";
import StoragePage from "./StoragePage";
import { DictationSettings } from "./DictationSettings";
import { LANG_CHOICE, t, I18nKey } from "../i18n";
import { uiLocale } from "@/lib/locale-number";
import { sessionTitle } from "@/lib/session-title";
import { TrustedFolders } from "./TrustedFolders";
import { devtoolsSettingDesc } from "@/lib/browser-devtools";
import { CliUpdates } from "./CliUpdates";
import { ChatPrefsSection, FallbackModelRow } from "./ComposerSettings";
import { WorktreeCleanupRows, WorktreesSettings } from "./WorktreesSettings";
import { ScratchSettings } from "./ScratchSettings";
import { BackdropSection, SeasonSection, CodeSection, ColourCard, DisplayRows } from "./AppearanceSettings";
import { BriefNoticeRow, MyAvatarSection, SuggestionsSection } from "./AgentSettings";
import { useMyLook } from "./MyAvatar";
import { loadLook, saveLook } from "@/lib/my-avatar";
import { accentColor, appearanceOf, cssRgb, paletteSide, systemAccentNow, type Appearance } from "@/lib/appearance";
import { getVersion } from "@tauri-apps/api/app";
import { provColor } from "./usage-ui";
import appIcon from "../assets/app-icon.png";
import { showUpdate, updateBlocked, useUpdate } from "../lib/update";
import { UpdateButton, cardWords } from "./UpdateCard";
import { playChime } from "../lib/chime";
import { codeText, signInEnded } from "../lib/backend-codes";
import { docsUrl, legalUrl, LINKS, SOURCE_OPEN, reportIssueUrl, websiteUrl } from "../lib/links";
import { effortLabel, effortOptionsFor, loadModels, modelInUse, shownModel } from "../lib/models";
import { ACCOUNTS_ENABLED } from "../lib/features";
import { pickDir, pickFile, pickSavePath } from "../api";
import { FaqLink } from "./FaqLink";
import { MemorySettings } from "./MemorySettings";
import { footerMode, openingCat, readSettingsCat, writeSettingsCat } from "../lib/settings-nav";
import { rebaseSettings } from "../lib/settings-rebase";
import { isBuiltinCommand } from "../lib/slash-commands";
import { BINDINGS, hotkeyClash, unclashBindings } from "../lib/keybindings";
import { budgetsFile, importBudgets, readBudgetsFile, resetBudgets, type BudgetPrefs } from "../lib/budgets";
import { readPrefs as readBudgetPrefs, writePrefs as writeBudgetPrefs } from "../lib/budget-store";

interface Props {
  settings: Settings;
  profiles: Profile[];
  sessions: SessionSummary[];
  /** signed-in Renviel account (token never reaches the frontend) */
  account: AccountInfo | null;
  onSave: (s: Settings) => void;
  onClearSessions: () => void;
  onClose: () => void;
  onOpenMcpDirectory: () => void;
  onOpenSession: (id: string) => void;
  /** replay the first-run tour */
  onShowTour?: () => void;
  onLogout: () => void;
  /** not signed in: opens the sign-in screen (the modal closes first) */
  onSignIn?: () => void;
  /** removes a provider profile (its isolated login home is deleted) — the
   *  caller asks for confirmation with the affected session count */
  onSignOutProfile: (id: string) => void;
  /** turns currently running — the updater warns before relaunching */
  runningTurns: number;
  /** live-apply staged theme/zoom/density (null = drop the preview) */
  onPreview: (p: Partial<Pick<Settings, "theme" | "ui_scale" | "density" | "language" | "appearance">> | null) => void;
  /** close settings and open the add-account dialog */
  onAddAccount: () => void;
  onRenameProfile: (id: string, label: string) => void;
  onLoginProfile: (id: string) => void;
  /** the custom-endpoint form of an account that runs through one */
  onEditEndpoint: (id: string) => void;
  /** the page to open on (e.g. Shortcuts from the terminal's ▶ menu) */
  initialCat?: Cat;
  /** with "mcp": the server whose key is to be typed */
  mcpServer?: string;
  /** the page is on screen (owner, 2026-11-27: Settings is a page of the main
   *  area, not a dialog). Hidden, it keeps its staged edits until Save or
   *  Cancel: opening a session doesn't throw them away. */
  visible?: boolean;
  /** the session on screen: Settings → Memory shows its project first */
  activeSessionId?: string | null;
}

export type SettingsCat = Cat;
type Cat =
  | "account"
  | "accounts"
  | "about"
  | "appearance"
  | "avatars"
  | "personalization"
  | "memory"
  | "notifications"
  | "shortcuts"
  | "models"
  | "mcp"
  | "usage"
  | "history"
  | "storage"
  | "advanced"
  | "data";

const GROUPS: {
  title: I18nKey;
  cats: { id: Cat; label: I18nKey; icon: LucideIcon }[];
}[] = [
  {
    title: "settings.group.general",
    cats: [
      { id: "appearance", label: "settings.cat.appearance", icon: Palette },
      // the person's own avatar and what the suggestion agents learned (owner, 2026-11-30)
      { id: "avatars", label: "settings.cat.avatars", icon: Smile },
      { id: "personalization", label: "settings.cat.personalization", icon: UserRound },
      { id: "memory", label: "settings.cat.memory", icon: Brain },
      { id: "notifications", label: "settings.cat.notifications", icon: Bell },
      { id: "shortcuts", label: "settings.cat.shortcuts", icon: SlashSquare },
      // optional and unlocks nothing: last in its group, never the page
      // Settings greets with
      { id: "account", label: "settings.cat.account", icon: CircleUserRound },
    ],
  },
  {
    title: "settings.group.providers",
    cats: [
      { id: "accounts", label: "settings.cat.accounts", icon: KeyRound },
      { id: "models", label: "settings.cat.models", icon: Cpu },
      { id: "mcp", label: "settings.cat.mcp", icon: Network },
      { id: "advanced", label: "settings.cat.advanced", icon: Wrench },
    ],
  },
  {
    title: "settings.group.usage",
    cats: [
      { id: "usage", label: "settings.cat.usage", icon: BarChart3 },
      { id: "history", label: "settings.cat.history", icon: History },
      { id: "storage", label: "settings.cat.storage", icon: HardDrive },
    ],
  },
  {
    title: "settings.group.system",
    cats: [
      { id: "data", label: "settings.cat.data", icon: Database },
      { id: "about", label: "settings.cat.about", icon: Info },
    ],
  },
];

// Renviel account suspended (lib/features.ts) → no Account page
if (!ACCOUNTS_ENABLED) GROUPS[0].cats = GROUPS[0].cats.filter((c) => c.id !== "account");
const CATS = GROUPS.flatMap((g) => g.cats);
const CAT_IDS = CATS.map((c) => c.id);

const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
const IS_WIN = typeof navigator !== "undefined" && /Win/i.test(navigator.platform);
const MOD = IS_MAC ? "⌘" : "Ctrl+";
export const DEFAULT_HOTKEY = "CmdOrControl+Shift+Space";

/** keydown → tauri accelerator ("CmdOrControl+Shift+K"); null until a
 *  non-modifier key is pressed together with at least one modifier */
export function accelFromEvent(e: {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  code: string;
}, mac = IS_MAC): string | null {
  if (/^(Meta|Control|Alt|Shift|OS)/.test(e.code)) return null;
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("CmdOrControl");
  if (mac && e.ctrlKey) mods.push("Control");
  if (!mac && e.metaKey) mods.push("Super");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (!mods.length) return null;
  const key = e.code.replace(/^Key(?=[A-Z]$)/, "").replace(/^Digit(?=\d$)/, "");
  return [...mods, key].join("+");
}

/** "CmdOrControl+Shift+Space" → "⌘⇧Space" (mac) / "Ctrl+Shift+Space" */
export function prettyAccel(a: string, mac = IS_MAC): string {
  const map: Record<string, string> = mac
    ? { CmdOrControl: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧", Super: "⌘" }
    : { CmdOrControl: "Ctrl", Control: "Ctrl", Alt: "Alt", Shift: "Shift", Super: "Win" };
  const parts = a.split("+").map((p) => map[p] ?? p);
  return mac ? parts.join("") : parts.join("+");
}

// (⌘K and the app's other shortcuts are listed, and can be moved, under
// "App shortcuts": components/AppShortcuts.tsx)
const KEY_REFERENCE: [string, I18nKey][] = [
  ["Enter", "settings.keys.send"],
  ["Shift+Enter", "settings.keys.newline"],
  ["/name", "settings.keys.expand"],
  ["↑ ↓ · Tab", "settings.keys.pick"],
  ["Esc", "settings.keys.close"],
  [`${MOD}S`, "settings.keys.save"],
  [IS_MAC ? "⌥⌘1…9" : "Ctrl+Alt+1…9", "ws.qa.keys"],
];

type Vars = Record<string, string | number>;
const nSessions = (lang: string | undefined, n: number) =>
  t(lang, n === 1 ? "settings.count.sessionOne" : "settings.count.sessionMany", { n });
const nMsgs = (lang: string | undefined, n: number) =>
  t(lang, n === 1 ? "settings.count.msgOne" : "settings.count.msgMany", { n });

/** extra search terms per category (label + group title also match) —
 *  English + Turkish so either language finds the page; a phrase searched
 *  as one ("daily brief", "terminal okuma") must be written as one.
 *  src/settings-search.test.ts holds a few. */
const CAT_KEYWORDS: Record<Cat, string> = {
  account:
    "renviel account sign in sign out sessions devices delete plan billing email danger zone " +
    "renviel hesabı hesap giriş çıkış oturum oturumlar cihaz cihazlar sil plan fatura e-posta tehlikeli bölge",
  accounts:
    "provider accounts cli accounts profiles login sign in sign in again remove rename endpoint custom endpoint codex claude grok " +
    "sağlayıcı hesapları hesaplar hesap profiller giriş oturum aç yeniden giriş kaldır yeniden adlandır uç nokta",
  appearance:
    "theme dark light system zoom scale font size density compact comfortable display " +
    (LANG_CHOICE.on ? "language dil türkçe ingilizce " : "") +
    "palette colour color colours colors accent contrast oled warm nord catppuccin solarized code highlight code theme code font " +
    "monospace ligatures chat width chat text size text motion reduce motion animation " +
    "background backgrounds dots dot spacing dot size gradient pattern lines grain picture image start view " +
    "tema koyu açık sistem yakınlaştırma ölçek yazı boyut yoğunluk sıkı rahat ekran " +
    "palet renk renkler vurgu vurgu rengi kontrast sıcak kod vurgulama kod teması kod yazı tipi yazı tipi ligatür " +
    "sohbet genişliği sohbet metni boyutu metin hareket hareketi azalt animasyon " +
    "arka plan arka planlar nokta nokta aralığı nokta boyu geçiş desen çizgi aralığı resim başlangıç ekranı",
  avatars:
    "avatar your avatar face name shape colour color motion learn learned memory forget forget everything nudge agents " +
    "suggestions suggest daily brief recap while you were away compact the context project check scheduled task " +
    "message from a session usage limit permission second opinion notes from a session " +
    "avatar avatarınız yüz ad şekil renk hareket öğren öğrendikleri bellek unut hepsini unut dürt ajanlar " +
    "öneriler öneri önersin günün özeti özet siz yokken bağlamı sıkıştır sıkıştır proje denetimi zamanlanmış görev " +
    "oturumdan mesaj kullanım limiti izin ikinci görüş oturumdan notlar",
  personalization:
    "custom instructions prompt default working folder workdir new sessions chat enter queue steer add to the turn follow-up " +
    "transcript view verbose thinking dictation voice speech filler sounds your words " +
    "özel talimatlar istem varsayılan çalışma klasörü yeni oturumlar sohbet kuyruk kuyruğa ekle tura ekle transkript görünüm " +
    "ayrıntılı düşünme dikte ses konuşma dolgu sesleri kendi sözcükleriniz sözcük",
  memory:
    "memory notes remember propose proposals agents project per project global global notes keep " +
    "hafıza notlar hatırla öneri önerileri ajanlar proje proje başına genel genel notlar tut",
  notifications:
    "notify notification notifications sound chime play sound turn finished usage limit approval question asks " +
    "keep awake sleep keep the computer awake daily brief notch island session island " +
    "bildirim bildirimler ses ses çal tur tamamlandı kullanım sınırı onay soru " +
    "uyanık tut uyku bilgisayarı uyanık tut günün özeti çentik adası oturum adası",
  shortcuts:
    "shortcuts saved prompts slash prompt keyboard keyboard shortcuts hotkey global keybinding app shortcuts command menu palette " +
    "show hide renviel window snapshot screenshot capture window text accessibility " +
    "quick actions quick action terminal command run worktree setup custom cli custom clis program arguments " +
    "kısayollar kısayol kayıtlı istemler eğik çizgi istem klavye klavye kısayolları tuş genel uygulama kısayolları komut menüsü " +
    "renviel'i göster gizle pencere görüntüsü ekran görüntüsü pencerenin metni erişilebilirlik " +
    "hızlı eylemler hızlı eylem terminal komut çalıştır kurulum özel cli özel cli'lar program argümanlar",
  models:
    "model default model effort reasoning subagent effort permission permission mode binary path cli tools dir tools folder version " +
    "fallback busy overloaded cli updates update automatically " +
    "modeller varsayılan model efor akıl yürütme alt ajan çabası izin izin modu çalıştırılabilir yol araçlar klasör " +
    "araçlar klasörü sürüm model yoğunsa cli güncellemeleri güncelle",
  mcp:
    "mcp servers mcp directory install installed servers add server tools env environment args test directory " +
    "sunucular mcp dizini kur kurulu sunucular sunucu ekle araçlar ortam değişken argümanlar dizin",
  advanced:
    "api key billing billing safety debug log log files diagnostics browser in-app browser developer tools devtools inspector inspect " +
    "context compact compaction auto compact agent tools renviel tools for agents " +
    "simulator simulators device devices emulator phone terminal read terminal reading read the terminals " +
    "verify verification verify after changes claude code steer task list to-do trusted folders trust hooks " +
    "computer use using this computer accessibility screen recording images image picture pictures visual visuals generate " +
    "gelişmiş anahtar faturalandırma faturalama güvenliği hata ayıklama günlük günlük dosyaları tanılama tarayıcı " +
    "uygulama içi tarayıcı geliştirici araçları inceleyici " +
    "bağlam sıkıştır sıkıştırma kendiliğinden sıkıştır ajan araçları ajanlar için renviel araçları " +
    "simülatör simülatörler cihaz cihazlar emülatör telefon terminal okuma terminalleri okusun " +
    "doğrula doğrulama değişiklikten sonra doğrula görev listesi yapılacaklar güvenilen klasörler güven " +
    "bilgisayar kullanımı bu bilgisayarı kullanma erişilebilirlik ekran kaydı görsel görseller resim üret",
  usage:
    "usage limits limit rate tokens activity daily activity stats heatmap biggest sessions api cost credits " +
    "budget token budget daily token budget unattended unattended work scheduled tasks issue queue workflows " +
    "kullanım limit limitler token etkinlik günlük etkinlik istatistik en büyük oturumlar api maliyeti kredi " +
    "bütçe token bütçesi günlük token bütçesi gözetimsiz gözetimsiz işler zamanlanmış görevler issue kuyruğu iş akışları",
  history: "history sessions search today yesterday geçmiş oturumlar arama bugün dün",
  storage:
    "storage disk usage space size folders transcripts cache gigabytes conversations logs plugins skills " +
    "attachments checkpoints handoff notes visuals largest sessions installed clis scan " +
    "depolama disk kullanımı alan boyut klasörler dökümler önbellek konuşmalar kayıtlar eklentiler beceriler " +
    "ekler kontrol noktaları devir notları görseller en büyük oturumlar kurulu cli tara",
  data:
    "data folder logs backup export import restore reset defaults delete sessions delete all worktree worktrees branch folders " +
    "archive pull request sessions without a project folders left behind trash recycle bin clean up " +
    "veri klasör günlükler yedek yedekleme dışa aktar içe aktar geri yükle sıfırla varsayılanlar sil oturumlar tümünü sil " +
    "dal klasörleri arşivle proje olmadan geride kalan klasörler çöp sepeti geri dönüşüm kutusu temizle",
  about:
    "about version update updates channel beta stable auto check tour getting started help links website releases " +
    "privacy telemetry anonymous usage counts terms report a problem bug " +
    "hakkında sürüm güncelleme güncellemeler kanal kararlı otomatik denetle tur başlangıç turu yardım bağlantılar " +
    "web sitesi sürümler gizlilik telemetri anonim kullanım sayıları kullanım şartları sorun bildir hata",
};

/** a settings search (`q` folded) finds the page by its label, its group's
 *  title or its keywords */
const catMatches = (c: (typeof CATS)[number], groupTitle: I18nKey, q: string, lang: Settings["language"]) =>
  !q || foldIncludes([t(lang, c.label), t(lang, groupTitle), CAT_KEYWORDS[c.id]].join(" "), q);

/** the pages a settings search shows, in the nav's order */
export function settingsSearch(query: string, lang: Settings["language"]): Cat[] {
  const q = foldCase(query.trim());
  return GROUPS.flatMap((g) => g.cats.filter((c) => catMatches(c, g.title, q, lang))).map((c) => c.id);
}

/** Contain a page-level render error to the settings content area instead of
 *  taking down the whole app (React unmounts the tree on uncaught errors). */
class PageErrorBoundary extends React.Component<
  { children: React.ReactNode; lang?: string },
  { error: string | null }
> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="m-4 text-label text-destructive">
          {t(this.props.lang, "settings.pageError", { error: this.state.error })}
        </div>
      );
    }
    return this.props.children;
  }
}

/** Mini app-window mock used inside the theme picker tiles: drawn from the
 *  chosen palette and accent (it showed a fixed zinc and teal before, so the
 *  tiles never matched what Light / Dark would look like). */
function ThemeMock({ dark, look }: { dark: boolean; look: Appearance }) {
  const p = paletteSide(look.palette, dark);
  const accent = accentColor(look, dark) ?? p.ring;
  const line = cssRgb(p.ink, dark ? 0.16 : 0.12);
  return (
    <div className="flex h-full w-full flex-col" style={{ background: cssRgb(p.bg) }}>
      <div className="h-2 w-full" style={{ background: cssRgb(p.panel), boxShadow: `inset 0 -1px 0 ${line}` }} />
      <div className="flex flex-1">
        <div className="h-full w-1/4" style={{ background: cssRgb(p.sidebar) }} />
        <div className="flex flex-1 flex-col gap-1 p-1.5">
          <div className="h-1 w-3/4 rounded-full" style={{ background: cssRgb(p.fg, 0.35) }} />
          <div className="h-1 w-1/2 rounded-full" style={{ background: cssRgb(p.fg, 0.35) }} />
          <div className="mt-auto h-1.5 w-2/3 rounded-full" style={{ background: cssRgb(accent) }} />
        </div>
      </div>
    </div>
  );
}

function ThemeCard({
  id,
  label,
  selected,
  look,
  onClick,
}: {
  id: "light" | "dark" | "system";
  label: string;
  selected: boolean;
  look: Appearance;
  onClick: () => void;
}) {
  return (
    <button
      role="radio"
      aria-checked={selected}
      aria-label={label}
      onClick={onClick}
      className="flex w-24 flex-col items-center gap-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div
        className={cn(
          "relative h-16 w-full overflow-hidden rounded-lg border transition-shadow",
          selected ? "border-ring ring-2 ring-ring" : "border-border"
        )}
      >
        {id === "system" ? (
          <div className="flex h-full w-full">
            <div className="w-1/2 overflow-hidden">
              <ThemeMock dark={false} look={look} />
            </div>
            <div className="w-1/2 overflow-hidden">
              <ThemeMock dark look={look} />
            </div>
          </div>
        ) : (
          <ThemeMock dark={id === "dark"} look={look} />
        )}
      </div>
      <span className="flex items-center gap-1 text-caption text-muted-foreground">
        {selected && <Check className="size-3 text-foreground" />}
        {label}
      </span>
    </button>
  );
}

/** Settings.efforts key of Claude's subagent effort (model.rs SUBAGENT_EFFORT_KEY) */
const SUBAGENT_EFFORT_KEY = "claude:subagent";
/** `claude --effort` levels (model.rs Provider::efforts) */
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const sessionTokens = (s: SessionInfo) => (s.tokens_in ?? 0) + (s.tokens_out ?? 0);
const sessionModel = (s: SessionInfo, lang?: string) =>
  (s.last_model?.trim() ? s.last_model : null) ?? s.model ?? t(lang, "settings.common.cliDefault");
// counted in Rust (main::summary): the list carries no transcripts
const userMsgs = (s: SessionSummary) => s.user_rows;
const fmtDate = (ts: number) =>
  new Date(ts * 1000).toLocaleString(uiLocale(), {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const sum = <S,>(xs: S[], f: (s: S) => number) => xs.reduce((n, x) => n + f(x), 0);

type HistorySort = "recent" | "tokens" | "messages";

/** Session-level ledger — searchable, filterable by provider, grouped by
 *  date; rows open directly or expand in place to a detail view. */
function HistoryPage({
  sessions,
  profiles,
  onOpenSession,
  lang,
}: {
  sessions: SessionSummary[];
  profiles: Profile[];
  onOpenSession: (id: string) => void;
  lang?: string;
}) {
  const T = (k: I18nKey, v?: Vars) => t(lang, k, v);
  const [q, setQ] = useState("");
  const [prov, setProv] = useState<Provider | "all">("all");
  const [sort, setSort] = useState<HistorySort>("recent");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Turkish-safe fold (İstanbul ↔ istanbul, IŞIK ↔ ışık) — lib/search
  const query = foldCase(q.trim());
  const profileOf = (s: SessionInfo) => profiles.find((p) => p.id === s.profile_id);

  const providersUsed = useMemo(
    () => [...new Set(sessions.map((s) => profileOf(s)?.provider).filter((p): p is Provider => !!p))],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, profiles]
  );

  const rows = useMemo(() => {
    const r = sessions.filter((s) => {
      const p = profileOf(s);
      if (prov !== "all" && p?.provider !== prov) return false;
      return (
        !query ||
        foldIncludes(s.title, query) ||
        foldIncludes(s.workdir, query) ||
        foldIncludes(sessionModel(s, lang), query) ||
        (p?.provider ?? "").includes(query) ||
        foldIncludes(p?.label ?? "", query)
      );
    });
    return r.sort((a, b) =>
      sort === "tokens"
        ? sessionTokens(b) - sessionTokens(a)
        : sort === "messages"
          ? userMsgs(b) - userMsgs(a)
          : b.updated_at - a.updated_at
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, profiles, query, lang, prov, sort]);

  // date buckets only make sense for the chronological sort
  const bucketOf = (ts: number) => {
    const d = new Date(ts * 1000);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const day = 86400_000;
    if (d.getTime() >= today.getTime()) return T("settings.history.group.today");
    if (d.getTime() >= today.getTime() - day) return T("settings.history.group.yesterday");
    if (d.getTime() >= today.getTime() - 6 * day) return T("settings.history.group.week");
    return T("settings.history.group.older");
  };

  const totIn = sum(sessions, (s) => s.tokens_in ?? 0);
  const totOut = sum(sessions, (s) => s.tokens_out ?? 0);
  const msgs = sum(sessions, userMsgs);

  let lastBucket = "";
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-muted-foreground">
        <span><b className="font-semibold text-foreground tabular-nums">{sessions.length}</b> {T(sessions.length === 1 ? "settings.history.sessionWord" : "settings.history.sessionsWord")}</span>
        <span><b className="font-semibold text-foreground tabular-nums">{msgs}</b> {T(msgs === 1 ? "settings.history.messageWord" : "settings.history.messagesWord")}</span>
        <span><b className="font-semibold text-foreground tabular-nums">{fmtTok(totIn)}</b> {T("settings.history.inWord")}</span>
        <span><b className="font-semibold text-foreground tabular-nums">{fmtTok(totOut)}</b> {T("settings.history.outWord")}</span>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={T("settings.history.searchPlaceholder")}
            aria-label={T("settings.history.searchPlaceholder")}
            className="h-8 pl-8 text-label"
          />
        </div>
        <Select value={sort} onValueChange={(v) => setSort(v as HistorySort)}>
          <SelectTrigger size="sm" className="w-36 text-label" aria-label={T("settings.history.sortAria")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="recent">{T("settings.history.sort.recent")}</SelectItem>
            <SelectItem value="tokens">{T("settings.history.sort.tokens")}</SelectItem>
            <SelectItem value="messages">{T("settings.history.sort.messages")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {providersUsed.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label={T("settings.history.filterAria")}>
          {(["all", ...providersUsed] as const).map((p) => (
            <button
              key={p}
              role="radio"
              aria-checked={prov === p}
              onClick={() => setProv(p)}
              className={cn(
                "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                prov === p
                  ? "border-ring/60 bg-ring/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              )}
            >
              {p !== "all" && <span className="size-1.5 rounded-full" style={{ background: provColor(p) }} />}
              {p === "all" ? T("settings.history.filterAll") : providerName(p)}
            </button>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-col">
        {rows.length === 0 && (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-border px-6 py-10 text-center">
            <History className="size-6 text-muted-foreground" aria-hidden />
            <div className="mt-2 text-label text-muted-foreground">
              {query ? T("settings.history.noMatch", { q }) : T("settings.history.empty")}
            </div>
          </div>
        )}
        {rows.map((s) => {
          const p = profileOf(s);
          const msgs = userMsgs(s);
          const tin = s.tokens_in ?? 0;
          const tout = s.tokens_out ?? 0;
          const ctxPct =
            s.context_used && s.context_window
              ? Math.min(100, Math.round((s.context_used / s.context_window) * 100))
              : null;
          const open = expandedId === s.id;
          const bucket = sort === "recent" ? bucketOf(s.updated_at) : "";
          const header = bucket && bucket !== lastBucket ? bucket : null;
          lastBucket = bucket || lastBucket;
          const agentMsgs = s.agent_text_rows;
          const toolMsgs = s.tool_rows;
          return (
            <div key={s.id}>
              {header && (
                <div className="mb-1.5 mt-3 px-1 text-caption font-medium text-muted-foreground first:mt-0">
                  {header}
                </div>
              )}
              <div className={cn("group mb-1.5 rounded-xl border bg-secondary/30 transition-colors", open ? "border-ring/40" : "border-border hover:bg-secondary/60")}>
                <div className="flex items-center gap-3 px-3 py-2.5">
                  <div
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background/60"
                    style={p ? { boxShadow: `inset 0 -2px 0 ${provColor(p.provider, 0.7)}` } : undefined}
                  >
                    {p ? <ProviderLogo provider={p.provider} /> : <History className="size-3.5 text-muted-foreground" />}
                  </div>
                  {/* the row itself opens the session (the list's main job);
                      details live behind the chevron */}
                  <button
                    onClick={() => onOpenSession(s.id)}
                    title={T("settings.history.open")}
                    className="min-w-0 flex-1 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="truncate text-body font-medium">{sessionTitle(s.title, T)}</div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
                      <span className="truncate">{basename(s.workdir)}</span>
                      <span aria-hidden>·</span>
                      <span className="max-w-40 truncate font-mono text-caption">{sessionModel(s, lang)}</span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0 tabular-nums">{nMsgs(lang, msgs)}</span>
                    </div>
                  </button>
                  <div className="hidden shrink-0 text-right sm:block">
                    <div className="text-label font-medium tabular-nums">
                      {tin + tout > 0 ? fmtTok(tin + tout) : "—"}
                    </div>
                    <div className="text-caption tabular-nums text-muted-foreground">{fmtDate(s.updated_at)}</div>
                  </div>
                  <button
                    aria-label={T("settings.history.open")}
                    title={T("settings.history.open")}
                    onClick={() => onOpenSession(s.id)}
                    className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ArrowUpRight className="size-4" />
                  </button>
                  <button
                    aria-expanded={open}
                    aria-label={open ? T("settings.history.collapse") : T("settings.history.details")}
                    title={open ? T("settings.history.collapse") : T("settings.history.details")}
                    onClick={() => setExpandedId(open ? null : s.id)}
                    className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight className={cn("size-4 transition-transform duration-150", open && "rotate-90")} />
                  </button>
                </div>
                {open && (
                  <div className="border-t border-border/60 px-3.5 py-3">
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { l: T("settings.history.tokensIn"), v: fmtTok(tin) },
                        { l: T("settings.history.tokensOut"), v: fmtTok(tout) },
                        { l: T("settings.history.context"), v: ctxPct !== null ? T("chat.quota.percent", { n: ctxPct }) : "—", pct: ctxPct },
                      ].map((c) => (
                        <div key={c.l} className="rounded-lg bg-background/50 px-2.5 py-2">
                          <div className="text-caption text-muted-foreground">{c.l}</div>
                          <div className="mt-0.5 text-body font-semibold tabular-nums">{c.v}</div>
                          {"pct" in c && c.pct != null && (
                            <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                              <div
                                className={cn("h-full rounded-full", c.pct > 85 ? "bg-destructive" : "bg-ring/80")}
                                style={{ width: `${c.pct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-label">
                      {[
                        { l: T("settings.history.provider"), v: p ? providerAccountName(p, profiles) : "—" },
                        { l: T("settings.history.model"), v: sessionModel(s, lang) + (s.effort ? ` · ${effortLabel(s.effort, T)}` : ""), mono: true },
                        { l: T("settings.history.folder"), v: s.workdir, mono: true },
                        { l: T("settings.usage.messages"), v: T("settings.history.msgBreakdown", { user: msgs, agent: agentMsgs, tool: toolMsgs }) },
                        { l: T("settings.history.providerSession"), v: s.cli_session_id ? `${s.cli_session_id.slice(0, 13)}…` : T("settings.common.none"), mono: true },
                        { l: T("settings.history.handoffs"), v: s.handoffs.length > 0 ? String(s.handoffs.length) : T("settings.common.none") },
                        { l: T("settings.history.created"), v: fmtDate(s.created_at) },
                        { l: T("settings.history.updated"), v: fmtDate(s.updated_at) },
                      ].map((d) => (
                        <div key={d.l} className="min-w-0">
                          <dt className="text-caption font-medium text-muted-foreground">{d.l}</dt>
                          <dd className={cn("mt-0.5 truncate", d.mono && "font-mono text-caption")} title={d.v}>
                            {d.v}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <div className="mt-3 flex justify-end">
                      <Button size="sm" className="h-7 text-label" onClick={() => onOpenSession(s.id)}>
                        {T("settings.history.open")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

export default function SettingsModal({
  settings,
  profiles,
  sessions,
  account,
  onSave,
  onClearSessions,
  onClose,
  onOpenMcpDirectory,
  onOpenSession,
  onShowTour,
  onLogout,
  onSignIn,
  onSignOutProfile,
  runningTurns,
  onPreview,
  onAddAccount,
  onRenameProfile,
  onLoginProfile,
  onEditEndpoint,
  initialCat,
  mcpServer,
  visible = true,
  activeSessionId,
}: Props) {
  const [s, setS] = useState<Settings>({ ...settings });
  // the settings `s` was staged from: saved elsewhere meanwhile (the
  // composer's mode, a star, the transcript view…), the page takes the new
  // values for every field the person didn't change here, so they show and a
  // Save keeps them (lib/settings-rebase.ts)
  const [base, setBase] = useState<Settings>(settings);
  const T = (k: I18nKey, v?: Vars) => t(s.language, k, v);
  // "free" (and the dev bypass) isn't shown — only a real paid plan is
  const paidPlan = account?.plan && account.plan !== "free" && account.plan !== "dev" ? account.plan : null;
  // the page asked for, else the one this viewer had open last, else
  // Appearance (the optional account page once greeted every opening)
  const [cat, setCat] = useState<Cat>(() => openingCat(initialCat, readSettingsCat(), CAT_IDS));
  useEffect(() => writeSettingsCat(cat), [cat]);
  const [newShortcut, setNewShortcut] = useState<Shortcut>({
    name: "",
    prompt: "",
  });
  const [confirmClear, setConfirmClear] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const update = useUpdate();
  const updateWords = cardWords(update);
  const [accountSessions, setAccountSessions] = useState<AccountSession[] | null>(null);
  const [sessionsFailed, setSessionsFailed] = useState<string | null>(null);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  // shortcut being edited (its original name) — null = adding a new one
  const [editingShortcut, setEditingShortcut] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // each category starts at the top — the scroll container is shared
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [cat]);
  const [appVersion, setAppVersion] = useState<string>("");
  // epoch s of this build (0 = a local build)
  const [appBuilt, setAppBuilt] = useState(0);
  // no official build: it takes no update (main.rs official_build)
  const [fromSource, setFromSource] = useState(false);
  const [recording, setRecording] = useState<null | "toggle" | "capture" | "app">(null);
  // a global hotkey refused because the app uses those keys itself: the
  // system would take them before Renviel (lib/keybindings.ts hotkeyClash)
  const [hotkeyProblem, setHotkeyProblem] = useState<{ which: "toggle" | "capture"; text: string } | null>(null);
  // the saved global hotkey didn't register (another app held the combo at
  // launch) — Keyboard shows it with a retry, since Save stays disabled
  // while nothing changed
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  useEffect(() => {
    api.hotkeyStatus().then(setHotkeyError).catch(() => {});
  }, []);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  useEffect(() => {
    // the beta keeps its version number — the build date tells builds apart
    api
      .buildInfo()
      .then((b) => {
        setAppVersion(b.version);
        setAppBuilt(b.built);
        setFromSource(b.built === 0);
      })
      .catch(() => getVersion().then(setAppVersion).catch(() => setAppVersion("")));
  }, []);
  // opened again at a page (Settings → Usage from the rail, the terminal's
  // menu → Shortcuts) while it kept staged edits: that page
  useEffect(() => {
    if (visible && initialCat) setCat(initialCat);
  }, [visible, initialCat]);
  // live preview of appearance changes while the page shows; App drops it
  // when it hides, closes or saves
  useEffect(() => {
    if (!visible) return;
    onPreview({
      theme: s.theme,
      ui_scale: s.ui_scale ?? 1,
      density: s.density ?? "comfortable",
      language: s.language ?? "system",
      appearance: s.appearance,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, s.theme, s.ui_scale, s.density, s.language, s.appearance]);
  // stable React keys for MCP rows, index-aligned with s.mcp_servers
  const [mcpKeys, setMcpKeys] = useState<string[]>(() =>
    (settings.mcp_servers ?? []).map(() => uid())
  );
  useEffect(() => {
    if (settings === base) return;
    // from the newest staged state: an edit queued in the same frame as this
    // effect must not be replaced by a copy built from an older render
    setS((prev) => rebaseSettings(prev, base, settings));
    // a server row keeps its fields in a copy of its own: fresh rows when more than
    // the accounts changed elsewhere (not after this page's own Save)
    const rows = (x: Settings) => JSON.stringify((x.mcp_servers ?? []).map((v) => [v.name, v.command, v.args, v.env]));
    if (rows(settings) !== rows(base) && rows(settings) !== rows(s)) setMcpKeys((keys) => keys.map(() => uid()));
    setBase(settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  // a list of servers that came from elsewhere gets fresh rows (kept beside
  // the updater above, which must stay pure)
  const mcpShape = (s.mcp_servers ?? []).length;
  useEffect(() => {
    setMcpKeys((keys) => (keys.length === mcpShape ? keys : (s.mcp_servers ?? []).map(() => uid())));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcpShape]);

  // the page stays mounted while hidden: another account must not find this
  // one's devices, or its half-confirmed delete
  const accountId = account?.id;
  useEffect(() => {
    setAccountSessions(null);
    setSessionsFailed(null);
    setConfirmDeleteAccount(false);
    setDeletingAccount(false);
  }, [accountId]);
  // live sessions, each time the Renviel account page opens (the list already
  // there stays up meanwhile) and when the account changes
  useEffect(() => {
    if (!visible || cat !== "account" || !accountId || account?.provider === "dev") return;
    let live = true;
    setSessionsFailed(null);
    api
      .accountSessions()
      .then((list) => live && setAccountSessions(list))
      .catch((e) => {
        // the sign-in ended: the page now shows "Not signed in", so say why
        if (signInEnded(e)) toast.error(codeText(e));
        else if (live) setSessionsFailed(String(e) === "account:keychain" ? codeText(e) : T("settings.account.sessionsFailed"));
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, cat, accountId]);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) =>
    setS((p) => ({ ...p, [k]: v }));
  // Settings → Appearance beyond the theme (AppearanceSettings.tsx)
  const look = appearanceOf(s);
  const setLook = (patch: Partial<Appearance>) => setS((p) => ({ ...p, appearance: { ...appearanceOf(p), ...patch } }));

  // providers with at least one authenticated profile — expanded by default
  // in the Models accordion
  const activeProviders = new Set<Provider>(
    profiles.filter((pr) => pr.account_hint).map((pr) => pr.provider)
  );
  const [openProviders, setOpenProviders] = useState<Set<Provider>>(
    () => new Set(activeProviders)
  );
  const [providerModels, setProviderModels] = useState<
    Record<string, ModelInfo[] | undefined>
  >({});
  const toggleProvider = (id: Provider) =>
    setOpenProviders((prev) => {
      const n = new Set(prev);
      if (n.has(id)) {
        n.delete(id);
      } else {
        n.add(id);
        // lazy-load the model catalog the first time a provider is expanded
        if (providerModels[id] === undefined) {
          loadModels(id)
            .then((ms) =>
              setProviderModels((p) => ({ ...p, [id]: ms }))
            )
            .catch(() => setProviderModels((p) => ({ ...p, [id]: [] })));
        }
      }
      return n;
    });
  // logged-in providers start expanded — load their catalogs immediately
  useEffect(() => {
    for (const id of activeProviders) {
      loadModels(id)
        .then((ms) => setProviderModels((p) => ({ ...p, [id]: ms })))
        .catch(() => setProviderModels((p) => ({ ...p, [id]: [] })));
    }
    // once on mount — the expanded set is seeded from these providers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const active = CATS.find((c) => c.id === cat)!;
  // settings search — label, group title and per-category keywords
  const q = foldCase(query.trim());
  const matches = (c: (typeof CATS)[number], groupTitle: I18nKey) => catMatches(c, groupTitle, q, s.language);
  const visibleCats = GROUPS.flatMap((g) => g.cats.filter((c) => matches(c, g.title)));
  useEffect(() => {
    if (q && visibleCats.length && !visibleCats.some((c) => c.id === cat)) setCat(visibleCats[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const onNavKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const i = visibleCats.findIndex((c) => c.id === cat);
    const next = visibleCats[(i + (e.key === "ArrowDown" ? 1 : visibleCats.length - 1)) % visibleCats.length];
    if (!next) return;
    setCat(next.id);
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>(`[data-cat="${next.id}"]`)?.focus()
    );
  };
  const shortcuts = s.shortcuts ?? [];

  // ---- unsaved-changes tracking: everything below the account/data
  // actions is staged in `s` and only persists on Save
  // the avatar's look (lib/my-avatar.ts) shows at once in the rail, like the
  // theme's preview, but Cancel puts it back: kept only on Save (owner,
  // 2026-11-30)
  const lookAtOpen = useRef(JSON.stringify(loadLook()));
  const myLook = useMyLook();
  const lookDirty = JSON.stringify(myLook) !== lookAtOpen.current;
  const lookDirtyRef = useRef(lookDirty);
  lookDirtyRef.current = lookDirty;
  const revertLook = () => {
    if (lookDirtyRef.current) saveLook(JSON.parse(lookAtOpen.current));
  };
  // leaving the page any other way (a session, Home) drops it too
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => revertLook(), []);
  // The page takes the keyboard while it shows: opened with its shortcut from
  // the message box, what was typed (and Enter, and Esc) still went to the box
  // under it. Closing gives it back, unless something else has it by then.
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!visible) return;
    const root = rootRef.current;
    const was = document.activeElement as HTMLElement | null;
    if (!root || root.contains(was)) return;
    root.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (now && now !== document.body && !root.contains(now)) return;
      if (was && was !== document.body && was.isConnected) was.focus({ preventScroll: true });
    };
  }, [visible]);
  // the token budgets an import or a reset brings (lib/budgets.ts; kept outside
  // settings.json): staged like the rest, written on Save
  const [budgetsNext, setBudgetsNext] = useState<BudgetPrefs | null>(null);
  // (a JSON of every setting: once per change of `s` or of what it was
  // staged from, not per render)
  const baseJson = useMemo(() => JSON.stringify(base), [base]);
  const settingsDirty = useMemo(() => JSON.stringify(s) !== baseJson, [s, baseJson]);
  const dirty = settingsDirty || lookDirty || budgetsNext != null;
  const mcpServers = s.mcp_servers ?? [];
  const mcpProblems = mcpServers.map((x) => (blankMcpServer(x) ? [] : mcpErrors(x, mcpServers, s.language)));
  const invalid = mcpProblems.some((e) => e.length > 0);

  /** close (or navigate away) — asks before dropping staged edits */
  const leave = async (then: () => void) => {
    if (
      dirty &&
      !(await confirmDialog(
        T("settings.unsaved.confirm"),
        T("settings.footer.unsaved"),
        { yes: "discardEdits" }
      ))
    )
      return;
    revertLook();
    then();
  };

  const setModelDefault = (id: Provider, v: string) => {
    const next = { ...s.models };
    // "CLI default" removes the key — an empty string used to reach the CLI
    // as `-m ""`
    if (v.trim()) next[id] = v;
    else delete next[id];
    set("models", next);
  };
  const setEffortDefault = (id: Provider, v: string) => {
    const next = { ...(s.efforts ?? {}) };
    if (v) next[id] = v;
    else delete next[id];
    set("efforts", next);
  };

  const recordHotkey = (which: "toggle" | "capture", accel: string) => {
    const p = hotkeyClash(s.keybindings, accel);
    if (p) {
      const keys = prettyAccel(accel);
      const other = p.kind === "conflict" ? BINDINGS.find((b) => b.id === p.with) : undefined;
      setHotkeyProblem({ which, text: other ? T("keys.conflict", { keys, name: T(other.label) }) : T("keys.reserved", { keys }) });
      return;
    }
    setHotkeyProblem(null);
    set(which === "toggle" ? "global_hotkey" : "capture_hotkey", accel);
  };
  const hotkeyAlert = (which: "toggle" | "capture") =>
    hotkeyProblem?.which === which && (
      <p role="alert" className="px-3.5 py-2 text-right text-label text-warn">
        {hotkeyProblem.text}
      </p>
    );

  // ---- shortcuts form validation
  const scName = newShortcut.name.trim();
  const scNameInvalid = !!scName && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(scName);
  const scDuplicate =
    !!scName && scName !== editingShortcut && shortcuts.some((x) => x.name === scName);
  // Renviel's own /undo, /fork… win the name in the / menu: a prompt by that
  // name could never be picked there (lib/slash-commands.ts)
  const scBuiltin = !scNameInvalid && isBuiltinCommand(scName);
  const scProblem = scNameInvalid
    ? T("settings.shortcuts.nameInvalid")
    : scBuiltin
      ? T("settings.shortcuts.builtin", { name: scName })
      : scDuplicate
        ? T("settings.shortcuts.duplicate", { name: scName })
        : null;

  return (
    // a page of the main area (owner, 2026-11-27), in the main card like
    // Customize: the categories on the left, the page on the right, each under
    // a card row (TopBar); Esc closes it unless a field being recorded or
    // renamed takes the key
    <section
      data-settings-root
      ref={rootRef}
      tabIndex={-1}
      aria-label={t(s.language, "settings.title")}
      className="flex h-full min-h-0 min-w-0 outline-none"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || recording || renaming) return;
        if ((e.target as Element | null)?.closest?.("[role=dialog], [role=menu], [role=listbox]")) return;
        e.preventDefault();
        void leave(onClose);
      }}
    >
          {/* category nav */}
          <nav
            aria-label={T("settings.nav.aria")}
            onKeyDown={onNavKey}
            className="flex w-56 shrink-0 flex-col border-r border-border bg-sidebar"
          >
            <TopBar className="flex items-center px-4 text-title font-semibold">{t(s.language, "settings.title")}</TopBar>
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2 pt-3">
            <div className="relative mb-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={T("settings.search.placeholder")}
                aria-label={T("settings.search.placeholder")}
                className="h-7 w-full rounded-md border border-border bg-background/60 pl-7 pr-2 text-label outline-none placeholder:text-muted-foreground/70 kbd:focus-visible:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-foreground/[0.07]"
              />
            </div>
            {visibleCats.length === 0 && (
              <div className="px-2.5 py-2 text-label text-muted-foreground">{T("settings.search.noMatches")}</div>
            )}
            {GROUPS.map((g, i) => {
              const cats = g.cats.filter((c) => matches(c, g.title));
              if (!cats.length) return null;
              return (
              <div key={g.title} className={cn(i > 0 && !q && "mt-3 border-t border-border/50 pt-1")}>
                <div className={cn("px-2.5 pb-1.5 pt-3 text-caption font-medium text-muted-foreground", i === 0 && "pt-1")}>
                  {t(s.language, g.title)}
                </div>
                {cats.map((c) => (
                  <button
                    key={c.id}
                    data-cat={c.id}
                    aria-current={cat === c.id ? "page" : undefined}
                    onClick={() => setCat(c.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body transition-colors",
                      cat === c.id
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    )}
                  >
                    <c.icon className="size-4 shrink-0" />
                    {/* one line, selected (font-medium) or not: a label that
                        wrapped moved every item under it */}
                    <span className="min-w-0 truncate whitespace-nowrap">{t(s.language, c.label)}</span>
                  </button>
                ))}
              </div>
              );
            })}
            </div>
          </nav>

          {/* content */}
          <div className="flex min-w-0 flex-1 flex-col">
            <TopBar className="flex items-center justify-between gap-3 pl-6 pr-2">
              <span className="truncate text-title font-semibold">{t(s.language, active.label)}</span>
              <button
                type="button"
                data-testid="settings-close"
                onClick={() => void leave(onClose)}
                aria-label={t(s.language, "settings.close")}
                title={t(s.language, "settings.close")}
                className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </TopBar>
            <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
              {/* a readable column on a wide window */}
              <div data-settings-page className="mx-auto w-full max-w-3xl px-6 py-5">
              <PageErrorBoundary key={cat} lang={s.language}>
              {/* not signed in: the account is optional, and the way in */}
              {cat === "account" && !account && (
                <>
                  <GroupTitle>{T("settings.account.renvielAccount")}</GroupTitle>
                  <Card>
                    <div className="flex items-center gap-3 px-3.5 py-4">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground">
                        <UserRound className="size-5" aria-hidden />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-body font-medium">{T("settings.account.signedOutTitle")}</div>
                        <div className="mt-0.5 text-label leading-snug text-muted-foreground">
                          {T("settings.account.signedOutBody")}
                        </div>
                      </div>
                      {onSignIn && (
                        <Button size="sm" className="shrink-0" onClick={() => void leave(onSignIn)}>
                          {T("settings.account.signIn")}
                        </Button>
                      )}
                    </div>
                  </Card>
                </>
              )}
              {cat === "account" && account && (
                <>
                  <GroupTitle>{T("settings.account.renvielAccount")}</GroupTitle>
                  <Card>
                    <div className="flex items-center gap-3 px-3.5 py-4">
                      {account?.avatar_url ? (
                        <img
                          src={account.avatar_url}
                          alt=""
                          className="h-10 w-10 rounded-full border border-border"
                        />
                      ) : (
                        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-title font-semibold text-primary">
                          {(account?.name || account?.email || "?")
                            .slice(0, 1)
                            .toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body font-medium">
                          {account?.name || account?.email || T("settings.account.signedIn")}
                        </div>
                        <div className="truncate text-label text-muted-foreground">
                          {account?.name && account?.email
                            ? account.email
                            : T(account?.provider === "github" ? "settings.account.viaGithub" : account?.provider === "google" ? "settings.account.viaGoogle" : "settings.account.viaEmail")}
                        </div>
                      </div>
                      {paidPlan && (
                        <span className="shrink-0 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-caption font-medium capitalize text-muted-foreground">
                          {paidPlan}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={T("settings.account.signOutAria")}
                        title={T("settings.account.signOutTitle")}
                        onClick={async () => {
                          if (
                            await confirmDialog(
                              T("settings.account.signOutConfirm"),
                              T("settings.account.signOut"),
                              { yes: "signOut" }
                            )
                          )
                            onLogout();
                        }}
                        className="group flex h-7 shrink-0 items-center overflow-hidden rounded-md px-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                      >
                        <LogOut className="size-3.5 shrink-0" />
                        <span className="max-w-0 overflow-hidden whitespace-nowrap text-label font-medium opacity-0 transition-all duration-200 ease-out group-hover:ml-1 group-hover:max-w-[60px] group-hover:opacity-100 group-focus-visible:ml-1 group-focus-visible:max-w-[60px] group-focus-visible:opacity-100">
                          {T("settings.account.signOut")}
                        </span>
                      </button>
                    </div>
                  </Card>

                  {/* live worker sessions for this account */}
                  {account && account.provider !== "dev" && (
                    <>
                      <GroupTitle>{T("settings.account.activeSessions")}</GroupTitle>
                      <Card>
                        {sessionsFailed ? (
                          <div className="px-3.5 py-3 text-label text-muted-foreground">
                            {sessionsFailed}
                          </div>
                        ) : accountSessions === null ? (
                          <div className="px-3.5 py-3 text-label text-muted-foreground">
                            {T("settings.common.loading")}
                          </div>
                        ) : accountSessions.length === 0 ? (
                          <div className="px-3.5 py-3 text-label text-muted-foreground">
                            {T("settings.account.noSessions")}
                          </div>
                        ) : (
                          accountSessions.map((sess) => (
                            <div
                              key={sess.id}
                              className="flex items-center gap-3 px-3.5 py-3"
                            >
                              <MonitorSmartphone className="size-4 shrink-0 text-muted-foreground" />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-body font-medium">
                                  {deviceLabel(sess.user_agent, s.language)}
                                </div>
                                <div className="text-caption text-muted-foreground">
                                  {T("settings.account.sessionDates", {
                                    created: new Date(sess.created_at * 1000).toLocaleDateString(uiLocale()),
                                    expires: new Date(sess.expires_at * 1000).toLocaleDateString(uiLocale()),
                                  })}
                                </div>
                              </div>
                              {sess.current && (
                                <span className="shrink-0 rounded-full border border-border bg-secondary px-2 py-0.5 text-caption text-muted-foreground">
                                  {T("settings.account.thisDevice")}
                                </span>
                              )}
                            </div>
                          ))
                        )}
                        {!sessionsFailed && accountSessions && accountSessions.length > 1 && (
                          <div className="flex items-center justify-between px-3.5 py-2.5">
                            <span className="text-label text-muted-foreground">
                              {T("settings.account.othersLoseAccess")}
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-label text-destructive hover:bg-destructive/10 hover:text-destructive"
                              onClick={async () => {
                                try {
                                  await api.accountRevokeOthers();
                                  setAccountSessions((prev) =>
                                    prev?.filter((x) => x.current) ?? null
                                  );
                                  toast.success(T("settings.account.othersSignedOut"));
                                } catch (e) {
                                  toast.error(codeText(e));
                                }
                              }}
                            >
                              {T("settings.account.signOutOthers")}
                            </Button>
                          </div>
                        )}
                      </Card>

                      <GroupTitle>{T("settings.account.dangerZone")}</GroupTitle>
                      <Card>
                        <Row
                          label={T("settings.account.delete")}
                          desc={T("settings.account.deleteDesc")}
                        >
                          {confirmDeleteAccount ? (
                            <div className="flex gap-1.5">
                              <Button
                                variant="destructive"
                                size="sm"
                                className="h-7 px-2 text-label"
                                disabled={deletingAccount}
                                onClick={async () => {
                                  if (deletingAccount) return;
                                  setDeletingAccount(true);
                                  try {
                                    const outcome = await api.accountDelete();
                                    // no token to ask the server with: the person is
                                    // signed out here, the account still exists
                                    if (outcome === "signed-out-only") {
                                      toast.warning(T("settings.account.deleteSignedOutOnly"));
                                    }
                                  } catch (e) {
                                    toast.error(signInEnded(e) ? T("settings.account.deleteEnded") : codeText(e));
                                    setDeletingAccount(false);
                                  }
                                }}
                              >
                                {deletingAccount ? T("settings.account.deleting") : T("settings.common.delete")}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-label"
                                disabled={deletingAccount}
                                onClick={() => setConfirmDeleteAccount(false)}
                              >
                                {T("settings.cancel")}
                              </Button>
                            </div>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 w-full px-2 text-label text-destructive hover:text-destructive"
                              onClick={() => setConfirmDeleteAccount(true)}
                            >
                              {T("settings.account.delete")}
                            </Button>
                          )}
                        </Row>
                      </Card>
                    </>
                  )}

                  {/* the free tier isn't a "plan" worth showing — only paid ones */}
                  {paidPlan && (
                    <>
                      <GroupTitle>{T("settings.account.plan")}</GroupTitle>
                      <Card>
                        <Row
                          label={T("settings.account.planName", {
                            plan: paidPlan.replace(/^./, (c) => c.toUpperCase()),
                          })}
                        >
                          <span className="rounded-full border border-border bg-secondary px-2.5 py-0.5 text-caption font-medium text-muted-foreground">
                            {T("settings.account.planCurrent")}
                          </span>
                        </Row>
                      </Card>
                    </>
                  )}
                </>
              )}
              {cat === "accounts" && (
                <>
                  <GroupTitle>{T("settings.accounts.title")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">
                    {T("settings.accounts.desc")}
                  </p>
                  <div className="flex flex-col gap-2">
                    {profiles.length === 0 && (
                      <div className="rounded-xl border border-dashed border-border px-3.5 py-6 text-center text-label text-muted-foreground">
                        {T("settings.accounts.empty")}
                      </div>
                    )}
                    {profiles.map((p) => {
                      const used = sessions.filter((x) => x.profile_id === p.id).length;
                      return (
                        <div key={p.id} className="rounded-xl border border-border bg-secondary/30 px-3.5 py-2.5">
                          <div className="flex items-center gap-3">
                            <ProviderLogo provider={p.provider} className="h-6 w-6" />
                            <div className="min-w-0 flex-1">
                              {renaming?.id === p.id ? (
                                <Input
                                  autoFocus
                                  value={renaming.label}
                                  aria-label={T("settings.accounts.nameAria")}
                                  className="h-7 text-body"
                                  onChange={(e) => setRenaming({ id: p.id, label: e.target.value })}
                                  onKeyDown={(e) => {
                                    if (enterKey(e) && renaming.label.trim()) {
                                      onRenameProfile(p.id, renaming.label.trim());
                                      setRenaming(null);
                                    }
                                    if (e.key === "Escape") {
                                      e.stopPropagation();
                                      setRenaming(null);
                                    }
                                  }}
                                  onBlur={() => setRenaming(null)}
                                />
                              ) : (
                                <div className="truncate text-body font-medium">{accountName(p)}</div>
                              )}
                              <div className="truncate text-label text-muted-foreground">
                                {p.account_hint ? (
                                  (accountDetail(p, profiles) || !accountSignIn(p)) && (
                                    <>
                                      {accountDetail(p, profiles) ?? signInText(p, T)}
                                      {" · "}
                                    </>
                                  )
                                ) : (
                                  <>
                                    <span className="text-warn">{T("settings.accounts.notSignedIn")}</span>
                                    {" · "}
                                  </>
                                )}
                                <span>{providerName(p.provider)}</span>
                                {used > 0 && ` · ${nSessions(s.language, used)}`}
                                {(() => {
                                  // the sign-in ends soon: said here, beside "Sign in again"
                                  const d = loginEndsIn(p);
                                  return d === null ? null : <span className="text-warn">{` · ${loginEndText(d, T)}`}</span>;
                                })()}
                              </div>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={T("settings.accounts.renameAria", { name: p.label })}
                              title={T("settings.common.rename")}
                              className="text-muted-foreground"
                              onClick={() => setRenaming({ id: p.id, label: p.label })}
                            >
                              <Pencil />
                            </Button>
                            {p.endpoint ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-label"
                                onClick={() => onEditEndpoint(p.id)}
                              >
                                {T("endpoint.edit")}
                              </Button>
                            ) : (
                              <Button
                                variant={p.account_hint ? "ghost" : "outline"}
                                size="sm"
                                className="h-7 px-2 text-label"
                                onClick={() => onLoginProfile(p.id)}
                              >
                                {p.account_hint ? T("settings.accounts.signInAgain") : T("settings.accounts.signIn")}
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={T("settings.accounts.removeAria", { name: accountName(p) || p.provider })}
                              title={T("settings.accounts.removeTitle")}
                              className="h-7 shrink-0 gap-1 px-2 text-label text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              onClick={() => onSignOutProfile(p.id)}
                            >
                              <LogOut className="size-3.5" />
                              {T("settings.common.remove")}
                            </Button>
                          </div>
                          <SetupSyncRow profile={p} language={s.language} />
                        </div>
                      );
                    })}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3 gap-1.5"
                    onClick={() => void leave(onAddAccount)}
                  >
                    <Plus /> {T("settings.common.addAccount")}
                  </Button>
                </>
              )}

              {cat === "avatars" && (
                <>
                  <MyAvatarSection T={T} />
                  <SuggestionsSection T={T} />
                </>
              )}

              {cat === "appearance" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.theme")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label text-muted-foreground">
                    {T("settings.appearance.themeDesc")}
                  </p>
                  <div className="flex gap-3" role="radiogroup" aria-label={T("settings.section.theme")}>
                    <ThemeCard
                      id="light"
                      label={t(s.language, "settings.theme.light")}
                      selected={s.theme === "light"}
                      look={look}
                      onClick={() => set("theme", "light")}
                    />
                    <ThemeCard
                      id="dark"
                      label={t(s.language, "settings.theme.dark")}
                      selected={s.theme === "dark"}
                      look={look}
                      onClick={() => set("theme", "dark")}
                    />
                    <ThemeCard
                      id="system"
                      label={t(s.language, "settings.theme.system")}
                      selected={s.theme === "system"}
                      look={look}
                      onClick={() => set("theme", "system")}
                    />
                  </div>

                  <ColourCard value={look} onChange={setLook} T={T} systemRead={systemAccentNow() != null} />

                  <GroupTitle>{T("settings.appearance.display")}</GroupTitle>
                  <Card>
                    <Row label={T("settings.appearance.zoom")} desc={T("settings.appearance.zoomDesc")}>
                      <Select
                        value={String(s.ui_scale ?? 1)}
                        onValueChange={(v) => set("ui_scale", Number(v))}
                      >
                        <SelectTrigger aria-label={T("settings.appearance.zoom")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {[0.85, 0.9, 1, 1.1, 1.25].map((z) => (
                            <SelectItem key={z} value={String(z)}>
                              {T(z === 1 ? "settings.appearance.zoomDefault" : "settings.appearance.zoomPct", { pct: Math.round(z * 100) })}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Row>
                    <Row label={T("settings.appearance.density")} desc={T("settings.appearance.densityDesc")}>
                      <Segmented
                        stretch
                        label={T("settings.appearance.density")}
                        value={s.density ?? "comfortable"}
                        onChange={(d) => set("density", d)}
                        options={[
                          { v: "comfortable", l: T("settings.appearance.comfortable") },
                          { v: "compact", l: T("settings.appearance.compact") },
                        ]}
                      />
                    </Row>
                    <DisplayRows
                      value={look}
                      onChange={setLook}
                      T={T}
                      systemReduces={typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches}
                    />
                  </Card>

                  <SeasonSection value={look} onChange={setLook} T={T} />

                  <BackdropSection value={look} onChange={setLook} T={T} />

                  <CodeSection value={look} onChange={setLook} T={T} />

                  {LANG_CHOICE.on && (
                    <>
                      <GroupTitle>{T("settings.section.language")}</GroupTitle>
                      <Card>
                        <Row label={T("settings.section.language")} desc={T("settings.appearance.languageDesc")}>
                          <Select
                            value={s.language ?? "system"}
                            onValueChange={(v) => set("language", v as Settings["language"])}
                          >
                            <SelectTrigger aria-label={T("settings.section.language")}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="system">{T("settings.lang.system")}</SelectItem>
                              <SelectItem value="en">{T("settings.lang.en")}</SelectItem>
                              <SelectItem value="tr">{T("settings.lang.tr")}</SelectItem>
                            </SelectContent>
                          </Select>
                        </Row>
                      </Card>
                    </>
                  )}
                </>
              )}

              {cat === "memory" && <MemorySettings s={s} set={set} sessionId={activeSessionId ?? null} />}
              {cat === "personalization" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.customInstructions")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">
                    {T("settings.personal.desc")}
                  </p>
                  <Textarea
                    value={s.custom_instructions ?? ""}
                    onChange={(e) =>
                      set("custom_instructions", e.target.value)
                    }
                    placeholder={T("settings.personal.placeholder")}
                    aria-label={T("settings.section.customInstructions")}
                    className="min-h-28 text-body"
                  />
                  <div className="mt-2 flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground"
                      disabled={!s.custom_instructions}
                      onClick={() => set("custom_instructions", "")}
                    >
                      <Trash2 /> {T("settings.common.clear")}
                    </Button>
                  </div>

                  <GroupTitle>{T("settings.personal.newSessions")}</GroupTitle>
                  <Card>
                    <Row field
                      label={T("settings.personal.workdir")}
                      desc={T("settings.personal.workdirDesc")}
                    >
                      <div className="flex w-full gap-1">
                        <Input
                          value={s.default_workdir ?? ""}
                          aria-label={T("settings.personal.workdir")}
                          placeholder={T("settings.common.none")}
                          className="text-label"
                          onChange={(e) => set("default_workdir", e.target.value || null)}
                        />
                        <Button
                          variant="outline"
                          size="icon-sm"
                          aria-label={T("settings.common.chooseFolder")}
                          title={T("settings.common.chooseFolder")}
                          className="size-8 shrink-0"
                          onClick={async () => {
                            const d = await pickDir().catch(() => null);
                            if (d) set("default_workdir", d);
                          }}
                        >
                          <FolderOpen />
                        </Button>
                      </div>
                    </Row>
                  </Card>
                  <ChatPrefsSection s={s} set={set} />
                  <DictationSettings
                    lang={s.language}
                    words={s.dictation_words}
                    fillers={s.dictation_fillers}
                    onWords={(v) => set("dictation_words", v)}
                    onFillers={(v) => set("dictation_fillers", v)}
                  />
                </>
              )}

              {cat === "notifications" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.notifications")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label text-muted-foreground">
                    {T("settings.notify.desc")}
                  </p>
                  <Card>
                    <Row
                      label={T("settings.notify.done")}
                      desc={T("settings.notify.doneDesc")}
                    >
                      <Switch
                        label={T("settings.notify.done")}
                        checked={!!s.notify_done}
                        onChange={(v) => set("notify_done", v)}
                      />
                    </Row>
                    <Row
                      label={T("settings.notify.limit")}
                      desc={T("settings.notify.limitDesc")}
                    >
                      <Switch
                        label={T("settings.notify.limit")}
                        checked={!!s.notify_limit}
                        onChange={(v) => set("notify_limit", v)}
                      />
                    </Row>
                    <Row label={T("notify.approval")} desc={T("notify.approvalDesc")}>
                      <Switch
                        label={T("notify.approval")}
                        checked={s.notify_approval !== false}
                        onChange={(v) => set("notify_approval", v)}
                      />
                    </Row>
                    <Row label={T("notify.question")} desc={T("notify.questionDesc")}>
                      <Switch
                        label={T("notify.question")}
                        checked={s.notify_question !== false}
                        onChange={(v) => set("notify_question", v)}
                      />
                    </Row>
                    <BriefNoticeRow T={T} />
                    <Row
                      label={T("settings.notify.sound")}
                      desc={T("settings.notify.soundDesc")}
                    >
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-label text-muted-foreground"
                          onClick={() => playChime("done")}
                        >
                          {T("settings.notify.soundTest")}
                        </Button>
                        <Switch
                          label={T("settings.notify.sound")}
                          checked={!!s.notify_sound}
                          onChange={(v) => {
                            set("notify_sound", v);
                            if (v) playChime("done");
                          }}
                        />
                      </div>
                    </Row>
                    <Row label={T("settings.notify.keepAwake")} desc={T("settings.notify.keepAwakeDesc")}>
                      <Switch
                        label={T("settings.notify.keepAwake")}
                        checked={s.keep_awake !== false}
                        onChange={(v) => set("keep_awake", v)}
                      />
                    </Row>
                    {(IS_MAC || IS_WIN) && (
                      <Row
                        label={T(IS_MAC ? "island.setting" : "island.settingWin")}
                        desc={T(IS_MAC ? "island.settingDesc" : "island.settingDescWin")}
                      >
                        <Switch
                          label={T(IS_MAC ? "island.setting" : "island.settingWin")}
                          checked={s.notch_island !== false}
                          onChange={(v) => set("notch_island", v)}
                        />
                      </Row>
                    )}
                  </Card>
                </>
              )}

              {cat === "shortcuts" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.shortcuts")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">
                    {T("settings.shortcuts.descBefore")}
                    <code>{T("settings.keys.slashName")}</code>
                    {T("settings.shortcuts.descAfter")}
                  </p>
                  <div className="flex flex-col gap-2">
                    {shortcuts.length === 0 && (
                      <div className="rounded-xl border border-dashed border-border px-3.5 py-6 text-center text-label text-muted-foreground">
                        {T("settings.shortcuts.empty")}
                      </div>
                    )}
                    {shortcuts.map((sc) => (
                      <div
                        key={sc.name}
                        className={cn(
                          "flex items-start gap-2.5 rounded-xl border bg-secondary/30 px-3 py-2.5",
                          editingShortcut === sc.name ? "border-ring" : "border-border"
                        )}
                      >
                        <SlashSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="font-mono text-body">
                            /{sc.name}
                          </div>
                          <div className="truncate text-label text-muted-foreground">
                            {sc.prompt}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={T("settings.shortcuts.editAria", { name: sc.name })}
                          title={T("settings.common.edit")}
                          className="text-muted-foreground"
                          onClick={() => {
                            setEditingShortcut(sc.name);
                            setNewShortcut({ ...sc });
                          }}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={T("settings.shortcuts.deleteAria", { name: sc.name })}
                          title={T("settings.common.delete")}
                          className="text-muted-foreground hover:text-destructive"
                          onClick={async () => {
                            if (
                              !(await confirmDialog(
                                T("settings.shortcuts.deleteConfirm", { name: sc.name }),
                                T("settings.shortcuts.deleteTitle"),
                                { yes: "delete" }
                              ))
                            )
                              return;
                            set(
                              "shortcuts",
                              shortcuts.filter((x) => x.name !== sc.name)
                            );
                            if (editingShortcut === sc.name) {
                              setEditingShortcut(null);
                              setNewShortcut({ name: "", prompt: "" });
                            }
                          }}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-col gap-2 rounded-xl border border-border p-3">
                    <div className="text-label font-medium">
                      {editingShortcut
                        ? T("settings.shortcuts.editAria", { name: editingShortcut })
                        : T("settings.shortcuts.new")}
                    </div>
                    <Input
                      value={newShortcut.name}
                      placeholder={T("settings.shortcuts.namePlaceholder")}
                      aria-label={T("settings.shortcuts.nameAria")}
                      aria-invalid={!!scProblem}
                      className="text-label"
                      onChange={(e) =>
                        setNewShortcut((p) => ({
                          ...p,
                          name: e.target.value.replace(/^\/+/, ""),
                        }))
                      }
                    />
                    {scProblem && <div className="text-label text-destructive">{scProblem}</div>}
                    <Textarea
                      value={newShortcut.prompt}
                      aria-label={T("settings.shortcuts.promptAria")}
                      placeholder={T("settings.shortcuts.promptPlaceholder")}
                      className="min-h-16 text-label"
                      onChange={(e) =>
                        setNewShortcut((p) => ({
                          ...p,
                          prompt: e.target.value,
                        }))
                      }
                    />
                    <div className="flex justify-end gap-2">
                      {editingShortcut && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEditingShortcut(null);
                            setNewShortcut({ name: "", prompt: "" });
                          }}
                        >
                          {T("settings.cancel")}
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        disabled={
                          !scName ||
                          !newShortcut.prompt.trim() ||
                          !!scProblem
                        }
                        onClick={() => {
                          const entry = { name: scName, prompt: newShortcut.prompt.trim() };
                          set(
                            "shortcuts",
                            editingShortcut
                              ? shortcuts.map((x) => (x.name === editingShortcut ? entry : x))
                              : [...shortcuts, entry]
                          );
                          setEditingShortcut(null);
                          setNewShortcut({ name: "", prompt: "" });
                        }}
                      >
                        {editingShortcut ? <Check /> : <Plus />}
                        {editingShortcut ? T("settings.shortcuts.update") : T("settings.shortcuts.add")}
                      </Button>
                    </div>
                  </div>

                  <GroupTitle>{T("ws.qa.title")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">{T("ws.qa.desc", { keys: IS_MAC ? "⌥⌘1…9" : "Ctrl+Alt+1…9" })}</p>
                  <QuickActionsEditor value={s.quick_actions ?? []} onChange={(v) => set("quick_actions", v)} />

                  <GroupTitle>{T("ws.cli.title")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">{T("ws.cli.desc")}</p>
                  <CustomClisEditor value={s.custom_clis ?? []} onChange={(v) => set("custom_clis", v)} />

                  <GroupTitle>{T("settings.shortcuts.keyboard")}</GroupTitle>
                  <Card>
                    <Row field
                      label={T("settings.shortcuts.toggle")}
                      desc={T("settings.shortcuts.toggleDesc")}
                    >
                      <HotkeyField
                        recording={recording === "toggle"}
                        setRecording={(on) => {
                          if (on) setHotkeyProblem(null);
                          setRecording(on ? "toggle" : null);
                        }}
                        shown={s.global_hotkey === "" ? T("settings.shortcuts.disabled") : prettyAccel(s.global_hotkey ?? DEFAULT_HOTKEY)}
                        pressKeys={T("settings.shortcuts.pressKeys")}
                        recordAria={T("settings.shortcuts.recordAria")}
                        onRecord={(accel) => recordHotkey("toggle", accel)}
                        off={s.global_hotkey === ""}
                        resetLabel={T(s.global_hotkey === "" ? "settings.shortcuts.restore" : "settings.shortcuts.disable")}
                        resetAria={T(s.global_hotkey === "" ? "settings.shortcuts.restoreAria" : "settings.shortcuts.disableAria")}
                        onReset={() => set("global_hotkey", s.global_hotkey === "" ? DEFAULT_HOTKEY : "")}
                      />
                    </Row>
                    {hotkeyAlert("toggle")}
                    <Row field label={T("settings.shortcuts.capture")} desc={T("settings.shortcuts.captureDesc")}>
                      <HotkeyField
                        recording={recording === "capture"}
                        setRecording={(on) => {
                          if (on) setHotkeyProblem(null);
                          setRecording(on ? "capture" : null);
                        }}
                        shown={s.capture_hotkey ? prettyAccel(s.capture_hotkey) : T("settings.shortcuts.disabled")}
                        pressKeys={T("settings.shortcuts.pressKeys")}
                        recordAria={T("settings.shortcuts.recordAria")}
                        onRecord={(accel) => recordHotkey("capture", accel)}
                        off={!s.capture_hotkey}
                        resetLabel={T("settings.shortcuts.disable")}
                        resetAria={T("settings.shortcuts.disableAria")}
                        onReset={s.capture_hotkey ? () => set("capture_hotkey", "") : undefined}
                      />
                    </Row>
                    {hotkeyAlert("capture")}
                    <CaptureTextRow on={!!s.capture_text} onChange={(v) => set("capture_text", v)} />
                    {hotkeyError &&
                      (s.global_hotkey ?? DEFAULT_HOTKEY) === (settings.global_hotkey ?? DEFAULT_HOTKEY) &&
                      (s.capture_hotkey ?? "") === (settings.capture_hotkey ?? "") && (
                        <div className="flex items-center gap-2 px-3.5 py-2.5 text-label text-warn" title={hotkeyError}>
                          <Info className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1">{T("settings.shortcuts.inactive")}</span>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-6 shrink-0 px-2 text-caption"
                            onClick={() => api.hotkeyStatus(true).then(setHotkeyError).catch(() => {})}
                          >
                            {T("settings.shortcuts.retry")}
                          </Button>
                        </div>
                      )}
                  </Card>
                  <div className="mt-3 overflow-hidden rounded-xl border border-border">
                    <table className="w-full text-label">
                      <caption className="sr-only">{T("settings.shortcuts.tableCaption")}</caption>
                      <tbody className="divide-y divide-border">
                        {KEY_REFERENCE.map(([keys, what]) => (
                          <tr key={what}>
                            <td className="w-40 px-3.5 py-2 font-mono text-label text-foreground">{keys === "/name" ? T("settings.keys.slashName") : keys}</td>
                            <td className="px-3.5 py-2 text-muted-foreground">{T(what)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <AppShortcuts
                    value={s.keybindings}
                    hotkeys={{ toggle: s.global_hotkey ?? DEFAULT_HOTKEY, capture: s.capture_hotkey }}
                    onChange={(v) => set("keybindings", v)}
                    onRecording={(on) => setRecording(on ? "app" : null)}
                  />
                </>
              )}

              {cat === "models" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.providerSettings")}</GroupTitle>
                  <p className="-mt-1 mb-3 text-label leading-snug text-muted-foreground">
                    {T("settings.models.desc")}
                  </p>
                  <Card>
                    <Row field
                      label={T("settings.models.toolsDir")}
                      desc={T("settings.models.toolsDirDesc")}
                    >
                      <div className="flex w-full gap-1">
                        <Input
                          value={s.tools_dir ?? ""}
                          aria-label={T("settings.models.toolsDir")}
                          placeholder={T("settings.common.none")}
                          className="text-label"
                          onChange={(e) => set("tools_dir", e.target.value || null)}
                        />
                        <Button
                          variant="outline"
                          size="icon-sm"
                          aria-label={T("settings.models.chooseToolsDir")}
                          title={T("settings.models.chooseToolsDir")}
                          className="size-8 shrink-0"
                          onClick={async () => {
                            const d = await pickDir().catch(() => null);
                            if (d) set("tools_dir", d);
                          }}
                        >
                          <FolderOpen />
                        </Button>
                      </div>
                    </Row>
                  </Card>
                  <div className="h-3" />
                  <div className="flex flex-col gap-2">
                    {PROVIDERS.map((p) => {
                      const open = openProviders.has(p.id);
                      return (
                        <div
                          key={p.id}
                          className="rounded-xl border border-border bg-secondary/30"
                        >
                          <button
                            aria-expanded={open}
                            onClick={() => toggleProvider(p.id)}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left"
                          >
                            <ProviderLogo provider={p.id} />
                            <span className="text-body font-medium">
                              {p.name}
                            </span>
                            {activeProviders.has(p.id) && (
                              <StatusBadge tone="green">{T("settings.models.loggedIn")}</StatusBadge>
                            )}
                            <ChevronRight
                              className={cn(
                                "ml-auto size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                                open && "rotate-90"
                              )}
                            />
                          </button>
                          {open && (
                            <div className="divide-y divide-border border-t border-border">
                              {!activeProviders.has(p.id) && (
                                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-label text-muted-foreground">
                                  <span>
                                    {T("settings.models.noAccount", { name: p.name })}
                                  </span>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 shrink-0 px-2 text-label"
                                    onClick={() => void leave(onAddAccount)}
                                  >
                                    {T("settings.common.addAccount")}
                                  </Button>
                                </div>
                              )}
                              {p.perm.length > 0 && (
                                <Row
                                  label={T("settings.models.permission")}
                                  desc={T("settings.models.permissionDesc", { bin: p.bin })}
                                >
                                  <Select
                                    value={
                                      s.permissions[p.id] ?? p.defaultPerm
                                    }
                                    onValueChange={(v) =>
                                      set("permissions", {
                                        ...s.permissions,
                                        [p.id]: v,
                                      })
                                    }
                                  >
                                    <SelectTrigger aria-label={T("settings.models.permission")}>
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {permOrder(p.perm).map((o) => (
                                        <SelectItem key={o.id} value={o.id} className={cn(o.full && "text-warn focus:text-warn")}>
                                          <o.icon className={cn(o.full && "text-warn")} /> {o.labelKey ? T(o.labelKey) : o.label}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </Row>
                              )}
                              {p.model && (
                                <Row
                                  // the field's width whether a text box or a list
                                  // shows (a narrower one cut the placeholder)
                                  field
                                  label={T("settings.models.defaultModel")}
                                  desc={T("settings.models.defaultModelDesc")}
                                >
                                  {(() => {
                                    const ms = providerModels[p.id];
                                    if (ms === undefined)
                                      return (
                                        <Input
                                          disabled
                                          placeholder={T("settings.common.loading")}
                                        />
                                      );
                                    if (ms.length === 0)
                                      return (
                                        <Input
                                          value={s.models[p.id] ?? ""}
                                          aria-label={T("settings.models.modelAria", { name: p.name })}
                                          onChange={(e) =>
                                            setModelDefault(p.id, e.target.value)
                                          }
                                          placeholder={T("settings.models.modelPlaceholder")}
                                        />
                                      );
                                    // no "CLI default" choice (owner, 2026-11-14). With none
                                    // saved, nothing is shown as picked (every row, the CLI's
                                    // own included, then saves when chosen): the field says
                                    // what the CLI runs, the row its list marks, else that the
                                    // CLI chooses (a list with no mark: OpenCode, Copilot)
                                    const saved = s.models[p.id] || "";
                                    const marked = shownModel(null, ms);
                                    const markedName = marked ? modelInUse(ms.find((m) => m.slug === marked), marked) : null;
                                    const shown = saved
                                      ? modelInUse(ms.find((m) => m.slug === saved), saved)
                                      : markedName
                                        ? T("settings.models.cliRuns", { model: markedName })
                                        : T("settings.models.cliChoice");
                                    return (
                                      <Select
                                        value={saved}
                                        onValueChange={(v) => setModelDefault(p.id, v)}
                                      >
                                        {/* stays inside the field's box: a long name
                                            ends in "…" (whole on hover) instead of
                                            running over the row's label */}
                                        <SelectTrigger
                                          className="min-w-0 max-w-full"
                                          title={shown}
                                          aria-label={T("settings.models.modelAria", { name: p.name })}
                                        >
                                          {/* none saved: Radix shows the placeholder */}
                                          <SelectValue placeholder={<span className="truncate">{shown}</span>}>
                                            <span className="truncate">{shown}</span>
                                          </SelectValue>
                                        </SelectTrigger>
                                        <SelectContent>
                                          {/* a saved id the account no longer lists (typed
                                              earlier, older catalog) — shown, not blanked */}
                                          {s.models[p.id] &&
                                            !ms.some((m) => m.slug === s.models[p.id]) && (
                                              <SelectItem value={s.models[p.id]}>
                                                {s.models[p.id]}
                                              </SelectItem>
                                            )}
                                          {ms.map((m) => (
                                            <SelectItem
                                              key={m.slug}
                                              value={m.slug}
                                            >
                                              {m.display_name}
                                            </SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                    );
                                  })()}
                                </Row>
                              )}
                              {p.effort &&
                                (() => {
                                  const ms = providerModels[p.id];
                                  if (!ms) return null;
                                  const sel = s.models[p.id];
                                  // a chosen model: its own levels (an unlisted one:
                                  // the CLI's flag set, which is what gets sent for a
                                  // model nobody listed); none: any level
                                  // a listed model takes; nothing listed (the CLI
                                  // couldn't enumerate): the provider's fallback set
                                  const effOpts =
                                    sel || !ms.length
                                      ? effortOptionsFor(p.id, ms, sel || null)
                                      : [...new Set(ms.flatMap((m) => m.efforts))];
                                  // what the backend sends with this default (engine::applied_effort):
                                  // the chosen model's levels; with none, the CLI's default model's
                                  // (or what every listed model takes). A level outside it is said,
                                  // and a saved one the list lost still shows
                                  const saved = s.efforts?.[p.id] || "";
                                  const sent = sel ? effOpts : effortOptionsFor(p.id, ms, null);
                                  const unsent = !!saved && ms.length > 0 && !sent.includes(saved);
                                  const items = saved && !effOpts.includes(saved) ? [...effOpts, saved] : effOpts;
                                  if (!items.length) return null;
                                  return (
                                    <Row
                                      field
                                      label={T("settings.models.defaultEffort")}
                                      desc={
                                        unsent
                                          ? `${T("settings.models.defaultEffortDesc", { name: p.name })} ${
                                              sel
                                                ? T("settings.models.effortNotWithModel", { model: sel, level: effortLabel(saved, T) })
                                                : T("settings.models.effortNotWithDefault", { level: effortLabel(saved, T) })
                                            }`
                                          : T("settings.models.defaultEffortDesc", { name: p.name })
                                      }
                                    >
                                      <Select
                                        value={
                                          s.efforts?.[p.id] || "__default__"
                                        }
                                        onValueChange={(v) =>
                                          setEffortDefault(
                                            p.id,
                                            v === "__default__" ? "" : v
                                          )
                                        }
                                      >
                                        <SelectTrigger
                                          className="min-w-0 max-w-full"
                                          aria-label={T("settings.models.defaultEffort")}
                                        >
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectItem value="__default__">
                                            {T("settings.models.modelDefault")}
                                          </SelectItem>
                                          {items.map((e) => (
                                            <SelectItem key={e} value={e}>
                                              {effortLabel(e, T)}
                                            </SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                    </Row>
                                  );
                                })()}
                              {p.id === "claude" && <FallbackModelRow s={s} set={set} models={providerModels.claude} />}
                              {p.id === "claude" && (
                                // its subagents' effort, apart from the session's
                                // (CLAUDE_CODE_SUBAGENT_EFFORT)
                                <Row field label={T("settings.models.subagentEffort")} desc={T("settings.models.subagentEffortDesc")}>
                                  <Select
                                    value={s.efforts?.[SUBAGENT_EFFORT_KEY] || "__default__"}
                                    onValueChange={(v) => {
                                      const next = { ...(s.efforts ?? {}) };
                                      if (v === "__default__") delete next[SUBAGENT_EFFORT_KEY];
                                      else next[SUBAGENT_EFFORT_KEY] = v;
                                      set("efforts", next);
                                    }}
                                  >
                                    <SelectTrigger className="min-w-0 max-w-full" aria-label={T("settings.models.subagentEffort")}>
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="__default__">{T("settings.common.cliDefault")}</SelectItem>
                                      {CLAUDE_EFFORTS.map((e) => (
                                        <SelectItem key={e} value={e}>
                                          {effortLabel(e, T)}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </Row>
                              )}
                              <div>
                                <Row field
                                  label={T("settings.models.binary", { bin: p.bin })}
                                  desc={T("settings.models.binaryDesc")}
                                >
                                  <Input
                                    value={s.bins[p.id] ?? ""}
                                    aria-label={T("settings.models.binaryAria", { bin: p.bin })}
                                    onChange={(e) => {
                                      const next = { ...s.bins };
                                      if (e.target.value.trim()) next[p.id] = e.target.value;
                                      else delete next[p.id];
                                      set("bins", next);
                                    }}
                                    placeholder={T("settings.models.autoDetect")}
                                    className="text-label"
                                  />
                                </Row>
                                <BinaryStatusLine
                                  provider={p.id}
                                  bin={p.bin}
                                  value={s.bins[p.id] ?? ""}
                                  lang={s.language}
                                  signedIn={activeProviders.has(p.id)}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <CliUpdates
                    lang={s.language}
                    auto={s.cli_auto_update !== false}
                    onAuto={(v) => set("cli_auto_update", v)}
                  />
                </>
              )}

              {cat === "mcp" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.mcpServers")}</GroupTitle>
                  <Card>
                    <Row
                      label={T("settings.mcp.directory")}
                      desc={T("settings.mcp.directoryDesc")}
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => void leave(onOpenMcpDirectory)}
                      >
                        <Network /> {T("settings.mcp.openDirectory")}
                      </Button>
                    </Row>
                  </Card>
                  <GroupTitle>{T("settings.mcp.installed")}</GroupTitle>
                  <div className="flex flex-col gap-2">
                    {mcpServers.length === 0 && (
                      <div className="rounded-xl border border-dashed border-border px-3.5 py-6 text-center text-label text-muted-foreground">
                        {T("settings.mcp.empty")}
                      </div>
                    )}
                    {mcpServers.map((srv, i) => (
                      <McpServerEditor
                        key={mcpKeys[i] ?? `new-${i}`}
                        server={srv}
                        arrive={!!mcpServer && srv.name === mcpServer}
                        errors={mcpProblems[i]}
                        lang={s.language}
                        accounts={profiles.filter((p) => p.account_hint)}
                        onChange={(next) =>
                          set(
                            "mcp_servers",
                            mcpServers.map((x, j) => (j === i ? next : x))
                          )
                        }
                        onRemove={async () => {
                          if (
                            !(await confirmDialog(
                              T("settings.mcp.removeConfirm", {
                                name: srv.name.trim() || T("settings.mcp.unnamed"),
                              }),
                              T("settings.mcp.removeTitle"),
                              { yes: "remove" }
                            ))
                          )
                            return;
                          set(
                            "mcp_servers",
                            mcpServers.filter((_, j) => j !== i)
                          );
                          setMcpKeys((k) => k.filter((_, j) => j !== i));
                        }}
                      />
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3 gap-1.5"
                    onClick={() => {
                      set("mcp_servers", [
                        ...mcpServers,
                        { name: "", command: "", args: [], env: {} } as McpServer,
                      ]);
                      setMcpKeys((k) => [...k, uid()]);
                    }}
                  >
                    <Plus /> {T("settings.mcp.add")}
                  </Button>
                </>
              )}

              {cat === "usage" && (
                <UsagePage
                  sessions={sessions}
                  profiles={profiles}
                  automations={s.automations ?? []}
                  workflows={s.workflows ?? []}
                  lang={s.language}
                  onOpenSession={(id) => void leave(() => onOpenSession(id))}
                />
              )}

              {cat === "storage" && (
                <StoragePage
                  profiles={profiles}
                  lang={s.language}
                  onOpenSession={(id) => void leave(() => onOpenSession(id))}
                />
              )}

              {cat === "history" && (
                <HistoryPage
                  sessions={sessions}
                  profiles={profiles}
                  onOpenSession={(id) => void leave(() => onOpenSession(id))}
                  lang={s.language}
                />
              )}

              {cat === "advanced" && (
                <>
                  <GroupTitle>{t(s.language, "settings.section.billingSafety")}</GroupTitle>
                  <Card>
                    <Row
                      label={T("settings.advanced.apiBilling")}
                      desc={
                        <>
                          {T("settings.advanced.apiBillingDesc")} <FaqLink id="billing" label={T("faq.details")} />
                        </>
                      }
                    >
                      <Switch
                        label={T("settings.advanced.apiBilling")}
                        checked={!!s.allow_api_billing}
                        onChange={(v) => set("allow_api_billing", v)}
                      />
                    </Row>
                  </Card>

                  <GroupTitle>{T("settings.section.context")}</GroupTitle>
                  <Card>
                    <Row label={T("settings.advanced.autoCompact")} desc={T("settings.advanced.autoCompactDesc")}>
                      <Switch
                        label={T("settings.advanced.autoCompact")}
                        checked={s.auto_compact !== false}
                        onChange={(v) => set("auto_compact", v)}
                      />
                    </Row>
                    <Row label={T("settings.advanced.cliAutoCompact")} desc={T("settings.advanced.cliAutoCompactDesc")}>
                      <Switch
                        label={T("settings.advanced.cliAutoCompact")}
                        checked={!!s.cli_auto_compact}
                        onChange={(v) => set("cli_auto_compact", v)}
                      />
                    </Row>
                  </Card>

                  <GroupTitle>{T("settings.advanced.agentTools")}</GroupTitle>
                  <Card>
                    <Row label={T("settings.advanced.agentToolsOn")} desc={T("settings.advanced.agentToolsDesc")}>
                      <Switch
                        label={T("settings.advanced.agentToolsOn")}
                        checked={s.agent_tools !== false}
                        onChange={(v) => set("agent_tools", v)}
                      />
                    </Row>
                    <Row
                      label={T("settings.advanced.agentDevices")}
                      desc={
                        <>
                          {T("settings.advanced.agentDevicesDesc")} <FaqLink page="agent-tools" label={T("faq.details")} />
                        </>
                      }
                    >
                      <Switch
                        label={T("settings.advanced.agentDevices")}
                        checked={!!s.agent_devices}
                        onChange={(v) => set("agent_devices", v)}
                      />
                    </Row>
                    <Row label={T("agentTools.terminalRead")} desc={T("agentTools.terminalReadDesc")}>
                      <Switch
                        label={T("agentTools.terminalRead")}
                        checked={!!s.agent_terminal_read}
                        onChange={(v) => set("agent_terminal_read", v)}
                      />
                    </Row>
                    <Row label={T("agentTools.verify")} desc={T("agentTools.verifyDesc")}>
                      <Switch
                        label={T("agentTools.verify")}
                        checked={!!s.verify_after_changes}
                        onChange={(v) => set("verify_after_changes", v)}
                      />
                    </Row>
                  </Card>

                  <ImageGenSettings
                    value={s.image_gen}
                    onChange={(v) => set("image_gen", v)}
                    onBrowseMcp={() => void leave(onOpenMcpDirectory)}
                  />

                  <ComputerUseSettings
                    on={!!s.computer_use}
                    onChange={(v) => set("computer_use", v)}
                    apps={settings.computer_use_apps ?? []}
                  />

                  <GroupTitle>{T("codexPersistent.section")}</GroupTitle>
                  <Card>
                    <Row label={T("codexPersistent.setting")} desc={T("codexPersistent.settingDesc")}>
                      <Switch
                        label={T("codexPersistent.setting")}
                        checked={s.codex_persistent === true}
                        onChange={(v) => set("codex_persistent", v)}
                      />
                    </Row>
                  </Card>

                  <GroupTitle>{T("claudeSteer.section")}</GroupTitle>
                  <Card>
                    <Row label={T("claudeSteer.setting")} desc={T("claudeSteer.settingDesc")}>
                      <Switch
                        label={T("claudeSteer.setting")}
                        checked={s.claude_live_steer === true}
                        onChange={(v) => set("claude_live_steer", v)}
                      />
                    </Row>
                    <Row label={T("claudeTasks.setting")} desc={T("claudeTasks.settingDesc")}>
                      <Switch
                        label={T("claudeTasks.setting")}
                        checked={s.claude_task_list !== false}
                        onChange={(v) => set("claude_task_list", v)}
                      />
                    </Row>
                  </Card>

                  <GroupTitle>{T("settings.trusted.heading")}</GroupTitle>
                  <Card>
                    <TrustedFolders initial={settings.trusted_folders ?? []} lang={s.language} />
                  </Card>

                  <GroupTitle>{T("settings.browser.title")}</GroupTitle>
                  <Card>
                    <Row label={T("settings.browser.devtools")} desc={devtoolsSettingDesc(T, IS_MAC)}>
                      <Switch
                        label={T("settings.browser.devtools")}
                        checked={!!s.browser_devtools}
                        onChange={(v) => set("browser_devtools", v)}
                      />
                    </Row>
                  </Card>

                  <GroupTitle>{t(s.language, "settings.section.diagnostics")}</GroupTitle>
                  <Card>
                    <Row
                      label={T("settings.advanced.debugLog")}
                      desc={T("settings.advanced.debugLogDesc")}
                    >
                      <Switch
                        label={T("settings.advanced.debugLog")}
                        checked={!!s.debug_log}
                        onChange={(v) => set("debug_log", v)}
                      />
                    </Row>
                    <Row label={T("settings.advanced.logFiles")} desc={T("settings.advanced.logFilesDesc")}>
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => api.revealDir("logs").catch((e) => toastError(e))}
                      >
                        <FolderOpen /> {T("settings.advanced.openLogs")}
                      </Button>
                    </Row>
                  </Card>
                </>
              )}

              {cat === "data" && (
                <>
                  <GroupTitle>{T("settings.data.folders")}</GroupTitle>
                  <Card>
                    <Row
                      label={T("settings.data.dataFolder")}
                      desc={T("settings.data.dataFolderDesc")}
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => api.revealDir("data").catch((e) => toastError(e))}
                      >
                        <FolderOpen /> {T("settings.data.openFolder")}
                      </Button>
                    </Row>
                  </Card>

                  <GroupTitle>{T("wto.list.heading")}</GroupTitle>
                  <Card>
                    <Row label={T("settings.data.autoArchive")} desc={T("settings.data.autoArchiveDesc")}>
                      <Switch
                        label={T("settings.data.autoArchive")}
                        checked={!!s.auto_archive}
                        onChange={(v) => set("auto_archive", v)}
                      />
                    </Row>
                    {/* one card: two back to back touched corners (owner, 2026-10-27) */}
                    <WorktreeCleanupRows lang={s.language} value={s.worktree_cleanup} onChange={(v) => set("worktree_cleanup", v)} />
                    <WorktreesSettings lang={s.language} />
                  </Card>

                  <GroupTitle>{T("settings.data.scratch.title")}</GroupTitle>
                  <Card>
                    <ScratchSettings lang={s.language} />
                  </Card>

                  <GroupTitle>{T("settings.data.backup")}</GroupTitle>
                  <Card>
                    <Row
                      label={T("settings.data.export")}
                      desc={T("settings.data.exportDesc")}
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={async () => {
                          try {
                            const path = await pickSavePath("renviel-settings.json", [
                              { name: "JSON", extensions: ["json"] },
                            ]);
                            if (!path) return;
                            await api.writeFile(
                              path,
                              // never an MCP server's key: those stay in the
                              // keychain, the file names only where (an import
                              // on this computer finds them again)
                              JSON.stringify({ renviel_settings: 1, settings: settingsForExport(s), budgets: budgetsFile(budgetsNext ?? readBudgetPrefs()) }, null, 2),
                              true
                            );
                            toast.success(T("settings.data.exported"));
                          } catch (e) {
                            toast.error(T("settings.data.exportFailed", { error: String(e) }));
                          }
                        }}
                      >
                        <Download /> {T("settings.data.exportBtn")}
                      </Button>
                    </Row>
                    <Row
                      label={T("settings.data.import")}
                      desc={T("settings.data.importDesc")}
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={async () => {
                          try {
                            const path = await pickFile([{ name: "JSON", extensions: ["json"] }]);
                            if (!path) return;
                            const { text } = await api.readFile(path);
                            let imported: Partial<Settings>;
                            let file: unknown;
                            try {
                              file = JSON.parse(text);
                              imported = parseSettingsImport(file);
                            } catch (e) {
                              // name the bad field instead of staging it — a
                              // wrong shape crashed the modal or failed at Save
                              throw new Error(
                                e instanceof SettingsImportError
                                  ? T("settings.data.badField", { field: e.field })
                                  : T("settings.data.notSettingsFile")
                              );
                            }
                            // a saved prompt named like /undo, /fork… is kept under a free name
                            const { imported: unshadowed, renamed } = unshadowShortcuts(imported);
                            imported = unshadowed;
                            const lines = importedCommands(imported);
                            const allow =
                              lines.length === 0 ||
                              (await confirmDialog(
                                T("settings.data.importCommands", { list: importList(lines, 30, importRunCount(imported)) }),
                                T("settings.data.importCommandsTitle"),
                                { yes: "import" }
                              ));
                            const reviewed = reviewImport(imported, allow);
                            // a value the file leaves empty keeps this computer's
                            if (reviewed.mcp_servers) reviewed.mcp_servers = keepOwnMcpValues(reviewed.mcp_servers, s.mcp_servers ?? []);
                            const next = { ...s, ...reviewed };
                            // a file never sets the global hotkeys, so its shortcuts are checked against
                            // the ones on the page: one on their keys goes back to its default, or off
                            const unclashed = unclashBindings(next.keybindings, {
                              toggle: next.global_hotkey ?? DEFAULT_HOTKEY,
                              capture: next.capture_hotkey,
                            });
                            if (unclashed.moved.length) next.keybindings = unclashed.bindings;
                            // keys before state: both land in the same render
                            setMcpKeys((next.mcp_servers ?? []).map(() => uid()));
                            setS(next);
                            // its token budgets, when it carries them (an older file doesn't)
                            const budgets = readBudgetsFile((file as { budgets?: unknown } | null)?.budgets);
                            if (budgets) setBudgetsNext(importBudgets(budgetsNext ?? readBudgetPrefs(), budgets));
                            // (only when its shortcuts were let in: IMPORT_ASK)
                            const renames = allow ? renamed : [];
                            const notes = [
                              renames.length
                                ? T("settings.data.importRenamed", { list: renames.map((r) => `/${r.from} → /${r.to}`).join(", ") })
                                : "",
                              unclashed.moved.length
                                ? T("settings.data.importUnclashed", {
                                    list: unclashed.moved.map((id) => T(BINDINGS.find((b) => b.id === id)!.label)).join(", "),
                                  })
                                : "",
                            ].filter(Boolean);
                            toast.success(T("settings.data.imported"), notes.length ? { description: notes.join(". ") } : undefined);
                          } catch (e) {
                            toast.error(
                              T("settings.data.importFailed", {
                                error: e instanceof Error ? e.message : String(e),
                              })
                            );
                          }
                        }}
                      >
                        <Upload /> {T("settings.data.importBtn")}
                      </Button>
                    </Row>
                    <Row
                      label={T("settings.data.reset")}
                      desc={T("settings.data.resetDesc")}
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={async () => {
                          if (!(await confirmDialog(T("settings.data.resetConfirm"), T("settings.data.resetTitle"), { yes: "reset" })))
                            return;
                          try {
                            const d = await api.defaultSettings();
                            // what the person built stays: folders' settings and checks, scheduled tasks, workflows;
                            // so do counts turned off in an earlier version (they stay off) and the finished first-run tour
                            const next = {
                              ...d,
                              projects: s.projects,
                              checks: s.checks,
                              automations: s.automations,
                              workflows: s.workflows,
                              usage_stats: s.usage_stats,
                              onboarded: s.onboarded,
                            };
                            setS(next);
                            setMcpKeys((next.mcp_servers ?? []).map(() => uid()));
                            setBudgetsNext(resetBudgets(budgetsNext ?? readBudgetPrefs()));
                          } catch (e) {
                            toastError(e);
                          }
                        }}
                      >
                        <RotateCcw /> {T("settings.data.resetBtn")}
                      </Button>
                    </Row>
                  </Card>

                  <GroupTitle>{t(s.language, "settings.section.sessions")}</GroupTitle>
                  <Card>
                    <Row
                      label={t(s.language, "settings.deleteAll")}
                      desc={T("settings.data.deleteAllDesc", { n: sessions.length })}
                    >
                      {confirmClear ? (
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setConfirmClear(false)}
                          >
                            {t(s.language, "settings.deleteAll.cancel")}
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => {
                              onClearSessions();
                              setConfirmClear(false);
                            }}
                          >
                            {t(s.language, "settings.deleteAll.confirm")}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                                                    onClick={() => setConfirmClear(true)}
                        >
                          {T("settings.data.deleteAllBtn")}
                        </Button>
                      )}
                    </Row>
                  </Card>
                  <RemovedProviderData T={T} />
                </>
              )}
              {cat === "about" && (
                <>
                  <Card>
                    <div className="flex items-center gap-3 px-3.5 py-4">
                      <img src={appIcon} alt="" className="size-10 shrink-0 rounded-[22%] shadow-sm ring-1 ring-black/10" />
                      <div className="min-w-0 flex-1">
                        <div className="text-body font-medium">Renviel</div>
                        <div className="text-label text-muted-foreground">
                          {T("settings.about.version", { v: appVersion || "—" })}
                          {appBuilt > 0 &&
                            ` · ${T("settings.about.built", {
                              date: new Date(appBuilt * 1000).toLocaleDateString(
                                uiLocale(),
                                { dateStyle: "medium" }
                              ),
                            })}`}
                        </div>
                      </div>
                    </div>
                  </Card>

                  <GroupTitle>{t(s.language, "settings.section.updates")}</GroupTitle>
                  <Card>
                    {/* a waiting update is this row itself (owner, 2026-12-01: the
                        card dropped between the rows read oddly): its title and
                        line, and the same button as the card's, filling here */}
                    <Row
                      label={update.info ? T(updateWords.title, updateWords.vars) : t(s.language, "settings.updates.check")}
                      desc={
                        update.info
                          ? update.phase === "idle" && !updateBlocked(update.info)
                            ? T("settings.updates.ready", { version: update.info.version })
                            : T(updateWords.line, updateWords.vars)
                          : T(fromSource ? "settings.updates.source" : "settings.updates.desc")
                      }
                    >
                      {update.info ? (
                        <UpdateButton className="h-8 min-w-36 rounded-md" />
                      ) : fromSource ? null : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={checkingUpdate}
                          onClick={async () => {
                            setCheckingUpdate(true);
                            try {
                              const u = await api.updateCheck(s.update_channel ?? "stable");
                              if (!u) {
                                toast.success(t(s.language, "settings.updates.latest"));
                                return;
                              }
                              showUpdate(u);
                            } catch (e) {
                              toast.error(T("settings.updates.checkFailed", { error: String(e) }));
                            } finally {
                              setCheckingUpdate(false);
                            }
                          }}
                        >
                          {checkingUpdate ? t(s.language, "settings.updates.checking") : t(s.language, "settings.updates.checkNow")}
                        </Button>
                      )}
                    </Row>
                    <Row
                      label={T("settings.updates.auto")}
                      desc={T("settings.updates.autoDesc")}
                    >
                      <Switch
                        label={T("settings.updates.autoAria")}
                        checked={s.auto_update_check !== false}
                        onChange={(v) => set("auto_update_check", v)}
                      />
                    </Row>
                    <Row
                      label={T("settings.updates.channel")}
                      desc={T("settings.updates.channelDesc")}
                    >
                      <Select
                        value={s.update_channel ?? "stable"}
                        onValueChange={(v) => set("update_channel", v as "stable" | "beta")}
                      >
                        <SelectTrigger aria-label={T("settings.updates.channel")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="stable">{T("settings.updates.stable")}</SelectItem>
                          <SelectItem value="beta">{T("settings.updates.beta")}</SelectItem>
                        </SelectContent>
                      </Select>
                    </Row>
                  </Card>

                  {onShowTour && (
                    <>
                    <GroupTitle>{T("settings.about.help")}</GroupTitle>
                    <Card>
                      <Row label={T("settings.about.tour")} desc={T("settings.about.tourDesc")}>
                        <Button variant="outline" size="sm" onClick={() => void leave(onShowTour)}>
                          {T("settings.about.tourOpen")}
                        </Button>
                      </Row>
                    </Card>
                    </>
                  )}

                  <GroupTitle>{T("settings.about.links")}</GroupTitle>
                  <Card>
                    {([
                      ["settings.about.website", websiteUrl()],
                      ["settings.about.docs", docsUrl()],
                      ...(SOURCE_OPEN ? ([["settings.about.source", LINKS.source]] as const) : []),
                      ["settings.about.releases", LINKS.releases],
                      ["settings.about.privacy", legalUrl("privacy")],
                      ["settings.about.terms", legalUrl("terms")],
                      ["settings.about.report", reportIssueUrl(appVersion)],
                    ] as const).map(([key, url]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => void api.openUrl(url).catch((e) => toastError(e))}
                        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-body hover:bg-accent/40"
                      >
                        {T(key)}
                        <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      </button>
                    ))}
                  </Card>

                  <GroupTitle>{T("settings.about.legal")}</GroupTitle>
                  <Card>
                    {/* the app's own licence (2026-10-25: Apache-2.0, LICENSE / NOTICE /
                        TRADEMARKS.md at the repository's top) */}
                    {/* one row, the Row's padding (owner, 2026-12-02: the
                        first line had no room under it) */}
                    <div data-testid="about-legal" className="space-y-1.5 px-3.5 py-3 text-label leading-relaxed text-muted-foreground">
                      <p>{T("settings.about.ownLicense")}</p>
                      <p>{T("settings.about.independent")}</p>
                    </div>
                    <OpenSourceLicenses
                      title={T("settings.about.licenses")}
                      body={T("settings.about.licensesBody")}
                      save={T("settings.about.licensesSave")}
                      saved={T("settings.about.licensesSaved")}
                    />
                  </Card>
                </>
              )}
              </PageErrorBoundary>
              </div>
            </div>

            <div className="flex items-center gap-2 border-t border-border px-6 py-3">
              <div className="min-w-0 flex-1 text-label">
                {invalid ? (
                  <span className="text-destructive">
                    {T("settings.footer.fixMcp")}
                  </span>
                ) : dirty ? (
                  <span className="flex items-center gap-1.5 text-warn">
                    <span className="size-1.5 rounded-full bg-warn" />
                    {T("settings.footer.unsaved")}
                  </span>
                ) : cat === "account" || cat === "accounts" ? (
                  <span className="text-muted-foreground">
                    {T("settings.footer.immediate")}
                  </span>
                ) : null}
              </div>
              {/* a page that stages nothing only closes; while a change waits
                  on another page Save / Cancel stay, so it isn't lost */}
              {footerMode(cat, dirty) === "close" ? (
                <Button variant="outline" onClick={onClose}>
                  {t(s.language, "settings.close")}
                </Button>
              ) : (
                <>
                  <Button variant="outline" onClick={() => void leave(onClose)}>
                    {t(s.language, "settings.cancel")}
                  </Button>
                  <Button
                    disabled={!dirty || invalid}
                    onClick={() => {
                      // the look stays: it is the one at open now
                      lookAtOpen.current = JSON.stringify(loadLook());
                      lookDirtyRef.current = false;
                      if (budgetsNext) {
                        // over what is stored now (what was said today stays)
                        const { dailyCap, liftedDay, workflows } = budgetsNext;
                        writeBudgetPrefs({ ...readBudgetPrefs(), dailyCap, liftedDay, workflows });
                        setBudgetsNext(null);
                      }
                      onSave({ ...s, mcp_servers: mcpServers.filter((x) => !blankMcpServer(x)) });
                    }}
                  >
                    {t(s.language, "settings.save")}
                  </Button>
                </>
              )}
            </div>
          </div>
    </section>
  );
}

/** Settings → About → Open-source licenses: a short notice (the terms point
 *  here). The full list — the build's THIRD_PARTY_NOTICES.txt, made by
 *  scripts/notices.ts and embedded in the app — is saved as a file on
 *  request, never laid out in the page. */
function OpenSourceLicenses({ title, body, save, saved }: { title: string; body: string; save: string; saved: string }) {
  const [busy, setBusy] = useState(false);
  const saveList = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const path = await pickSavePath("Renviel-third-party-notices.txt", [{ name: "Text", extensions: ["txt"] }]);
      if (!path) return;
      const r = await fetch("/THIRD_PARTY_NOTICES.txt");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await api.writeFile(path, await r.text());
      toast.success(saved);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    // the Card's divide-y draws the line above (a top border here doubled it)
    <div className="px-3.5 py-3">
      <div className="text-body font-medium">{title}</div>
      <p className="mt-1 text-label leading-relaxed text-muted-foreground">{body}</p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => void saveList()}
        className="-ml-2 mt-1 h-7 gap-1.5 px-2 text-label text-muted-foreground hover:text-foreground"
      >
        <Download className="size-3.5" aria-hidden /> {save}
      </Button>
    </div>
  );
}

/** One global shortcut: a button that records the next key combination
 *  (Esc gives up) and a button that turns it off (or brings the default back). */
function HotkeyField({
  recording,
  setRecording,
  shown,
  pressKeys,
  recordAria,
  onRecord,
  off,
  resetLabel,
  resetAria,
  onReset,
}: {
  recording: boolean;
  setRecording: (on: boolean) => void;
  shown: string;
  pressKeys: string;
  recordAria: string;
  onRecord: (accel: string) => void;
  off: boolean;
  resetLabel: string;
  resetAria: string;
  /** none: nothing to reset (an empty optional shortcut) */
  onReset?: () => void;
}) {
  return (
    <div className="flex w-full gap-1">
      <button
        type="button"
        aria-label={recordAria}
        onClick={(e) => {
          // a click alone gives a button no focus on macOS (WebKit), and the
          // keys would go to the app instead
          e.currentTarget.focus();
          setRecording(true);
        }}
        onBlur={() => setRecording(false)}
        onKeyDown={(e) => {
          if (!recording) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape") {
            setRecording(false);
            return;
          }
          const accel = accelFromEvent(e);
          if (accel) {
            onRecord(accel);
            setRecording(false);
          }
        }}
        className={cn(
          "h-9 min-w-0 flex-1 truncate rounded-md border px-2 text-left font-mono text-label",
          recording ? "border-ring text-foreground ring-2 ring-ring/40" : "border-border text-muted-foreground"
        )}
      >
        {recording ? pressKeys : shown}
      </button>
      {onReset && (
        <Button variant="ghost" size="icon-sm" className=" w-9 shrink-0 text-muted-foreground" aria-label={resetAria} title={resetLabel} onClick={onReset}>
          {off ? <RotateCcw /> : <X />}
        </Button>
      )}
    </div>
  );
}

/** The names of the providers earlier builds had (model.rs REMOVED_PROVIDERS). */
const REMOVED_NAMES: Record<string, string> = {
  gemini: "Gemini CLI",
  kimi: "Kimi Code",
  mimo: "MiMo Code",
  droid: "Factory Droid",
  goose: "Goose",
  cline: "Cline",
  qwen: "Qwen Code",
  kiro: "Kiro",
  amp: "Amp",
  cursor: "Cursor",
};

/** Settings → Data: what accounts of providers this build no longer has left
 *  on this computer (their folders under ~/.renviel/profiles, which can hold a
 *  sign-in or a key, and the key Renviel kept in the keychain). Shown only
 *  while there is some; removing it asks first. */
function RemovedProviderData({ T }: { T: (k: I18nKey, v?: Record<string, string | number>) => string }) {
  const [ids, setIds] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .removedProviderData()
      .then((r) => live && setIds(r))
      .catch(() => live && setIds([]));
    return () => {
      live = false;
    };
  }, []);
  if (!ids?.length) return null;
  const names = [...new Set(ids)].map((p) => REMOVED_NAMES[p] ?? p).join(", ");
  return (
    <>
      <GroupTitle>{T("settings.data.removedTitle")}</GroupTitle>
      <Card>
        <Row label={T("settings.data.removed")} desc={T("settings.data.removedDesc", { n: ids.length, names })}>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (!(await confirmDialog(T("settings.data.removedConfirm", { n: ids.length, names }), T("settings.data.removedTitle"), { yes: "remove" }))) return;
              setBusy(true);
              try {
                const n = await api.removeRemovedProviderData();
                setIds([]);
                toast.success(T("settings.data.removedDone", { n }));
              } catch (e) {
                toastError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Trash2 /> {T("settings.data.removedBtn")}
          </Button>
        </Row>
      </Card>
    </>
  );
}
