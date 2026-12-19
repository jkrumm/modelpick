import { describe, it, expect } from "bun:test";
import {
  MODALITY,
  RESIDENCY,
  LANG,
  METRIC_SOURCE,
  models,
  capabilityProbe,
  metricSnapshot,
  demo,
} from "../db/schema.js";
import { IU_CATALOG } from "../db/iu-catalog.js";

describe("schema enum values", () => {
  it("modality has correct values", () => {
    expect(MODALITY).toEqual(["llm", "tts", "stt", "image", "embedding", "decision"]);
  });

  it("residency has correct values", () => {
    expect(RESIDENCY).toEqual(["eu", "us", "unknown"]);
  });

  it("lang has correct values", () => {
    expect(LANG).toEqual(["de", "en"]);
  });

  it("metric source has correct values", () => {
    expect(METRIC_SOURCE).toEqual([
      "iu",
      "openrouter",
      "artificialanalysis",
      "live",
      "epoch",
      "modelsdev",
      "lmarena",
    ]);
  });
});

describe("schema table definitions", () => {
  it("models table has expected columns", () => {
    const cols = Object.keys(models);
    expect(cols).toContain("id");
    expect(cols).toContain("provider");
    expect(cols).toContain("modality");
    expect(cols).toContain("display_name");
  });

  it("capability_probe table has expected columns", () => {
    const cols = Object.keys(capabilityProbe);
    expect(cols).toContain("model_id");
    expect(cols).toContain("accessible");
    expect(cols).toContain("residency");
    expect(cols).toContain("latency_ms");
  });

  it("metric_snapshot table has expected columns", () => {
    const cols = Object.keys(metricSnapshot);
    expect(cols).toContain("model_id");
    expect(cols).toContain("source");
    expect(cols).toContain("metric");
    expect(cols).toContain("value");
    expect(cols).toContain("confidence");
  });

  it("demo table has expected columns", () => {
    const cols = Object.keys(demo);
    expect(cols).toContain("modality");
    expect(cols).toContain("model_id");
    expect(cols).toContain("text_content");
    expect(cols).toContain("lang");
    expect(cols).toContain("audio_path");
    expect(cols).toContain("public");
  });
});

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
