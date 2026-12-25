import type { AaVariant, MetricSource, Thinking } from "../../db/schema.js";

export interface NormalizedMetric {
  model_id: string;
  source: MetricSource;
  metric: string;
  value: number;
  confidence: number;
  /** Reasoning effort the value was measured at; absent/null = unconditioned (headline) row. */
  conditions?: Thinking | null;
}

/** One ArtificialAnalysis slug as stored in `aa_variant` (timestamps are set by the upsert). */
export type AaVariantRow = Omit<AaVariant, "first_seen_at" | "updated_at">;

export interface CollectorResult {
  metrics: NormalizedMetric[];
  unmatched: { externalId: string; name: string }[];
  /** ArtificialAnalysis only: every slug of the fetch, for the `aa_variant` upsert. */
  aaVariants?: AaVariantRow[];
}

export type IdResolver = (externalId: string) => string | null;

// Tokens that are noise for cross-source matching — residency/variant markers and
// "latest" pointers that one source carries and another omits. Size/effort tokens
// (mini, nano, pro, flash, turbo, large, small) are NOT noise and are kept.
const NOISE_TOKENS = new Set([
  "latest",
  "eu",
  "us",
  "gdpr",
  "fast",
  "preview",
  "instruct",
  "stable",
]);

/** Lowercase, provider-prefix-stripped, date-stripped, noise-filtered token list —
 *  the shared normalization step behind both `canon()` (identity match) and
 *  `versionOf()` (version-aware match). */
function tokenize(id: string): string[] {
  let s = id.toLowerCase();
  if (s.includes("/")) s = s.split("/").slice(1).join("/");
  s = s.replace(/[._]/g, "-");
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ""); // 2025-04-16
  s = s.replace(/\b\d{8}\b/g, ""); // 20251101
  s = s.replace(/-\d{2}-\d{2}\b/g, ""); // -05-06
  s = s.replace(/-20\d{2}\b/g, ""); // -2026
  return s.split("-").filter((t) => t && !NOISE_TOKENS.has(t));
}

/** Canonical form of a model id: provider prefix, dates and noise tokens removed. */
export function canon(id: string): string {
  return tokenize(id).join("-");
}

export interface ModelVersion {
  /** Everything but the version run, e.g. "gemini-flash", "claude-opus". Tier
   *  words (flash/pro/lite/mini) stay here — only a *purely* numeric token run
   *  is ever pulled out as a version. */
  family: string;
  /** Dotted version string, e.g. "3.5", "4.8". Null when the id carries no
   *  contiguous numeric token run (most ids — this is the common case). */
  version: string | null;
}

/**
 * Splits an id into (family, version) by reusing `tokenize()`'s normalization
 * and pulling the maximal contiguous run of purely-numeric tokens out as the
 * version instead of discarding it. `gemini-3-5-flash` -> family
 * "gemini-flash", version "3.5"; `claude-opus-4-8` -> family "claude-opus",
 * version "4.8".
 *
 * This only catches same-convention numeric bumps. A rename across naming
 * schemes (`gpt-4` vs `gpt-5.6-luna` — "luna" breaks the family) is left
 * uncollapsed on purpose: two live naming schemes both staying visible is
 * safe, a wrong "superseded" hide is not. Do not close this gap with a
 * hand-maintained alias table — that trades a safe miss for an unsafe hit.
 */
export function versionOf(id: string): ModelVersion {
  const tokens = tokenize(id);

  let runStart = -1;
  let runEnd = -1;
  let bestLen = 0;
  let i = 0;
  while (i < tokens.length) {
    if (/^\d+$/.test(tokens[i] ?? "")) {
      const start = i;
      while (i < tokens.length && /^\d+$/.test(tokens[i] ?? "")) i++;
      const len = i - start;
      if (len > bestLen) {
        bestLen = len;
        runStart = start;
        runEnd = i;
      }
    } else {
      i++;
    }
  }

  if (runStart === -1) return { family: tokens.join("-"), version: null };

  return {
    family: [...tokens.slice(0, runStart), ...tokens.slice(runEnd)].join("-"),
    version: tokens.slice(runStart, runEnd).join("."),
  };
}

