import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { db } from "./index.js";
import { capabilityProbe, demo, metricSnapshot, models } from "./schema.js";
import type { Modality, Lang, Model, ProbeStatus, Residency, Demo } from "./schema.js";

export type { Model, Demo };

type Database = typeof db;

// ── Models ────────────────────────────────────────────────────────────────────

export async function getModels(modality?: Modality): Promise<Model[]> {
  if (modality !== undefined) {
    return db.select().from(models).where(eq(models.modality, modality));
  }
  return db.select().from(models);
}

// ── Capability probes (shared latest-per-model lookup) ────────────────────────

export interface ProbeSummary {
  accessible: boolean;
  probe_status: ProbeStatus;
  error: string | null;
  latency_ms: number | null;
  residency: Residency;
}

/** Latest capability_probe row per model — the one lookup both the alerts and the
 *  efficiency feed read access/residency from. Deduplicated in SQL: the table is an
 *  append-only history, and reading all of it blocks the server's event loop. */
export async function getLatestProbes(database: Database = db): Promise<Record<string, ProbeSummary>> {
  const ranked = database
    .select({
      ...getTableColumns(capabilityProbe),
      rank: sql<number>`row_number() over (partition by ${capabilityProbe.model_id} order by ${capabilityProbe.checked_at} desc, ${capabilityProbe.id} desc)`.as(
        "rank",
      ),
    })
    .from(capabilityProbe)
    .as("ranked");
  const rows = await database.select().from(ranked).where(eq(ranked.rank, 1));

  return Object.fromEntries(
    rows.map((row) => [
      row.model_id,
      {
        accessible: row.accessible,
        probe_status: row.probe_status,
        error: row.error,
        latency_ms: row.latency_ms,
        residency: row.residency,
      },
    ]),
  );
}

// ── Epoch metric rows ─────────────────────────────────────────────────────────

/** The newest `epoch` row per (model, metric, conditions) of the given metrics, picked in
 *  SQL (same order as `latestEpochRows`): metric_snapshot is an append-only history. */
export async function getLatestEpochRows(metrics: string[], database: Database = db) {
  const ranked = database
    .select({
      ...getTableColumns(metricSnapshot),
      rank: sql<number>`row_number() over (partition by ${metricSnapshot.model_id}, ${metricSnapshot.metric}, ${metricSnapshot.conditions} order by ${metricSnapshot.captured_at} desc, ${metricSnapshot.id} desc)`.as(
        "rank",
      ),
    })
    .from(metricSnapshot)
    .where(and(eq(metricSnapshot.source, "epoch"), inArray(metricSnapshot.metric, metrics)))
    .as("ranked");
  return database
    .select({
      id: ranked.id,
      model_id: ranked.model_id,
      metric: ranked.metric,
      conditions: ranked.conditions,
      value: ranked.value,
      captured_at: ranked.captured_at,
    })
    .from(ranked)
    .where(eq(ranked.rank, 1));
}

// ── Demo operations ────────────────────────────────────────────────────────────

/** Returns all demos for a modality. `public` marks which ones are shown in the
 *  default shortlist (see the TTS/STT playground's "Show disabled" toggle). */
export async function getAllDemos(modality?: Modality): Promise<Demo[]> {
  if (modality !== undefined) {
    return db.select().from(demo).where(eq(demo.modality, modality)).orderBy(desc(demo.created_at));
  }
  return db.select().from(demo).orderBy(desc(demo.created_at));
}

export interface DemoInsert {
  modality: Modality;
  model_id: string;
  text_content: string;
  lang: Lang;
  preset?: string | null;
  voice?: string | null;
  audio_path?: string | null;
  public?: boolean;
}

export async function insertDemo(data: DemoInsert): Promise<Demo> {
  const rows = await db.insert(demo).values(data).returning();
  const row = rows[0];
  if (!row) throw new Error("insertDemo returned no rows");
  return row;
}

export async function updateDemoAudioPath(id: number, audioPath: string): Promise<void> {
  await db.update(demo).set({ audio_path: audioPath }).where(eq(demo.id, id));
}

export async function setDemoPublic(id: number, isPublic: boolean): Promise<void> {
  await db.update(demo).set({ public: isPublic }).where(eq(demo.id, id));
}

/** Bulk enable/disable every demo of a given voice (used to narrow the TTS
 *  candidate shortlist). Scoped to a modality so STT/TTS don't collide. */
export async function setDemoPublicByVoice(
  modality: Modality,
  voice: string,
  isPublic: boolean,
): Promise<void> {
  await db
    .update(demo)
    .set({ public: isPublic })
    .where(and(eq(demo.modality, modality), eq(demo.voice, voice)));
}
