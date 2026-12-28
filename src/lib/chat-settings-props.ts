import type { Profile, Settings } from "../api";
import { defaultModelFor, persistentAllowed } from "./models";
import { permModeFor } from "./permission";

// What a chat reads from Settings, in one place for the two hosts that only
// read them: the session beside (components/SplitPane.tsx) and a session
// window (components/SessionWindow.tsx). The main window (App.tsx) passes the
// same reads plus the writes (the model star, the view switch, permission
// modes…), which stay there. src/chat-settings-props.test.ts holds App's
// reads against this list, so a setting can't reach one chat and not the others.

/** the Settings a chat reads, for a session on `profile` */
export function chatSettingsProps(settings: Settings | null, profile: Profile | undefined, session?: { read_only?: boolean } | null) {
  const provider = profile?.provider ?? "codex";
  return {
    shortcuts: settings?.shortcuts ?? [],
    settingsModel: defaultModelFor(profile, settings?.models),
    settingsModels: settings?.models,
    settingsEffort: settings?.efforts?.[provider] ?? null,
    persistent: persistentAllowed(settings),
    autoCompact: settings?.auto_compact,
    agentTools: settings?.agent_tools !== false,
    // "Make a picture" in the + menu (image_gen.rs is on unless switched off)
    pictures: settings != null && settings.agent_tools !== false && settings.image_gen?.source !== "off",
    verifyAfterChanges: !!settings?.verify_after_changes,
    memoryOn: settings?.memory_enabled !== false,
    // "Suggest notes" waits while this would keep its notes unseen
    memoryAutoKeep: !!settings?.memory_auto_accept,
    permMode: permModeFor(settings, provider, session),
    permModes: settings?.permissions,
    // the + menu shows them; switching one is the main window's
    mcpServers: settings?.mcp_servers,
    // shown; starring one is the main window's (it writes Settings)
    modelFavorites: settings?.model_favorites,
    // honoured; the header's switch is the main window's (it writes Settings)
    transcriptView: settings?.transcript_view,
  };
}
