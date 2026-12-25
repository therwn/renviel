import { useState } from "react";
import { ProjectMeta } from "../api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import EmojiPicker from "./EmojiPicker";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Folder, SmilePlus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { baseName } from "@/lib/platform";
import { useT } from "../i18n";

export const PROJECT_COLORS = [
  "#f87171",
  "#fb923c",
  "#facc15",
  "#4ade80",
  "#38bdf8",
  "#a78bfa",
  "#f472b6",
];
/** the swatches' names, in PROJECT_COLORS' order (what a screen reader and the tooltip say) */
const COLOR_NAMES = ["red", "orange", "yellow", "green", "blue", "purple", "pink"] as const;

interface Props {
  workdir: string | null;
  meta: ProjectMeta;
  onSave: (workdir: string, meta: ProjectMeta) => void;
  onClose: () => void;
}

/** Space customization — display name, emoji and accent color for a
 *  workdir's session group in the sidebar. */
export default function ProjectDialog({ workdir, meta, onSave, onClose }: Props) {
  const [name, setName] = useState(meta.name ?? "");
  const [emoji, setEmoji] = useState(meta.emoji ?? "");
  const [color, setColor] = useState(meta.color ?? "");
  const [pickerOpen, setPickerOpen] = useState(false);
  const t = useT();

  if (!workdir) return null;
  const custom = name.trim() || emoji.trim() || color;

  return (
    <Dialog open={!!workdir} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-sm">
        <div className="border-b border-border px-5 py-3.5">
          <DialogTitle className="flex items-center gap-2 text-title font-semibold">
            <Folder
              className="size-4"
              style={color ? { color } : undefined}
            />
            {emoji || ""} {name.trim() || baseName(workdir)}
          </DialogTitle>
          <p className="mt-0.5 truncate font-mono text-caption text-muted-foreground">
            {workdir}
          </p>
        </div>
        <div className="space-y-4 px-5 py-4">
          <div className="flex gap-2">
            <div className="w-20 shrink-0">
              <div className="mb-1.5 text-caption font-medium text-muted-foreground">
                {t("project.emoji")}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title={t("project.pickEmoji")}
                  aria-label={t("project.pickEmoji")}
                  onClick={() => setPickerOpen((o) => !o)}
                  className={cn(
                    "flex h-9 w-full items-center justify-center rounded-md border border-input bg-transparent text-title shadow-xs transition-colors hover:bg-accent",
                    pickerOpen && "bg-accent"
                  )}
                >
                  {emoji || (
                    <SmilePlus className="size-4 text-muted-foreground" />
                  )}
                </button>
                {emoji && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={t("project.removeEmoji")}
                    aria-label={t("project.removeEmoji")}
                    onClick={() => setEmoji("")}
                  >
                    <X />
                  </Button>
                )}
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="mb-1.5 text-caption font-medium text-muted-foreground">
                {t("project.displayName")}
              </div>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={baseName(workdir)}
              />
            </div>
          </div>
          {pickerOpen && (
            <div className="overflow-hidden rounded-md border border-border">
              <EmojiPicker
                onSelect={(e) => {
                  setEmoji(e);
                  setPickerOpen(false);
                }}
              />
            </div>
          )}
          <div>
            <div className="mb-1.5 text-caption font-medium text-muted-foreground">
              {t("project.color")}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                title={t("project.defaultColor")}
                aria-label={t("project.defaultColor")}
                onClick={() => setColor("")}
                className={cn(
                  "size-6 rounded-full border border-border transition-transform hover:scale-110",
                  !color && "ring-2 ring-ring ring-offset-1 ring-offset-card"
                )}
              >
                <span className="block h-full w-full rounded-full bg-gradient-to-br from-transparent via-transparent to-border" />
              </button>
              {PROJECT_COLORS.map((c, i) => (
                <button
                  key={c}
                  title={t(`project.color.${COLOR_NAMES[i]}`)}
                  aria-label={t(`project.color.${COLOR_NAMES[i]}`)}
                  aria-pressed={color === c}
                  onClick={() => setColor(c)}
                  style={{ backgroundColor: c }}
                  className={cn(
                    "size-6 rounded-full transition-transform hover:scale-110",
                    color === c &&
                      "ring-2 ring-foreground ring-offset-1 ring-offset-card"
                  )}
                />
              ))}
            </div>
          </div>
        </div>
        <DialogFooter className="border-t border-border px-5 py-3 sm:justify-between">
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={!custom}
            onClick={() => onSave(workdir, {})}
          >
            {t("project.reset")}
          </Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t("project.cancel")}
            </Button>
            <Button
              onClick={() =>
                onSave(workdir, {
                  name: name.trim() || null,
                  emoji: emoji.trim() || null,
                  color: color || null,
                })
              }
            >
              {t("project.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
