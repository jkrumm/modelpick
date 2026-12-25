import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AaVariantRow } from "./collectors/normalize.js";

/** AA variant fields the efficiency feed serves. A source that stops sending one nulls the stored value. */
const FEED_FIELDS = [
  "release_date",
  "intelligence",
  "cost_per_task",
  "price_in",
  "price_out",
  "price_cache_read",
  "price_cache_write",
  "tps",
  "ttft_sec",
  "ttfat_sec",
  "e2e_sec",
] as const satisfies ReadonlyArray<keyof AaVariantRow>;

/** Count name -> value, e.g. accessible llm models or non-null values of one feed field. */
export type Counts = Record<string, number>;

export function fieldCounts(variants: readonly AaVariantRow[]): Counts {
  return Object.fromEntries(FEED_FIELDS.map((f) => [f, variants.filter((v) => v[f] !== null && v[f] !== undefined).length]));
}

/**
 * A count below half of its baseline (the last healthy run) is low and leaves the baseline as it
 * was, so a second bad day stays low. Every other count becomes the new baseline.
 */
export function judgeCounts(input: { counts: Counts; baseline: Counts }): { low: string[]; baseline: Counts } {
  const baseline = { ...input.baseline };
  const low: string[] = [];
  for (const [name, count] of Object.entries(input.counts)) {
    if (count < (baseline[name] ?? 0) / 2) low.push(`${name} ${count} (healthy ${baseline[name]})`);
    else baseline[name] = count;
  }
  return { low, baseline };
}

export interface BaselineStore {
  load(): Promise<Counts>;
  save(counts: Counts): Promise<void>;
}

/** A JSON file outside the DB; a missing file starts a new baseline. */
export function createBaselineStore(
  path = join(homedir(), ".local/state/modelpick/refresh-baseline.json"),
): BaselineStore {
  return {
    async load() {
      try {
        return JSON.parse(await readFile(path, "utf8")) as Counts;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw err;
      }
    },
    async save(counts) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(counts, null, 2)}\n`);
    },
  };
}