/** Numeric, segment-by-segment version comparison — never lexicographic, so
 *  "3.10" beats "3.9" (a string compare would get this backwards). */
export function compareVersions(a: string, b: string): number {
  const as = a.split(".").map(Number);
  const bs = b.split(".").map(Number);
  const len = Math.max(as.length, bs.length);
  for (let i = 0; i < len; i++) {
    const diff = (as[i] ?? 0) - (bs[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function tokenSet(id: string): string {
  return canon(id).split("-").filter(Boolean).toSorted().join("-");
}

/** Splits a `vendor/` prefix off. `eu/` is a hosting region, not a vendor: it stays, so the
 *  EU route never counts as a spelling of the global one. */
function splitVendor(id: string): { vendor: string | null; rest: string } {
  const slash = id.indexOf("/");
  if (slash === -1 || id.slice(0, slash).toLowerCase() === "eu") return { vendor: null, rest: id };
  return { vendor: id.slice(0, slash), rest: id.slice(slash + 1) };
}

/** The same for ids that differ only by vendor prefix or case. */
function spellingKey(id: string): string {
  return splitVendor(id).rest.toLowerCase();
}

/** Which catalog id keeps a contested slot: the plain route before its `-eu` / `eu/` / `-fast`
 *  twin, bare before vendor-prefixed, shorter, lower-case, then code-unit order. A total order,
 *  so the winner never depends on the order the catalog was read in. */
export function byPreference(a: string, b: string): number {
  const isTwin = (id: string) => /^eu\/|-(eu|fast)$/i.test(id);
  return (
    Number(isTwin(a)) - Number(isTwin(b)) ||
    Number(splitVendor(a).vendor !== null) - Number(splitVendor(b).vendor !== null) ||
    a.length - b.length ||
    Number(a !== a.toLowerCase()) - Number(b !== b.toLowerCase()) ||
    (a < b ? -1 : Number(a > b))
  );
}

/**
 * Builds a resolver mapping an external (leaderboard) model id to a local catalog
 * id. Strategy, most precise first: exact → provider-prefix-stripped exact →
 * canonical-form equality → token-set equality. An exact match still yields the
 * preferred spelling (`MiniMaxAI/MiniMax-M3` → `minimax-m3` when the catalog holds
 * both), so one model's metrics never split across two rows. Precomputes indexes once
 * so each lookup is O(1)-ish over a few hundred external ids.
 */
export function createIdResolver(knownIds: readonly string[]): IdResolver {
  const exact = new Set(knownIds);
  const bySpelling = new Map<string, string>();
  const byCanon = new Map<string, string>();
  const byTokenSet = new Map<string, string>();
  // Best id first, and the first writer keeps the slot.
  for (const id of [...knownIds].toSorted(byPreference)) {
    const spelling = spellingKey(id);
    if (!bySpelling.has(spelling)) bySpelling.set(spelling, id);
    const c = canon(id);
    if (c && !byCanon.has(c)) byCanon.set(c, id);
    const ts = tokenSet(id);
    if (ts && !byTokenSet.has(ts)) byTokenSet.set(ts, id);
  }
  const preferredSpelling = (id: string): string => bySpelling.get(spellingKey(id)) ?? id;

  return (externalId: string): string | null => {
    if (exact.has(externalId)) return preferredSpelling(externalId);
    if (externalId.includes("/")) {
      const stripped = externalId.split("/").slice(1).join("/");
      if (exact.has(stripped)) return preferredSpelling(stripped);
    }
    return byCanon.get(canon(externalId)) ?? byTokenSet.get(tokenSet(externalId)) ?? null;
  };
}
