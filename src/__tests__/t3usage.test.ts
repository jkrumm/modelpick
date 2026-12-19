import { readFileSync } from "node:fs";
import { createClient } from "@libsql/client/node";
import { drizzle } from "drizzle-orm/libsql";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { createIdResolver } from "../server/collectors/normalize.js";
import {
  collectT3Usage,
  isT3Due,
  parseT3Usage,
  type T3Snapshot,
  type T3Store,
  type T3StoredSnapshot,
} from "../server/collectors/t3usage.js";
import { createT3Store, loadT3Usage, modelIdOf, toT3Response } from "../server/usage/t3.js";
import * as schema from "../db/schema.js";

const load = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`../../fixtures/t3/${name}.json`, import.meta.url), "utf8")) as Record<
    string,
    unknown
  >;
const usage = () => load("t3-usage");
const balance = () => load("t3-balance-history");

const resolve = createIdResolver(["claude-opus-5-5", "gpt-6.3-astra", "gemini-4-neon"]);

describe("parseT3Usage", () => {
  it("parses 30 days of tool shares and the newest day's model shares, sorted", () => {
    const r = parseT3Usage(usage(), balance());
    if (!r.ok) throw new Error(r.reason);
    expect(r.snapshot.days).toHaveLength(30);
    expect(r.snapshot.days.at(-1)).toEqual({
      day: "2026-12-14",
      claude: 0.498,
      codex: 0.3114,
      antigravity: 0.1906,
      estimated: 0,
    });
    expect(r.snapshot.modelsDay).toBe("2026-12-14");
    expect(r.snapshot.models).toHaveLength(30);
    expect(r.snapshot.models[0]).toEqual({ model: "Opus 5.5", harness: "claudeAgent", share: 0.39443 });
    expect(r.snapshot.modelDays).toHaveLength(30);
    expect(r.snapshot.modelDays.at(-1)).toEqual({ day: "2026-12-14", models: r.snapshot.models });
    const days = r.snapshot.modelDays.map((d) => d.day);
    expect(days).toEqual([...days].sort());
    const shares = r.snapshot.models.map((m) => m.share);
    expect(shares).toEqual([...shares].sort((a, b) => b - a));
  });

  it("rejects another usage schemaVersion", () => {
    const r = parseT3Usage({ ...usage(), schemaVersion: 5 }, balance());
    expect(r).toEqual({ ok: false, reason: "usage schemaVersion 5, expected 4" });
  });

  it("rejects a usage file that lacks a key", () => {
    const { completed: _completed, ...rest } = usage();
    expect(parseT3Usage(rest, balance())).toEqual({ ok: false, reason: "usage file lacks completed" });
  });

  it("rejects a repeated day, harness and model", () => {
    const row = { day: "2026-12-14", harness: "codex", model: "X", turns: 7 };
    const r = parseT3Usage({ ...usage(), models: [row, row] }, balance());
    expect(r).toEqual({ ok: false, reason: "usage model row of 2026-12-14 repeats codex / X" });
  });

  it("rejects a malformed model row", () => {
    const bad = { ...usage(), models: [{ day: "2026-12-14", harness: "codex", model: "X", turns: "7" }] };
    const r = parseT3Usage(bad, balance());
    expect(r.ok).toBe(false);
  });

  it("rejects a balance history with another version or other columns", () => {
    expect(parseT3Usage(usage(), { ...balance(), schemaVersion: 4 }).ok).toBe(false);
    const swapped = { ...balance(), columns: ["day", "codexShare", "claudeShare", "antigravityShare", "estimated"] };
    expect(parseT3Usage(usage(), swapped).ok).toBe(false);
  });
});

describe("model mapping", () => {
  it("maps published names to modelpick ids, the Claude harness without its prefix", () => {
    expect(modelIdOf("Opus 5.5", "claudeAgent", resolve)).toBe("claude-opus-5-5");
    expect(modelIdOf("GPT-6.3 Astra", "codex", resolve)).toBe("gpt-6.3-astra");
    expect(modelIdOf("Gemini 4 Neon", "antigravity", resolve)).toBe("gemini-4-neon");
  });

  it("leaves the unmapped and the buckets null", () => {
    expect(modelIdOf("Other models", "codex", resolve)).toBeNull();
    expect(modelIdOf("Unreported model", "antigravity", resolve)).toBeNull();
    expect(modelIdOf("Opus 5.5", "codex", resolve)).toBeNull();
  });

  it("builds the response with ids on the sorted models", () => {
    const r = parseT3Usage(usage(), balance());
    if (!r.ok) throw new Error(r.reason);
    const stored: T3StoredSnapshot = { days: r.snapshot.days, modelsDay: r.snapshot.modelsDay, models: r.snapshot.models };
    const body = toT3Response("2026-12-16T03:10:00.000Z", stored, r.snapshot.modelDays, resolve);
    expect(body.fetchedAt).toBe("2026-12-16T03:10:00.000Z");
    expect(body.days).toHaveLength(30);
    expect(body.models[0]).toMatchObject({ model: "Opus 5.5", modelId: "claude-opus-5-5" });
    expect(body.modelDays).toHaveLength(30);
    expect(body.modelDays.at(-1)?.models[0]).toMatchObject({ model: "Opus 5.5", modelId: "claude-opus-5-5" });
  });
});

