// Settings → Advanced → Images (image_gen.rs): off, or a Codex account signed
// in with ChatGPT (pictures count toward its plan's limits). There is no
// API-key way: an image MCP server (Higgsfield in the directory) is the other
// road, and the section points at it.
import type { Profile, Settings } from "../api";
import { useT } from "../i18n";
import { Card, GroupTitle, Row } from "./SettingsParts";
import { Segmented } from "./Segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { accountName, imageAccounts } from "@/lib/image-gen";

type ImageGen = NonNullable<Settings["image_gen"]>;

export function ImageGenSettings({
  value,
  onChange,
  profiles,
  onBrowseMcp,
}: {
  value: ImageGen | undefined;
  onChange: (v: ImageGen) => void;
  profiles: Profile[];
  onBrowseMcp: () => void;
}) {
  const t = useT();
  const v: ImageGen = value ?? { source: "" };
  const way = v.source === "codex" ? "codex" : "off";
  const codex = imageAccounts(profiles);
  return (
    <>
      <GroupTitle>{t("img.section")}</GroupTitle>
      <Card>
        <div className="flex flex-col gap-2 px-3.5 py-3">
          <div>
            <div className="text-body font-medium">{t("img.way")}</div>
            <div className="mt-0.5 text-label leading-snug text-muted-foreground">{t("img.wayDesc")}</div>
          </div>
          <Segmented
            value={way}
            onChange={(w) => onChange(w === "off" ? { ...v, source: "" } : { ...v, source: "codex", profile_id: v.profile_id ?? codex[0]?.id ?? null })}
            label={t("img.way")}
            size="sm"
            options={[
              { v: "off", l: t("img.off") },
              { v: "codex", l: t("img.codex") },
            ]}
          />
        </div>
        {way === "codex" && (
          <Row label={t("img.codexAccount")} desc={codex.length ? t("img.codexDesc") : t("img.codexNone")}>
            {codex.length > 0 && (
              <Select value={v.profile_id ?? ""} onValueChange={(id) => onChange({ ...v, profile_id: id })}>
                <SelectTrigger aria-label={t("img.codexAccount")}>
                  <SelectValue placeholder={t("img.pick")} />
                </SelectTrigger>
                <SelectContent>
                  {codex.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {accountName(p, codex)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Row>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3">
          <p className="min-w-0 flex-1 text-label leading-snug text-muted-foreground">{t("img.mcp")}</p>
          <button type="button" className="h-7 shrink-0 rounded-md border border-border px-2.5 text-label hover:bg-accent" onClick={onBrowseMcp}>
            {t("img.mcpOpen")}
          </button>
        </div>
      </Card>
    </>
  );
}
