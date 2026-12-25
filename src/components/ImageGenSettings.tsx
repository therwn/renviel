// Settings → Advanced → Images (image_gen.rs): whether agents may ask for
// pictures. Which account makes one is asked on the card in the chat, so there
// is none to pick here. An image MCP server is the other road.
import type { Settings } from "../api";
import { useT } from "../i18n";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";

type ImageGen = NonNullable<Settings["image_gen"]>;

export function ImageGenSettings({
  value,
  onChange,
  onBrowseMcp,
}: {
  value: ImageGen | undefined;
  onChange: (v: ImageGen) => void;
  onBrowseMcp: () => void;
}) {
  const t = useT();
  return (
    <>
      <GroupTitle>{t("img.section")}</GroupTitle>
      <Card>
        <Row label={t("img.way")} desc={t("img.wayDesc")}>
          <Switch label={t("img.way")} checked={value?.source !== "off"} onChange={(on) => onChange({ ...value, source: on ? "" : "off" })} />
        </Row>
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