describe("createT3Store", () => {
  const memoryDb = async () => {
    const client = createClient({ url: ":memory:" });
    await client.execute(
      "create table t3_usage (id integer primary key, fetched_at text, checked_at text not null, payload text)",
    );
    await client.execute(
      "create table t3_model_day (day text not null, model text not null, harness text not null, share real not null, primary key (day, model, harness))",
    );
    return drizzle(client, { schema });
  };
  const snapshot: T3Snapshot = {
    days: [{ day: "2026-12-14", claude: 0.5, codex: 0.3, antigravity: 0.2, estimated: 0 }],
    modelsDay: "2026-12-14",
    models: [{ model: "Opus 5.5", harness: "claudeAgent", share: 0.4 }],
    modelDays: [
      { day: "2026-12-13", models: [{ model: "Opus 5.5", harness: "claudeAgent", share: 0.3 }] },
      { day: "2026-12-14", models: [{ model: "Opus 5.5", harness: "claudeAgent", share: 0.4 }] },
    ],
  };
  const nextDay: T3Snapshot = {
    ...snapshot,
    modelsDay: "2026-12-15",
    models: [
      { model: "Opus 5.5", harness: "claudeAgent", share: 0.45 },
      { model: "GPT-6.3 Astra", harness: "codex", share: 0.2 },
    ],
    modelDays: [
      { day: "2026-12-14", models: [{ model: "Opus 5.5", harness: "claudeAgent", share: 0.41 }] },
      {
        day: "2026-12-15",
        models: [
          { model: "Opus 5.5", harness: "claudeAgent", share: 0.45 },
          { model: "GPT-6.3 Astra", harness: "codex", share: 0.2 },
        ],
      },
    ],
  };

  it("records a rejected first answer as an attempt without a snapshot", async () => {
    const db = await memoryDb();
    const store = createT3Store(db);
    expect(await store.readCheckedAt()).toBeNull();
    await store.markChecked("2026-12-16T05:00:00.000Z");
    expect(await store.readCheckedAt()).toBe("2026-12-16T05:00:00.000Z");
    expect(await loadT3Usage(resolve, db)).toBeNull();
  });

  it("saves a snapshot, serves it, and keeps it through a later rejected attempt", async () => {
    const db = await memoryDb();
    const store = createT3Store(db);
    await store.saveSnapshot(snapshot, "2026-12-15T05:00:00.000Z");
    await store.markChecked("2026-12-16T05:00:00.000Z");
    const body = await loadT3Usage(resolve, db);
    expect(body).toMatchObject({ fetchedAt: "2026-12-15T05:00:00.000Z", modelsDay: "2026-12-14" });
    expect(body?.models[0]).toMatchObject({ model: "Opus 5.5", modelId: "claude-opus-5-5" });
    expect(await store.readCheckedAt()).toBe("2026-12-16T05:00:00.000Z");
  });

  it("holds two days in modelDays after two runs on different days, revising a republished day", async () => {
    const db = await memoryDb();
    const store = createT3Store(db);
    await store.saveSnapshot(snapshot, "2026-12-15T05:00:00.000Z");
    expect((await loadT3Usage(resolve, db))?.modelDays.map((d) => d.day)).toEqual(["2026-12-13", "2026-12-14"]);
    await store.saveSnapshot(nextDay, "2026-12-16T05:00:00.000Z");
    const body = await loadT3Usage(resolve, db);
    expect(body?.modelDays.map((d) => d.day)).toEqual(["2026-12-13", "2026-12-14", "2026-12-15"]);
    expect(body?.modelDays[1]?.models).toEqual([
      { model: "Opus 5.5", harness: "claudeAgent", share: 0.41, modelId: "claude-opus-5-5" },
    ]);
    expect(body?.modelDays[2]?.models.map((m) => m.modelId)).toEqual(["claude-opus-5-5", "gpt-6.3-astra"]);
    expect(body?.models).toHaveLength(2);
  });

  it("drops a row the site removed from a republished day", async () => {
    const db = await memoryDb();
    const store = createT3Store(db);
    const two = { day: "2026-12-14", models: [
      { model: "Opus 5.5", harness: "claudeAgent", share: 0.4 },
      { model: "GPT-6.3 Astra", harness: "codex", share: 0.2 },
    ] };
    await store.saveSnapshot({ ...snapshot, modelDays: [two] }, "2026-12-15T05:00:00.000Z");
    await store.saveSnapshot({ ...snapshot, modelDays: [{ ...two, models: two.models.slice(0, 1) }] }, "2026-12-16T05:00:00.000Z");
    expect((await loadT3Usage(resolve, db))?.modelDays[0]?.models).toHaveLength(1);
  });

  it("writes no model day on a rejected attempt", async () => {
    const db = await memoryDb();
    const store = createT3Store(db);
    await store.markChecked("2026-12-16T05:00:00.000Z");
    expect(await db.select().from(schema.t3ModelDay)).toHaveLength(0);
    await store.saveSnapshot(snapshot, "2026-12-15T05:00:00.000Z");
    await store.markChecked("2026-12-16T05:00:00.000Z");
    expect(await db.select().from(schema.t3ModelDay)).toHaveLength(2);
  });
});

