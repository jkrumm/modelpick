import { db } from "../../db/index.js";
import { aaVariant, models } from "../../db/schema.js";
import { getLatestEpochRows, getLatestProbes } from "../../db/queries.js";
import { loadAgwRoutes } from "./agw-routes.js";
import { buildEfficiency } from "./build.js";
import { CODING_BENCHMARKS } from "./coding.js";
import type { EfficiencyResponse } from "./types.js";

/** The /api/efficiency payload from SQLite plus the (cached) agw route table. */
export async function loadEfficiency(): Promise<EfficiencyResponse> {
  const codingMetrics = CODING_BENCHMARKS.flatMap((b) =>
    [b.metric, b.costMetric, b.tokensMetric].filter((m): m is string => m !== undefined),
  );
  const [variants, modelRows, probes, routes, epochRows] = await Promise.all([
    db.select().from(aaVariant),
    db.select().from(models),
    getLatestProbes(),
    loadAgwRoutes(),
    getLatestEpochRows(codingMetrics),
  ]);
  return buildEfficiency({
    variants,
    models: modelRows,
    probes: new Map(Object.entries(probes).map(([id, p]) => [id, p.accessible])),
    routes: routes.routes,
    routesError: routes.error,
    epochRows,
  });
}
