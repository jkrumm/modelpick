import type { ReleaseAlertSummary } from "./alerts/releases.js";
import type { AaVariantRow, NormalizedMetric, CollectorResult } from "./collectors/normalize.js";
import type { T3Result } from "./collectors/t3usage.js";
import { fieldCounts, judgeCounts, type BaselineStore, type Counts } from "./refresh-health.js";

export interface RefreshStepResult {
  ok: boolean;
  message: string;
}

export interface RefreshResult {
  catalog: RefreshStepResult;
  probe: RefreshStepResult;
  collect: RefreshStepResult;
  /** New-release ntfy pushes. A failure here degrades the run but never stops later steps. */
  alerts: RefreshStepResult;
  /** T3 Code usage shares: once a day after 03:00 UTC, otherwise a no-op. A rejected answer degrades the run. */
  t3usage: RefreshStepResult;
  /** Collectors that failed or returned 0 rows. Their metrics are still persisted; the run is not allOk. */
  degraded: string[];
  allOk: boolean;
}

export interface RefreshDeps {
  /** Step 0: syncs the IU catalog from the live /models legs. */
  syncCatalog: () => Promise<{ total: number; added: string[]; removed: string[] }>;
  probe: () => Promise<Array<{ accessible: boolean; modality: string }>>;
  /** Counts of the last healthy run; a count below half of it degrades the run. */
  baseline: BaselineStore;
  collectOpenRouter: () => Promise<CollectorResult>;
  collectArtificialAnalysis: () => Promise<CollectorResult>;
  collectEpoch: () => Promise<CollectorResult>;
  collectAaSpeech: () => Promise<CollectorResult>;
  collectModelsDev: () => Promise<CollectorResult>;
  collectLmarena: () => Promise<CollectorResult>;
  /** Persists the merged metrics list to the DB. Called only when metrics.length > 0. */
  insertMetrics: (metrics: NormalizedMetric[]) => Promise<void>;
  /** Persists the ArtificialAnalysis variants from the same fetch. Called only when the collector returned some. */
  upsertAaVariants: (rows: AaVariantRow[]) => Promise<void>;
  /** After collect: pushes new big releases (AA lineages, listed IU ids). */
  releaseAlerts: () => Promise<ReleaseAlertSummary>;
  collectT3Usage: () => Promise<T3Result>;
}

/** Drizzle's own message is the whole SQL with its parameters; why it failed is only in `cause`. */
function describeError(err: unknown): string {
  if (!(err instanceof Error) || err.cause === undefined) return String(err);
  return `${String(err.cause)} (${err.message.slice(0, 200)})`;
}

async function runStep(name: string, fn: () => Promise<string>): Promise<RefreshStepResult> {
  try {
    const message = await fn();
    console.log(`[refresh] ${name}: ${message}`);
    return { ok: true, message };
  } catch (err) {
    const message = describeError(err);
    console.error(`[refresh] ${name} FAILED: ${message}`);
    return { ok: false, message };
  }
}

export type CollectDeps = Pick<
  RefreshDeps,
  | "collectOpenRouter"
  | "collectArtificialAnalysis"
  | "collectEpoch"
  | "collectAaSpeech"
  | "collectModelsDev"
  | "collectLmarena"
  | "insertMetrics"
  | "upsertAaVariants"
>;

export interface CollectOutcome {
  message: string;
  unmatched: CollectorResult["unmatched"];
  /** The AA variants of this fetch; null when the AA collector failed. */
  aaVariants: AaVariantRow[] | null;
}

/**
 * Runs every collector, isolated from each other via Promise.allSettled, and persists what arrived.
 * A collector that fails or returns 0 rows is pushed to `degraded`.
 */
