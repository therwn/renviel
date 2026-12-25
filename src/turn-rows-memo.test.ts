import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import extrasSrc from "./components/ChatExtras.tsx?raw";
import sourcesSrc from "./components/TurnSources.tsx?raw";
import imagesSrc from "./components/AgentImages.tsx?raw";
import activitySrc from "./components/AgentActivity.tsx?raw";
import deploySrc from "./components/DeployCard.tsx?raw";
import checkUiSrc from "./components/CheckUi.tsx?raw";
import checkSrc from "./lib/check.ts?raw";

// Every live event renders Chat; a finished turn's rows under its answer
// must not redraw with it (2026-12-09, WKWebView, 400 rows shown: 8.8 ms per
// streamed piece with inline props, 1.1 ms memoised with stable ones).
describe("a finished turn's rows", () => {
  it("are memoised", () => {
    expect(chatSrc).toContain("const StageRun = memo(function StageRun(");
    expect(extrasSrc).toContain("export const TurnFooter = memo(function TurnFooter(");
    expect(sourcesSrc).toContain("export const TurnSources = memo(function TurnSources(");
    expect(imagesSrc).toContain("export const TurnImages = memo(function TurnImages(");
    expect(activitySrc).toContain("export const TurnSubagents = memo(function TurnSubagents(");
    expect(deploySrc).toContain("export const DeployCards = memo(function DeployCards(");
  });

  it("get the same handlers and lists from one render to the next", () => {
    const rows = chatSrc.slice(chatSrc.indexOf("{renderItems.map((it) =>"), chatSrc.indexOf("<LiveEvent key="));
    // no closure or freshly worked-out list in the rows' props
    expect(rows).not.toMatch(/onOpenOutside=\{\(/);
    expect(rows).not.toMatch(/onSession=\{\(/);
    expect(rows).not.toContain("turnDeploys(");
    expect(rows).not.toContain("liveDeploys(");
    expect(rows).toContain("<DeployCards deploys={deploysOf(it.idx)} onOpen={openLink} onOpenOutside={openOutside} />");
    expect(rows).toContain("<TurnSources msgs={msgs} idx={it.idx} onOpen={openLink} onOpenOutside={openOutside} />");
    expect(rows).toContain("onSession={turnSession}");
    expect(rows).toContain("onOpenFile={openFile}");
    expect(chatSrc).toContain("const openLink = useCallback((u: string) => rowHandlers.current.link(u), []);");
    expect(chatSrc).toContain("const turnSession = useCallback((s: Session) => rowHandlers.current.session?.(s), []);");
    expect(chatSrc).toMatch(/const deploysOf = useMemo\(\(\) => \{[\s\S]*?\}, \[msgs\]\);/);
  });

  // a memoised footer draws on its own props only: the check offer, which
  // reads storage, looks again when the suggestions or a closed offer change
  it("look again at the check offer when the suggestions switch or a closed offer changes", () => {
    expect(checkUiSrc).toContain("const off = onMemory(lookAgain);");
    expect(checkUiSrc).toContain("window.addEventListener(OFFER_EVENT, lookAgain);");
    expect(checkSrc).toContain("window.dispatchEvent(new Event(OFFER_EVENT));");
  });
});
