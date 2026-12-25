import { describe, expect, it } from "vitest";
import { MOCK_VISUALS, visualPage } from "./dev/mock-visuals";

// the browser mock draws visuals with the backend's own kit
describe("the mock's visual page", () => {
  it("carries visuals.rs's kit, bridge and policy", () => {
    const page = visualPage("T", "<p>x</p>", false);
    expect(page).toContain("--rv-fg:");
    expect(page).toContain('send({type:"ready"})');
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("<p>x</p>");
    expect(visualPage("T", "", true)).toContain('class="light"');
    expect(MOCK_VISUALS.get("vis-tests")?.code).toContain("rv.bar(");
  });
});