export async function runCollect(deps: CollectDeps, degraded: string[]): Promise<CollectOutcome> {
  const collectors = [
    ["openrouter", "OR", deps.collectOpenRouter],
    ["artificialanalysis", "AA", deps.collectArtificialAnalysis],
    ["aa-speech", "AA speech", deps.collectAaSpeech],
    ["modelsdev", "models.dev", deps.collectModelsDev],
    ["epoch", "Epoch", deps.collectEpoch],
    ["lmarena", "LMArena", deps.collectLmarena],
  ] as const;
  const settled = await Promise.allSettled(collectors.map(([, , run]) => run()));

  const metrics: NormalizedMetric[] = [];
  const aaVariants: AaVariantRow[] = [];
  const unmatched: CollectorResult["unmatched"] = [];
  const statuses: string[] = [];
  let aaFetched = false;
  collectors.forEach(([name, label], i) => {
    const result = settled[i];
    if (result?.status !== "fulfilled") {
      console.error(`[collect] ${name} FAILED: ${String(result?.reason)}`);
      degraded.push(name);
      statuses.push(`${label} failed`);
      return;
    }
    if (name === "artificialanalysis") aaFetched = true;
    if (result.value.metrics.length === 0) degraded.push(name);
    for (const m of result.value.metrics) metrics.push(m);
    for (const v of result.value.aaVariants ?? []) aaVariants.push(v);
    for (const u of result.value.unmatched) unmatched.push(u);
    statuses.push(`${result.value.metrics.length} ${label}`);
  });

  if (metrics.length > 0) {
    await deps.insertMetrics(metrics);
  }
  if (aaVariants.length > 0) {
    await deps.upsertAaVariants(aaVariants);
    statuses.push(`${aaVariants.length} AA variants`);
  }
  return {
    message: `${metrics.length} metrics (${statuses.join(", ")})`,
    unmatched,
    aaVariants: aaFetched ? aaVariants : null,
  };
}

/** Compares this run's counts with the last healthy ones and stores the new baseline. */
async function checkCounts(store: BaselineStore, counts: Counts, degraded: string[]): Promise<void> {
  try {
    const { low, baseline } = judgeCounts({ counts, baseline: await store.load() });
    for (const l of low) degraded.push(`low ${l}`);
    await store.save(baseline);
  } catch (err) {
    console.error(`[refresh] baseline FAILED: ${String(err)}`);
    degraded.push("baseline");
  }
}

/**
 * Orchestrates the daily refresh pipeline: catalog → probe → collect → alerts.
 * Each step runs independently — one failure does not abort subsequent steps.
 */
export async function runRefresh(deps: RefreshDeps): Promise<RefreshResult> {
  const degraded: string[] = [];
  const catalog = await runStep("catalog", async () => {
    const r = await deps.syncCatalog();
    return `${r.total} models (+${r.added.length} / -${r.removed.length})`;
  });

  const counts: Counts = {};
  const probe = await runStep("probe", async () => {
    const results = await deps.probe();
    const accessible = results.filter((r) => r.accessible).length;
    counts["accessible llm"] = results.filter((r) => r.accessible && r.modality === "llm").length;
    return `${accessible}/${results.length} accessible`;
  });

  const collect = await runStep("collect", async () => {
    const r = await runCollect(deps, degraded);
    if (r.aaVariants !== null) Object.assign(counts, fieldCounts(r.aaVariants));
    return r.message;
  });

  await checkCounts(deps.baseline, counts, degraded);

  const alerts = await runStep("alerts", async () => {
    const r = await deps.releaseAlerts();
    if (r.failed > 0) degraded.push("release-alerts");
    return r.seeded
      ? "first run: baseline recorded silently"
      : `${r.published} published${r.failed > 0 ? `, ${r.failed} failed` : ""}`;
  });
  if (!alerts.ok) degraded.push("release-alerts");

  const t3usage = await runStep("t3usage", async () => {
    const r = await deps.collectT3Usage();
    if (r.status === "rejected") degraded.push("t3usage");
    return `${r.status}: ${r.message}`;
  });
  if (!t3usage.ok) degraded.push("t3usage");

  if (degraded.length > 0) console.error(`[refresh] degraded sources: ${degraded.join(", ")}`);
  const allOk = catalog.ok && probe.ok && collect.ok && degraded.length === 0;
  const okCount = [catalog, probe, collect].filter((s) => s.ok).length;
  console.log(
    `[refresh] summary: ${okCount}/3 steps ok${degraded.length > 0 ? `, ${degraded.length} degraded source(s)` : ""}`,
  );

  return { catalog, probe, collect, alerts, t3usage, degraded, allOk };
}
