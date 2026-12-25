import { performance } from "node:perf_hooks";
import { db } from "../../db/index.js";
import { aaVariant, models } from "../../db/schema.js";
import { getLatestEpochRows, getLatestProbes } from "../../db/queries.js";
import { loadAgwRoutes } from "./agw-routes.js";
import { buildEfficiency } from "./build.js";
import { CODING_BENCHMARKS } from "./coding.js";
import type { EfficiencyResponse } from "./types.js";

const SLOW_MS = 2000;

async function timed<T>(work: Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  const value = await work;
  return [value, Math.round(performance.now() - start)];
}

const TICK_MS = 20;

/**
 * Share of the time until the returned call that the event loop was blocked, from the lateness of a
 * short timer. Bun's `eventLoopUtilization()` returns zeros.
 */
function watchEventLoop(): () => number {
  const start = performance.now();
  let last = start;
  let blocked = 0;
  const tick = (): void => {
    const now = performance.now();
    blocked += Math.max(0, now - last - TICK_MS);
    last = now;
  };
  const timer = setInterval(tick, TICK_MS);
  return () => {
    clearInterval(timer);
    tick();
    return blocked / Math.max(1, last - start);
  };
}

/** The /api/efficiency payload from SQLite plus the (cached) agw route table. */
export async function loadEfficiency(): Promise<EfficiencyResponse> {
  const codingMetrics = CODING_BENCHMARKS.flatMap((b) =>
    [b.metric, b.costMetric, b.tokensMetric].filter((m): m is string => m !== undefined),
  );
  const start = performance.now();
  const blockedShare = watchEventLoop();
  const reads = Promise.all([
    timed(
      Promise.all([
        db.select().from(aaVariant),
        db.select().from(models),
        getLatestProbes(),
        getLatestEpochRows(codingMetrics),
      ]),
    ),
    timed(loadAgwRoutes()),
  ]);
  // A failed read ends the timer too.
  const [[[variants, modelRows, probes, epochRows], databaseMs], [routes, agwMs]] = await reads.catch((err: unknown) => {
    blockedShare();
    throw err;
  });
  const buildStart = performance.now();
  const response = buildEfficiency({
    variants,
    models: modelRows,
    probes: new Map(Object.entries(probes).map(([id, p]) => [id, p.accessible])),
    routes: routes.routes,
    routesError: routes.error,
    epochRows,
  });
  const totalMs = Math.round(performance.now() - start);
  const blocked = blockedShare();
  if (totalMs > SLOW_MS) {
    console.warn(
      `[efficiency] slow build ${totalMs}ms: agw ${agwMs}ms, database ${databaseMs}ms, ` +
        `build ${Math.round(performance.now() - buildStart)}ms, ` +
        `event loop blocked ${blocked.toFixed(2)}`,
    );
  }
  return response;
}
