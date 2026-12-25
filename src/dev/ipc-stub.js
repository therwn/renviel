// dev-only: stub the Tauri IPC bridge when the UI is opened in a plain
// browser (vite dev without tauri), so layout/debugging is possible.
// Inside the real app __TAURI_INTERNALS__ already exists → no-op.
// scripts/browser-stub.ts puts it into index.html on the dev server only.
if (!window.__TAURI_INTERNALS__) {
  // src/dev/mock-ipc.ts takes over from this stub in `vite dev`
  window.__RENVIEL_STUB__ = true;
  const profile = {
    id: "p1", provider: "codex", label: "Work", home_dir: null,
    account_hint: "me@example.com", auth_kind: "oauth",
    plan_type: "plus", quota: null, credits_balance: null,
    created_at: 0,
  };
  const session = {
    id: "s1", title: "Test session", workdir: "/tmp/demo",
    profile_id: "p1", cli_session_id: "x", model: "gpt-5-codex",
    effort: null, last_model: "gpt-5-codex", context_used: 1200,
    context_window: 200000, messages: [
      { role: "user", kind: "text", text: "hello", ts: 0 },
      { role: "agent", kind: "text", text: "hi there", ts: 1,
        provider: "codex", profile_label: "Work" },
    ],
    handoffs: [], created_at: 0, updated_at: 0,
  };
  const responses = {
    detect_tools: { codex: "/usr/bin/codex" },
    list_profiles: [profile],
    list_sessions: [session],
    get_session: session,
    traffic_lights: [[20, 8, 12, 12], [36, 8, 12, 12], [52, 8, 12, 12]],
    get_settings: {
      mcp_servers: [], projects: {}, bins: {}, permissions: {},
      models: {}, theme: "dark",
    },
    list_dir: [],
    list_models: [],
    search_messages: [],
  };
  window.__TAURI_INTERNALS__ = {
    invoke: (cmd) =>
      Promise.resolve(
        responses[cmd] !== undefined ? responses[cmd] : null
      ),
    transformCallback: () => 0,
    transformCallbackOnce: () => 0,
    event: { listen: () => Promise.resolve(() => {}) },
    plugins: {},
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
  };
}
