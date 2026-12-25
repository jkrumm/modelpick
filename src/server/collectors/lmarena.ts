/**
 * Collects Arena Elo ratings from LMArena's official leaderboard export on
 * Hugging Face (no auth) — the same public dataset lmarena.ai's own site reads. Licence: CC BY 4.0, same as epoch.ts's Epoch AI
 * data — attribution is a licence condition, not a nicety; keep this notice
 * if this data (or data derived from it) is copied elsewhere.
 *
 * Arena ids carry a HYPHENATED reasoning-effort suffix (`claude-opus-4-6-high`,
 * `gemini-3.5-flash-medium`). Epoch's `stripEffortSuffix` matches the
 * underscore form only, deliberately, so it does not apply here and this file
 * strips its own.
 *
 * It strips only as a FALLBACK, after an exact resolve of the raw name has
 * failed, because a hyphenated `-max` is ambiguous: `claude-opus-5-max` is an
 * effort tier, `qwen3.8-max` is a model name. Resolving raw-first keeps the
 * genuine `-max` families intact and only truncates ids the catalog doesn't
 * know under their full name.
 *
 * This matters for the headline numbers, not just for coverage: arena ranks
 * `claude-opus-4-6-high` at 1504.7 and the unsuffixed `claude-opus-4-6` at
 * 1484.3 on `creative_writing`. Dropping the suffixed row silently understates
 * every model that is measured mainly under an effort tier.
 */
import { parquetReadObjects } from "hyparquet";
import type { CollectorResult, IdResolver, NormalizedMetric } from "./normalize.js";

// One static file (~600 KB, the whole `text`/`latest` split, all categories) from the huggingface.co
// file CDN. Never page the datasets-server: its 500/504s stretched a refresh by ten minutes.
const HF_PARQUET_URL =
  "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/text/latest-00000-of-00001.parquet";
const MIN_VOTE_COUNT = 100; // rows below this are too thin to rank on — dropped entirely
const HIGH_CONFIDENCE_VOTE_COUNT = 500;
const RETRY_DELAYS_MS = [5000, 15000];
const ARENA_EFFORT_SUFFIX_RE = /-(max|xhigh|high|medium|low|minimal|thinking)$/i;

/** Resolves an arena model name to a local catalog id: exact name first, then
 *  the name with its trailing effort tier removed. Returns the id that matched
 *  and the name to record when nothing did. */
/**
 * The dataset moved from ids (`claude-opus-4-6-high`) to display names
 * (`Claude Opus 5.5 (High)`, `Claude Sonnet 4.5 (High, 32K, 20250929)`,
 * `GPT-5.2 Chat (20260210)`). Drop every parenthetical (effort, token budget, date or
 * checkpoint number — all variants of one model) and hyphenate the rest. Rows that
 * differ only in that suffix then collapse onto one id and the best rating wins.
 */
export function arenaDisplayToSlug(modelName: string): string {
  return modelName
    .replace(/\s*\([^)]*\)/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
}

function resolveArenaId(
  modelName: string,
  resolve: IdResolver,
): { localId: string | null; externalId: string } {
  const direct = resolve(modelName);
  if (direct) return { localId: direct, externalId: modelName };

  const slug = arenaDisplayToSlug(modelName);
  const fromSlug = resolve(slug);
  if (fromSlug) return { localId: fromSlug, externalId: slug };

  const base = slug.replace(ARENA_EFFORT_SUFFIX_RE, "");
  if (base === slug) return { localId: null, externalId: slug };
  return { localId: resolve(base) ?? null, externalId: base };
}

interface CategoryConfig {
  category: string;
  metric: string;
}

const CATEGORIES: CategoryConfig[] = [
  { category: "overall", metric: "arena_elo" },
  { category: "creative_writing", metric: "arena_creative_writing" },
  { category: "german", metric: "arena_german" },
  { category: "instruction_following", metric: "arena_instruction_following" },
  { category: "coding", metric: "arena_coding" },
];

interface LmArenaRow {
  model_name: string;
  rating: number;
  vote_count: number;
  category: string;
}

/** The whole split, retried with a growing delay; [] when the file stays unavailable or unreadable. */
async function fetchRows(): Promise<LmArenaRow[]> {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const resp = await fetch(HF_PARQUET_URL);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return (await parquetReadObjects({ file: await resp.arrayBuffer() })) as unknown as LmArenaRow[];
    } catch (err) {
      const delay = RETRY_DELAYS_MS[attempt];
      console.warn(
        `[lmarena] parquet export: ${String(err)}${delay === undefined ? " — giving up" : ` — retrying in ${delay}ms`}`,
      );
      if (delay === undefined) break;
      await new Promise((res) => setTimeout(res, delay));
    }
  }
  return [];
}

export async function collectLmarena(resolve: IdResolver): Promise<CollectorResult> {
  const metrics: NormalizedMetric[] = [];
  const unmatchedById = new Map<string, { externalId: string; name: string }>();

  const splitRows = await fetchRows();

  for (const { category, metric } of CATEGORIES) {
    const rows = splitRows.filter((r) => r.category === category);
    if (rows.length === 0) {
      console.warn(`[lmarena] category "${category}" returned no rows — continuing with the rest`);
      continue;
    }

    // Highest-rating source row per resolved local id for this metric — an
    // arena id can repeat across reasoning-effort variants (or an unsuffixed
    // and a suffixed row both resolving to the same catalog id).
    const bestByLocalId = new Map<string, { rating: number; confidence: number }>();

    for (const row of rows) {
      if (row.vote_count < MIN_VOTE_COUNT) continue;

      const { localId, externalId } = resolveArenaId(row.model_name, resolve);
      if (!localId) {
        if (!unmatchedById.has(externalId)) {
          unmatchedById.set(externalId, { externalId, name: row.model_name });
        }
        continue;
      }

      const confidence = row.vote_count >= HIGH_CONFIDENCE_VOTE_COUNT ? 0.85 : 0.7;
      const existing = bestByLocalId.get(localId);
      if (!existing || row.rating > existing.rating) {
        bestByLocalId.set(localId, { rating: row.rating, confidence });
      }
    }

    for (const [localId, { rating, confidence }] of bestByLocalId) {
      metrics.push({ model_id: localId, source: "lmarena", metric, value: rating, confidence });
    }
  }

  return { metrics, unmatched: [...unmatchedById.values()] };
}
