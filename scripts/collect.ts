import { collectOpenRouter } from "../src/server/collectors/openrouter.js";
import { collectArtificialAnalysis } from "../src/server/collectors/artificialanalysis.js";
import { collectArtificialAnalysisSpeech } from "../src/server/collectors/artificialanalysis-speech.js";
import { collectModelsDev } from "../src/server/collectors/modelsdev.js";
import { collectEpoch } from "../src/server/collectors/epoch.js";
import { collectLmarena } from "../src/server/collectors/lmarena.js";
import { runCollect } from "../src/server/refresh.js";
import { createIdResolver } from "../src/server/collectors/normalize.js";
import { upsertAaVariants } from "../src/server/efficiency/store.js";
import { db, client } from "../src/db/index.js";
import { models } from "../src/db/schema.js";
import { insertMetrics } from "../src/server/metrics-store.js";

const catalog = await db.select({ id: models.id }).from(models);
const resolve = createIdResolver(catalog.map((m) => m.id));

const degraded: string[] = [];
const { message, unmatched } = await runCollect(
  {
    collectOpenRouter: () => collectOpenRouter(resolve),
    collectArtificialAnalysis: () => collectArtificialAnalysis(resolve),
    collectAaSpeech: () => collectArtificialAnalysisSpeech(resolve),
    collectModelsDev: () => collectModelsDev(resolve),
    collectEpoch: () => collectEpoch(resolve),
    collectLmarena: () => collectLmarena(resolve),
    insertMetrics,
    upsertAaVariants: (rows) => upsertAaVariants(rows),
  },
  degraded,
);

if (unmatched.length > 0) {
  console.log(`[collect] ${unmatched.length} unmatched external models (new discovery candidates):`);
  for (const u of unmatched) {
    console.log(`  ${u.externalId} — ${u.name}`);
  }
}

console.log(`[collect] ${message}`);

await client.end();

if (degraded.length > 0) {
  console.error(`[collect] degraded sources: ${degraded.join(", ")}`);
  process.exit(1);
}
