import { asc, eq, sql } from "drizzle-orm";
import { db as defaultDb } from "../../db/index.js";
import { t3ModelDay, t3Usage } from "../../db/schema.js";
import type { IdResolver } from "../collectors/normalize.js";
import type { T3ModelShare, T3Store, T3StoredSnapshot, T3ToolDay } from "../collectors/t3usage.js";

const ROW_ID = 1;
/** Rows per insert: 4 bound values each, well under SQLite's variable limit. */
const INSERT_CHUNK = 200;

export interface T3ModelEntry {
  model: string;
  harness: string;
  share: number;
  modelId: string | null;
}

/** Response of GET /api/usage/t3. */
export interface T3UsageResponse {
  /** When modelpick last accepted the published files. */
  fetchedAt: string;
  /** Tool shares per day, oldest first. */
  days: T3ToolDay[];
  /** The day the model shares are from (the newest published). */
  modelsDay: string;
  /** Sorted by share, descending. */
  models: T3ModelEntry[];
  /** Every stored day's model shares, oldest first, each sorted by share. History starts at the first run that stored them. */
  modelDays: { day: string; models: T3ModelEntry[] }[];
}

export function createT3Store(db: typeof defaultDb = defaultDb): T3Store {
  return {
    readCheckedAt: async () => {
      const [row] = await db.select({ checkedAt: t3Usage.checked_at }).from(t3Usage).where(eq(t3Usage.id, ROW_ID));
      return row?.checkedAt ?? null;
    },
    saveSnapshot: async ({ modelDays, ...stored }, at) => {
      const payload = JSON.stringify(stored);
      const rows = modelDays.flatMap(({ day, models }) => models.map((m) => ({ day, ...m })));
      await db.transaction(async (tx) => {
        await tx
          .insert(t3Usage)
          .values({ id: ROW_ID, fetched_at: at, checked_at: at, payload })
          .onConflictDoUpdate({ target: t3Usage.id, set: { fetched_at: at, checked_at: at, payload } });
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          await tx
            .insert(t3ModelDay)
            .values(rows.slice(i, i + INSERT_CHUNK))
            .onConflictDoUpdate({
              target: [t3ModelDay.day, t3ModelDay.model, t3ModelDay.harness],
              set: { share: sql`excluded.share` },
            });
        }
      });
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

const withIds = (models: T3ModelShare[], resolve: IdResolver): T3ModelEntry[] =>
  models.map((m) => ({ ...m, modelId: modelIdOf(m.model, m.harness, resolve) }));

export function toT3Response(
  fetchedAt: string,
  snapshot: T3StoredSnapshot,
  stored: { day: string; models: T3ModelShare[] }[],
  resolve: IdResolver,
): T3UsageResponse {
  return {
    fetchedAt,
    days: snapshot.days,
    modelsDay: snapshot.modelsDay,
    models: withIds(snapshot.models, resolve),
    modelDays: stored.map(({ day, models }) => ({ day, models: withIds(models, resolve) })),
  };
}

/** The stored model shares grouped by day, oldest first, each day sorted by share (descending). */
async function loadModelDays(db: typeof defaultDb): Promise<{ day: string; models: T3ModelShare[] }[]> {
  const rows = await db.select().from(t3ModelDay).orderBy(asc(t3ModelDay.day));
  const byDay = new Map<string, T3ModelShare[]>();
  for (const { day, model, harness, share } of rows) {
    const models = byDay.get(day) ?? [];
    models.push({ model, harness, share });
    byDay.set(day, models);
  }
  return [...byDay.entries()].map(([day, models]) => ({ day, models: models.sort((a, b) => b.share - a.share) }));
}

/** Null before the first accepted fetch (a row that only recorded a rejected answer has no payload). */
export async function loadT3Usage(
  resolve: IdResolver,
  db: typeof defaultDb = defaultDb,
): Promise<T3UsageResponse | null> {
  const [row] = await db.select().from(t3Usage).where(eq(t3Usage.id, ROW_ID));
  if (!row?.payload || !row.fetched_at) return null;
  return toT3Response(row.fetched_at, JSON.parse(row.payload) as T3StoredSnapshot, await loadModelDays(db), resolve);
}
