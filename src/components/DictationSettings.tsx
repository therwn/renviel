import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { t, type I18nKey } from "../i18n";
import { cleanWords, MAX_WORDS, type DictationWord } from "@/lib/dictation-words";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";

// Settings → Personalization → Dictation (lib/dictation-words.ts): filler
// sounds out of dictated text, and words of one's own. Staged with the rest of
// Settings; the composer's dictation uses them once saved.

export function DictationSettings({
  lang,
  words,
  fillers,
  onWords,
  onFillers,
}: {
  lang?: string;
  words: DictationWord[] | undefined;
  fillers: boolean | undefined;
  onWords: (v: DictationWord[]) => void;
  onFillers: (v: boolean) => void;
}) {
  const T = (k: I18nKey, v?: Record<string, string | number>) => t(lang, k, v);
  const list = words ?? [];
  const [heard, setHeard] = useState("");
  const [written, setWritten] = useState("");
  const add = () => {
    if (!heard.trim()) return;
    onWords(cleanWords([...list.filter((w) => w.heard.toLocaleLowerCase() !== heard.trim().toLocaleLowerCase()), { heard, written }]));
    setHeard("");
    setWritten("");
  };
  return (
    <div data-testid="dictation-settings">
      <GroupTitle>{T("arv.dict.title")}</GroupTitle>
      <Card>
        <Row label={T("arv.dict.fillers")} desc={T("arv.dict.fillersDesc")}>
          <Switch label={T("arv.dict.fillers")} checked={!!fillers} onChange={onFillers} />
        </Row>
        <div className="px-3.5 py-3">
          <div className="text-body font-medium">{T("arv.dict.words")}</div>
          <div className="mt-0.5 text-label leading-snug text-muted-foreground">{T("arv.dict.wordsDesc")}</div>
          {list.length > 0 && (
            <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-background/40">
              {list.map((w) => (
                <li key={w.heard} className="flex items-center gap-2 px-2.5 py-1.5 text-label">
                  <span className="min-w-0 flex-1 truncate" title={w.heard}>
                    {w.heard}
                  </span>
                  <span className="text-muted-foreground" aria-hidden>
                    →
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={w.written}>
                    {w.written || <span className="text-muted-foreground">{T("arv.dict.nothing")}</span>}
                  </span>
                  <button
                    type="button"
                    aria-label={T("arv.dict.remove", { word: w.heard })}
                    title={T("arv.dict.remove", { word: w.heard })}
                    onClick={() => onWords(list.filter((x) => x.heard !== w.heard))}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="mt-2 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Input aria-label={T("arv.dict.heard")} placeholder={T("arv.dict.heard")} value={heard} maxLength={100} onChange={(e) => setHeard(e.target.value)} className="h-7 flex-1 text-label" />
            <span className="text-muted-foreground" aria-hidden>
              →
            </span>
            <Input aria-label={T("arv.dict.written")} placeholder={T("arv.dict.written")} value={written} maxLength={100} onChange={(e) => setWritten(e.target.value)} className="h-7 flex-1 text-label" />
            <Button
              type="submit"
              size="icon"
              variant="outline"
              className="size-7"
              disabled={!heard.trim() || list.length >= MAX_WORDS}
              aria-label={T("arv.dict.add")}
              title={T("arv.dict.add")}
            >
              <Plus className="size-3.5" aria-hidden />
            </Button>
          </form>
        </div>
      </Card>
    </div>
  );
}
