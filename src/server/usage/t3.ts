import { eq } from "drizzle-orm";
import { db as defaultDb } from "../../db/index.js";
import { t3Usage } from "../../db/schema.js";
import type { IdResolver } from "../collectors/normalize.js";
import type { T3Snapshot, T3Store, T3ToolDay } from "../collectors/t3usage.js";

const ROW_ID = 1;

/** Response of GET /api/usage/t3. */
export interface T3UsageResponse {
  /** When modelpick last accepted the published files. */
  fetchedAt: string;
  /** Tool shares per day, oldest first. */
  days: T3ToolDay[];
  /** The day the model shares are from (the newest published). */
  modelsDay: string;
  /** Sorted by share, descending. */
  models: { model: string; harness: string; share: number; modelId: string | null }[];
}

export function createT3Store(db: typeof defaultDb = defaultDb): T3Store {
  return {
    readCheckedAt: async () => {
      const [row] = await db.select({ checkedAt: t3Usage.checked_at }).from(t3Usage).where(eq(t3Usage.id, ROW_ID));
      return row?.checkedAt ?? null;
    },
    saveSnapshot: async (snapshot, at) => {
      const payload = JSON.stringify(snapshot);
      await db
        .insert(t3Usage)
        .values({ id: ROW_ID, fetched_at: at, checked_at: at, payload })
        .onConflictDoUpdate({ target: t3Usage.id, set: { fetched_at: at, checked_at: at, payload } });
    },
    markChecked: async (at) => {
      await db
        .insert(t3Usage)
        .values({ id: ROW_ID, checked_at: at })
        .onConflictDoUpdate({ target: t3Usage.id, set: { checked_at: at } });
    },
  };
}

/** The modelpick id for a published name; the Claude harness drops the `claude-` prefix ("Opus 5.5"). */
export function modelIdOf(name: string, harness: string, resolve: IdResolver): string | null {
  const slug = name.trim().toLowerCase().replace(/\s+/g, "-");
  return resolve(slug) ?? (harness === "claudeAgent" ? resolve(`claude-${slug}`) : null);
}

export function toT3Response(
  fetchedAt: string,
  snapshot: T3Snapshot,
  resolve: IdResolver,
): T3UsageResponse {
  return {
    fetchedAt,
    days: snapshot.days,
    modelsDay: snapshot.modelsDay,
    models: snapshot.models.map((m) => ({ ...m, modelId: modelIdOf(m.model, m.harness, resolve) })),
  };
}

/** Null before the first accepted fetch (a row that only recorded a rejected answer has no payload). */
export async function loadT3Usage(
  resolve: IdResolver,
  db: typeof defaultDb = defaultDb,
): Promise<T3UsageResponse | null> {
  const [row] = await db.select().from(t3Usage).where(eq(t3Usage.id, ROW_ID));
  if (!row?.payload || !row.fetched_at) return null;
  return toT3Response(row.fetched_at, JSON.parse(row.payload) as T3Snapshot, resolve);
}
