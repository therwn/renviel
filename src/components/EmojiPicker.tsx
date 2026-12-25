import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useT, type I18nKey } from "../i18n";

interface EmojiEntry {
  unicode: string;
  label: string;
  group: number;
  order: number;
  hexcode: string;
  tags?: string[];
}

// emojibase group ids — same dataset family that powers emoji.family, bundled
// locally so the picker works offline
const GROUPS: { id: number; label: I18nKey }[] = [
  { id: 0, label: "emoji.g0" },
  { id: 1, label: "emoji.g1" },
  { id: 3, label: "emoji.g3" },
  { id: 4, label: "emoji.g4" },
  { id: 5, label: "emoji.g5" },
  { id: 6, label: "emoji.g6" },
  { id: 7, label: "emoji.g7" },
  { id: 8, label: "emoji.g8" },
  { id: 9, label: "emoji.g9" },
];

let dataPromise: Promise<EmojiEntry[]> | null = null;
function loadData(): Promise<EmojiEntry[]> {
  if (!dataPromise)
    dataPromise = import("emojibase-data/en/compact.json").then(
      (m) => m.default as EmojiEntry[]
    );
  return dataPromise;
}

interface Props {
  onSelect: (emoji: string) => void;
}

export default function EmojiPicker({ onSelect }: Props) {
  const [data, setData] = useState<EmojiEntry[] | null>(null);
  const [q, setQ] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const tr = useT();

  useEffect(() => {
    loadData().then(setData);
    inputRef.current?.focus();
  }, []);

  const grouped = useMemo(() => {
    if (!data) return [];
    const t = q.trim().toLowerCase();
    if (t) {
      const hits = data
        .filter(
          (e) =>
            e.label.toLowerCase().includes(t) ||
            e.tags?.some((x) => x.includes(t))
        )
        .slice(0, 96);
      return hits.length ? [{ label: tr("emoji.results"), items: hits }] : [];
    }
    return GROUPS.map((g) => ({
      label: tr(g.label),
      items: data.filter((e) => e.group === g.id),
    })).filter((g) => g.items.length);
  }, [data, q, tr]);

  return (
    <div className="flex flex-col">
      <div className="relative border-b border-border p-2">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr("emoji.search")}
          className="h-8 pl-7 text-body"
        />
      </div>
      <div className="h-64 overflow-y-auto overscroll-contain p-1.5">
        {!data ? (
          <div className="flex h-full items-center justify-center text-label text-muted-foreground">
            {tr("emoji.loading")}
          </div>
        ) : grouped.length === 0 ? (
          <div className="flex h-full items-center justify-center text-label text-muted-foreground">
            {tr("emoji.none")}
          </div>
        ) : (
          grouped.map((g) => (
            <div key={g.label}>
              <div className="px-1.5 pb-1 pt-2 text-caption font-medium text-muted-foreground">
                {g.label}
              </div>
              <div className="grid grid-cols-8">
                {g.items.map((e) => (
                  <button
                    key={e.hexcode}
                    title={e.label}
                    onClick={() => onSelect(e.unicode)}
                    className={cn(
                      "flex size-8 items-center justify-center rounded-md text-title",
                      "transition-colors hover:bg-accent active:scale-95"
                    )}
                  >
                    {e.unicode}
                  </button>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
