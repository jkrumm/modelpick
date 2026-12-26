import { describe, it, expect } from "bun:test";
import { IU_CATALOG } from "../db/iu-catalog.js";

describe("IU catalog", () => {
  it("is non-empty and spans the expected modalities", () => {
    expect(IU_CATALOG.length).toBeGreaterThan(50);
    const modalities = new Set(IU_CATALOG.map((m) => m.modality));
    expect(modalities.has("llm")).toBe(true);
    expect(modalities.has("tts")).toBe(true);
    expect(modalities.has("stt")).toBe(true);
    expect(modalities.has("image")).toBe(true);
    expect(modalities.has("embedding")).toBe(true);
  });

  it("all entries have required fields", () => {
    for (const m of IU_CATALOG) {
      expect(m.id).toBeTruthy();
      expect(m.provider).toBeTruthy();
      expect(m.modality).toBeTruthy();
      expect(m.display_name).toBeTruthy();
    }
  });

  it("has no duplicate ids", () => {
    const ids = IU_CATALOG.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // Regenerated from the live /models legs daily, so individual ids come and go;
  // assert the shape the sync guarantees instead of a spot-check that rots.
  it("every entry names known IU legs", () => {
    const known = new Set(["openai", "anthropic", "gemini", "decisions"]);
    const bad = IU_CATALOG.filter((m) => {
      const legs = (m.legs ?? "").split(",").filter(Boolean);
      return legs.length === 0 || legs.some((leg) => !known.has(leg));
    }).map((m) => m.id);
    expect(bad).toEqual([]);
  });
});
