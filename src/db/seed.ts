import { sql } from "drizzle-orm";
import { db } from "./index.js";
import { models } from "./schema.js";
import { IU_CATALOG } from "./iu-catalog.js";
import { REPLICATE_CATALOG } from "./replicate-catalog.js";
import { DECISION_CATALOG } from "./decision-models.js";

// The model catalog is the IU gateway's live per-leg /models listings, merged into
// src/db/iu-catalog.ts by scripts/sync-catalog.ts (`make models`, step 0 of refresh).
export async function seedModels(): Promise<void> {
  if (IU_CATALOG.length === 0) return;
  await db
    .insert(models)
    .values(IU_CATALOG)
    .onConflictDoUpdate({
      target: models.id,
      set: {
        provider: sql`excluded.provider`,
        family: sql`excluded.family`,
        modality: sql`excluded.modality`,
        display_name: sql`excluded.display_name`,
        context_window: sql`excluded.context_window`,
        iu_listed: sql`excluded.iu_listed`,
        transport: sql`excluded.transport`,
        owned_by: sql`excluded.owned_by`,
        legs: sql`excluded.legs`,
      },
    });
}

// The Replicate speech-model catalog, parsed into src/db/replicate-catalog.ts
// by scripts/import-replicate.ts. Re-run it to refresh.
export async function seedReplicateModels(): Promise<void> {
  if (REPLICATE_CATALOG.length === 0) return;
  await db
    .insert(models)
    .values(REPLICATE_CATALOG)
    .onConflictDoUpdate({
      target: models.id,
      set: {
        provider: sql`excluded.provider`,
        family: sql`excluded.family`,
        modality: sql`excluded.modality`,
        display_name: sql`excluded.display_name`,
        context_window: sql`excluded.context_window`,
        iu_listed: sql`excluded.iu_listed`,
        transport: sql`excluded.transport`,
      },
    });
}

// Decision models (src/db/decision-models.ts). The upsert flips `clef` & co. from
// the `llm` the discovery of older probes gave them to `decision`, and adds the
// two ids /models never lists (jev-*, and Luna's Decisions route as its own entry
// so the gpt-6-luna chat row stays untouched).
export async function seedDecisionModels(): Promise<void> {
  await db
    .insert(models)
    .values(DECISION_CATALOG)
    .onConflictDoUpdate({
      target: models.id,
      set: {
        provider: sql`excluded.provider`,
        family: sql`excluded.family`,
        modality: sql`excluded.modality`,
        display_name: sql`excluded.display_name`,
      },
    });
}
