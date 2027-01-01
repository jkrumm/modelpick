import { createClient, type Client } from "@libsql/client/node";
import { drizzle } from "drizzle-orm/libsql";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLatestEpochRows, getLatestProbes } from "../db/queries.js";
import * as schema from "../db/schema.js";

let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>> & { $client: Client };

beforeEach(async () => {
  client = createClient({ url: ":memory:" });
  await client.execute(`CREATE TABLE models (id text PRIMARY KEY)`);
  await client.execute(`INSERT INTO models (id) VALUES ('a'), ('b'), ('unprobed')`);
  await client.execute(`CREATE TABLE capability_probe (
    id integer PRIMARY KEY AUTOINCREMENT, model_id text NOT NULL, accessible integer NOT NULL,
    probe_status text NOT NULL, error text, latency_ms real, residency text NOT NULL,
    checked_at text NOT NULL
  )`);
  await client.execute(`CREATE TABLE metric_snapshot (
    id integer PRIMARY KEY AUTOINCREMENT, model_id text NOT NULL, source text NOT NULL,
    metric text NOT NULL, value real NOT NULL, confidence real, conditions text,
    captured_at text NOT NULL
  )`);
  db = drizzle(client, { schema });
});

afterEach(() => client.close());

describe("getLatestProbes", () => {
  it("returns the newest probe per model, the higher id winning a timestamp tie", async () => {
    const probe = { probe_status: "available" as const, residency: "eu" as const };
    await db.insert(schema.capabilityProbe).values([
      { ...probe, model_id: "a", accessible: true, checked_at: "2026-01-02 00:00:00" },
      { ...probe, model_id: "a", accessible: false, checked_at: "2026-01-01 00:00:00" },
      { ...probe, model_id: "b", accessible: true, checked_at: "2026-01-01 00:00:00" },
      { ...probe, model_id: "b", accessible: false, checked_at: "2026-01-01 00:00:00" },
    ]);

    const latest = await getLatestProbes(db);

    expect(latest["a"]).toMatchObject({ accessible: true, residency: "eu", error: null });
    expect(latest["b"]?.accessible).toBe(false);
  });
});

describe("getLatestEpochRows", () => {
  it("returns the newest epoch row per (model, metric, conditions) of the asked metrics", async () => {
    const row = { model_id: "a", source: "epoch" as const, metric: "m" };
    const old = "2026-01-01 00:00:00";
    const fresh = "2026-01-02 00:00:00";
    await db.insert(schema.metricSnapshot).values([
      { ...row, value: 1, captured_at: fresh },
      { ...row, value: 2, captured_at: old },
      { ...row, value: 3, conditions: "high", captured_at: old },
      { ...row, value: 4, conditions: "high", captured_at: old },
      { ...row, value: 5, metric: "other", captured_at: fresh },
      { ...row, value: 6, source: "live", captured_at: "2026-01-03 00:00:00" },
      // A newer time beats a higher id.
      { ...row, model_id: "b", value: 7, captured_at: fresh },
      { ...row, model_id: "b", value: 8, captured_at: old },
    ]);

    const rows = await getLatestEpochRows(["m"], db);

    expect(rows.map((r) => [r.conditions, r.value]).toSorted((x, y) => Number(x[1]) - Number(y[1]))).toEqual([
      [null, 1],
      ["high", 4],
      [null, 7],
    ]);
  });
});
