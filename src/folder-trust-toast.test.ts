import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  trustFolder: vi.fn(async (sessionId: string, provider?: string) => ({ id: sessionId, provider })),
}));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: h.error, success: h.success }) }));
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  api: { trustFolder: h.trustFolder },
}));

import { toastFolderTrust } from "./components/FolderTrustCard";

// The side run's toast names what it is about and
// tells the backend which CLI refused, so "Trust this folder" records only the
// session's added folders gated for that CLI (main.rs trust_folder).
describe("the side run's folder-trust toast", () => {
  it("names the files and passes the refused CLI, never a path", async () => {
    const files = ["/work/extra/.github/lsp.json", ".github/agents", "a", "b", "c"];
    const e = `folder-trust:${JSON.stringify({ provider: "copilot", files })}`;
    expect(toastFolderTrust("s-1", e)).not.toBeNull();
    const [, opts] = h.error.mock.calls[0];
    expect(opts.description).toContain("/work/extra/.github/lsp.json, .github/agents, a, b");
    expect(opts.description).not.toContain(", c");
    opts.action.onClick();
    await vi.waitFor(() => expect(h.success).toHaveBeenCalled());
    expect(h.trustFolder).toHaveBeenCalledWith("s-1", "copilot");
  });

  it("leaves other errors to the caller", () => {
    expect(toastFolderTrust("s-1", "something else")).toBeNull();
  });
});
