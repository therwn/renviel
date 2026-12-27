// Settings search finds the newer settings by the words people use for them,
// in English and Turkish (SettingsModal.tsx CAT_KEYWORDS).
import { describe, expect, it } from "vitest";
import { settingsSearch } from "./components/SettingsModal";

const finds = (query: string, lang: "en" | "tr" = "en") => settingsSearch(query, lang);

describe("settings search", () => {
  it("finds the daily token budget for unattended work under Usage", () => {
    for (const q of ["budget", "token budget", "unattended"]) expect(finds(q)).toContain("usage");
    for (const q of ["bütçe", "gözetimsiz", "Gözetimsiz işler"]) expect(finds(q, "tr")).toContain("usage");
  });

  it("finds the daily brief under Notifications and the avatar's suggestions", () => {
    expect(finds("daily brief")).toEqual(expect.arrayContaining(["notifications", "avatars"]));
    expect(finds("günün özeti", "tr")).toEqual(expect.arrayContaining(["notifications", "avatars"]));
    expect(finds("suggestions")).toContain("avatars");
    expect(finds("öneriler", "tr")).toContain("avatars");
  });

  it("finds context compaction, devices, terminal reading and verify under Advanced", () => {
    for (const q of ["compact", "context", "simulator", "device", "terminal read", "verify", "visual"]) expect(finds(q)).toContain("advanced");
    for (const q of ["bağlam", "sıkıştır", "simülatör", "cihaz", "terminal okuma", "doğrula", "görsel"]) expect(finds(q, "tr")).toContain("advanced");
  });

  it("finds quick actions, dictation and the window snapshot where they live", () => {
    expect(finds("quick action")).toContain("shortcuts");
    expect(finds("hızlı eylem", "tr")).toContain("shortcuts");
    expect(finds("window snapshot")).toContain("shortcuts");
    expect(finds("dictation")).toEqual(["personalization"]);
    expect(finds("dikte", "tr")).toEqual(["personalization"]);
    expect(finds("background")).toContain("appearance");
  });

  it("finds the privacy policy, which says what is counted, under About", () => {
    for (const q of ["privacy", "telemetry", "usage counts"]) expect(finds(q)).toContain("about");
    for (const q of ["gizlilik", "telemetri", "kullanım sayıları"]) expect(finds(q, "tr")).toContain("about");
  });

  it("shows every page for an empty search and none for nonsense", () => {
    expect(finds("").length).toBeGreaterThan(10);
    expect(finds("zzqxv")).toEqual([]);
  });
});