describe("isT3Due", () => {
  it("is never due before 03:00 UTC", () => {
    expect(isT3Due(new Date("2026-12-16T02:59:00Z"), null)).toBe(false);
  });
  it("is due after 03:00 UTC when nothing was checked since", () => {
    expect(isT3Due(new Date("2026-12-16T03:00:00Z"), null)).toBe(true);
    expect(isT3Due(new Date("2026-12-16T05:00:00Z"), "2026-12-15T05:00:00.000Z")).toBe(true);
    expect(isT3Due(new Date("2026-12-16T05:00:00Z"), "2026-12-16T02:30:00.000Z")).toBe(true);
  });
  it("is not due again the same day", () => {
    expect(isT3Due(new Date("2026-12-16T20:00:00Z"), "2026-12-16T05:00:00.000Z")).toBe(false);
  });
});

describe("collectT3Usage", () => {
  const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", fetchMock);

  let checkedAt: string | null;
  let saved: T3Snapshot | null;
  const store: T3Store = {
    readCheckedAt: async () => checkedAt,
    saveSnapshot: async (snapshot, at) => {
      saved = snapshot;
      checkedAt = at;
    },
    markChecked: async (at) => {
      checkedAt = at;
    },
  };
  const at = (iso: string) => () => new Date(iso);
  const answer = (usageBody: unknown, balanceBody: unknown) =>
    fetchMock.mockImplementation(async (url) => {
      const body = String(url).endsWith("t3-usage.json") ? usageBody : balanceBody;
      return { ok: true, status: 200, json: async () => body } as Response;
    });

  beforeEach(() => {
    fetchMock.mockReset();
    checkedAt = null;
    saved = null;
  });

  it("fetches both files once with a generic user agent and stores the snapshot", async () => {
    answer(usage(), balance());
    const r = await collectT3Usage({ store, now: at("2026-12-16T05:00:00Z") });
    expect(r.status).toBe("stored");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.headers).toEqual({ "user-agent": "usage-collector/1.0" });
    }
    expect(saved?.days).toHaveLength(30);
  });

  it("makes no request on a second run the same day", async () => {
    answer(usage(), balance());
    await collectT3Usage({ store, now: at("2026-12-16T05:00:00Z") });
    fetchMock.mockClear();
    const r = await collectT3Usage({ store, now: at("2026-12-16T18:00:00Z") });
    expect(r.status).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("makes no request before 03:00 UTC", async () => {
    const r = await collectT3Usage({ store, now: at("2026-12-16T02:00:00Z") });
    expect(r.status).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the last good snapshot out of a rejected answer and does not retry that day", async () => {
    answer(usage(), balance());
    await collectT3Usage({ store, now: at("2026-12-15T05:00:00Z") });
    const good = saved;
    answer({ ...usage(), schemaVersion: 5 }, balance());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await collectT3Usage({ store, now: at("2026-12-16T05:00:00Z") });
    expect(r).toEqual({ status: "rejected", message: "usage schemaVersion 5, expected 4" });
    expect(warn).toHaveBeenCalledOnce();
    expect(saved).toBe(good);
    fetchMock.mockClear();
    expect((await collectT3Usage({ store, now: at("2026-12-16T09:00:00Z") })).status).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("throws on an HTTP error and records nothing, so the next run retries", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 } as Response);
    await expect(collectT3Usage({ store, now: at("2026-12-16T05:00:00Z") })).rejects.toThrow("HTTP 503");
    expect(checkedAt).toBeNull();
  });
});
