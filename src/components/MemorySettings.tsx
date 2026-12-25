// Settings → Memory (backend memory.rs): whether the notes go into turns,
// whether agents' proposals need the person's yes, and the notes themselves —
// the global file and one per project. Notes are written at once (like the
// Data page's actions); the two switches are staged with the other settings.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, onMemoryChanged, type Settings } from "../api";
import { t } from "../i18n";
import { baseName } from "@/lib/platform";
import { noteCount } from "@/lib/memory";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";
import { codeText } from "@/lib/backend-codes";

type Lang = Settings["language"];

function NotesEditor({ lang, label, hint, value, onSave }: { lang: Lang; label: string; hint?: string; value: string; onSave: (text: string) => Promise<void> }) {
  const T = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const dirty = text !== value;
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-body font-medium" title={hint}>
            {label}
          </div>
          {hint && <div className="truncate text-label text-muted-foreground">{hint}</div>}
        </div>
        <span className="shrink-0 text-label text-muted-foreground">{T("settings.memory.count", { n: noteCount(text) })}</span>
      </div>
      <textarea
        aria-label={label}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={Math.min(10, Math.max(3, text.split("\n").length + 1))}
        placeholder={T("settings.memory.placeholder")}
        className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-label leading-relaxed outline-none kbd:focus:border-foreground/30 focus:ring-2 focus:ring-foreground/[0.07]"
      />
      <div className="flex justify-end gap-1.5">
        {value && (
          <button
            type="button"
            onClick={() => void onSave("")}
            className="h-7 rounded-md px-2.5 text-label text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {T("settings.memory.clear")}
          </button>
        )}
        <button
          type="button"
          disabled={!dirty}
          onClick={() => void onSave(text)}
          className="h-7 rounded-md bg-foreground px-3 text-label font-medium text-background disabled:bg-secondary disabled:text-muted-foreground"
        >
          {T("settings.memory.save")}
        </button>
      </div>
    </div>
  );
}

export function MemorySettings({ s, set, sessionId }: { s: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void; sessionId: string | null }) {
  const T = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(s.language, k, v);
  const [global, setGlobal] = useState("");
  const [projects, setProjects] = useState<[string, string, string][]>([]);
  const [current, setCurrent] = useState<[string, string, string] | null>(null);
  const load = useCallback(() => {
    api.memoryGet(sessionId).then(
      (v) => {
        setGlobal(v.global);
        setCurrent(v.project);
      },
      () => {}
    );
    api.memoryProjects().then(setProjects, () => setProjects([]));
  }, [sessionId]);
  useEffect(() => {
    load();
    const un = onMemoryChanged(load);
    return () => {
      void un.then((f) => f());
    };
  }, [load]);
  const save = (key: string) => async (text: string) => {
    try {
      await api.memorySet(key, text, sessionId);
      toast.success(T("settings.memory.saved"));
      load();
    } catch (e) {
      toast.error(codeText(e));
    }
  };
  const off = new Set(s.memory_off ?? []);
  // the open session's project first, even before it has notes
  const list: [string, string, string][] = [...projects];
  if (current && !list.some((p) => p[0] === current[0])) list.unshift(current);
  return (
    <>
      <GroupTitle>{T("settings.memory.heading")}</GroupTitle>
      <Card>
        <Row label={T("settings.memory.enabled")} desc={T("settings.memory.enabledDesc")}>
          <Switch label={T("settings.memory.enabled")} checked={s.memory_enabled !== false} onChange={(v) => set("memory_enabled", v)} />
        </Row>
        <Row label={T("settings.memory.auto")} desc={T("settings.memory.autoDesc")}>
          <Switch label={T("settings.memory.auto")} checked={!!s.memory_auto_accept} onChange={(v) => set("memory_auto_accept", v)} />
        </Row>
      </Card>

      <GroupTitle>{T("settings.memory.global")}</GroupTitle>
      <Card>
        <NotesEditor lang={s.language} label={T("settings.memory.globalLabel")} value={global} onSave={save("global")} />
      </Card>

      <GroupTitle>{T("settings.memory.projects")}</GroupTitle>
      {list.length === 0 ? (
        <p className="text-label text-muted-foreground">{T("settings.memory.noProjects")}</p>
      ) : (
        <Card>
          {list.map(([key, folder, text]) => (
            <div key={key}>
              <NotesEditor lang={s.language} label={baseName(folder) || key} hint={folder || undefined} value={text} onSave={save(key)} />
              <Row label={T("settings.memory.useHere")}>
                <Switch
                  label={T("settings.memory.useHere")}
                  checked={!off.has(key)}
                  onChange={(v) => set("memory_off", v ? [...off].filter((k) => k !== key) : [...off, key])}
                />
              </Row>
            </div>
          ))}
        </Card>
      )}
      <p className="mt-3 text-label text-muted-foreground">{T("settings.memory.local")}</p>
    </>
  );
}
