# modelpick — collector internals

*Moved out of `AGENTS.md` to keep it dense. The one-line rules stay there; this is
the how and why behind the Epoch AI collector and the efficiency feed.*

## Epoch AI benchmark collector

`src/server/collectors/epoch.ts` pulls Epoch AI's public benchmark export
(`https://epoch.ai/data/benchmark_data.zip` — no key, no auth) and is the only
source here that links back to real Inspect-AI eval transcripts rather than
reprinting a vendor's own claim. It covers benchmarks AA has no column for at
all: `swe_bench_verified`, `arc_agi`/`arc_agi_2`, `frontiermath`,
`aider_polyglot`, and more. **Licensed CC-BY 4.0 — attribution to Epoch AI is a
licence condition**, carried in the collector's header comment and in the
generated snapshot; don't strip it if this data moves anywhere else.

`benchmark_metadata.csv` (unzipped) drives everything: it names each
benchmark's `source_file` and `score_column`, so no column is ever hardcoded
per-file. Two things this source needs that the others don't:

- **Reasoning-effort suffixes, stored per effort.** Epoch appends
  `_none/_unknown/_low/_medium/_high/_xhigh/_max` to `Model version` for every
  model it re-ran across effort settings, giving one model several rows per
  benchmark. `stripEffortSuffix()` splits the suffix off; matched on a literal
  underscore only (`glm-5.2_max` strips; `qwen3.7-max`, a real model name, does
  not). Per (model, benchmark) the collector writes **two kinds of
  `metric_snapshot` row**: the *highest* tier as the unconditioned row
  (`conditions` NULL — the headline number every earlier consumer reads, unchanged),
  and every measured tier as its own row with the effort in `conditions`
  (`low/medium/high/xhigh/max`; `_none` -> `off`). A bare id (no suffix) and
  `_unknown` state no effort and yield the unconditioned row only. No schema
  change: `conditions` already existed. A reader that wants one value per model
  must filter `conditions IS NULL`. When the suffix is absent, a file's free-text
  level column ("Extra High") is normalized to the same values
  (`normalizeEffortLabel`).
- **Files the index does not list.** Epoch ships per-model CSVs for benchmarks whose
  `source_file` is blank in `benchmark_metadata.csv` (`in_eci=False`). The small
  explicit registry `EPOCH_EXTRA_FILES` in `epoch.ts` reads the ones modelpick
  uses: `cursorbench_external` (`Score`, plus `Cost per task`, `Tokens per task`,
  `Steps per task` as `cursorbench_external_cost_per_task` / `_tokens_per_task` /
  `_steps_per_task`), `scicode_external` (`Score`), `webdev_arena_external`
  (`Arena Score`, an Elo-style number, not 0-1) and `swe_bench_verified`
  (`Best score (across scorers)`; the index leaves it blank, so it was never
  ingested before). A missing file warns and is skipped; a file the index starts
  listing is read through the index only. Metric names are the file stem.
- **Scale normalization.** Raw scores are on whatever scale the benchmark uses
  (e.g. percentages); `scale` from the index normalizes every value onto the
  same 0–1 range as `random_baseline`/`score_ceiling` before it's stored.

The committed snapshot `src/server/collectors/epoch-benchmarks.ts` (regenerated
wholesale on every `bun run collect`, same relationship as `iu-catalog.ts` ↔
`sync-catalog.ts`) captures per-benchmark
`random_baseline`/`score_ceiling`/`in_eci`/`release_date`/`superseded_by` and
exports `benchmarkSaturation()` — given a benchmark and its observed scores,
reports what share of the field sits near the ceiling, i.e. whether the
benchmark stopped discriminating between models (field bunching near the ceiling, measured instead of eyeballed).

## Efficiency feed: `coding` (GET /api/efficiency)

Contract in `src/server/efficiency/types.ts`; the Argo Issue builds on exactly this shape.
Each `EfficiencyVariant` carries `coding: EfficiencyCoding | null`:

```ts
coding: {
  score: number | null; // 0-100, see below
  components: Array<{
    benchmark: string; // cursorbench | swe_bench_verified | terminalbench | frontierswe |
                       // frontiercode | scicode | aider_polyglot | webdev_arena
    score: number;          // the benchmark's own scale (webdev_arena is Elo-like)
    costPerTask: number | null;   // USD, cursorbench only
    tokensPerTask: number | null; // cursorbench only
  }>;
} | null; // null: Epoch has no coding benchmark for this exact (model, effort)
```

- **Mapping.** An Epoch row `<base>_<effort>` is the AA variant `<base>-<effort>`; Epoch
  `max` is the bare slug `<base>` (AA's bare Claude slugs are Max rows). Matched on
  (IU model of the variant's lineage, effort), reading the per-effort rows above. A
  variant with no effort of its own (`default`, or a bare slug AA names differently) takes
  the unconditioned row, and only when Epoch has no per-effort row of that metric: a tier
  never borrows another tier's value.
- **`coding.score`** = mean over the variant's benchmarks of its mid-rank percentile among
  all variants *in the response* that have that benchmark: `(below + equal/2) / n * 100`.
  A benchmark only one variant has contributes nothing; with fewer than 2 contributing
  benchmarks `score` is null and `components` is still listed. Ranks shift as variants or
  benchmarks are added: compare within one response, never across time.
- **Not read:** AA's `coding_index` (null on every row since about 2026-10-28).
- Epoch data is CC-BY 4.0; the response's `source` still names Artificial Analysis for the
  AA fields, so a consumer showing `coding` must also credit Epoch AI (epoch.ai).

## Why a model looks slower on IU than on the leaderboard (2026-09-11)

Short answer: it mostly isn't. Measured decode rates on IU match or beat ArtificialAnalysis
for every model checked except one. What differs is **how much the model thinks before it
answers**, and **what each side calls "time to first token"**.

### The definitions do not line up

AA's performance methodology defines TTFT as request → **first response token**, and for a
reasoning model that is the *first reasoning token*. It publishes a separate **Time to First
Answer Token** that includes the thinking interval. Output speed is a decode rate measured
*after* the first chunk — and for models that do not expose all reasoning tokens, AA computes
it over the last 80% of answer chunks. Numbers are P50 over 72h, 1,000-token input workload,
standardized `o200k_base` tokens, measured from GCP `us-central1-a`.

This repo's `ttft_ms` is time to the first **visible** token — AA's *answer*-token metric, not
its TTFT column. Comparing the two reads as "IU is 10× slower" when the models agree.

### What the streams actually do

Same prompt (~250 words on TCP congestion control), IU `/openai/v1`, streamed, one pass:

| model | 1st SSE frame | 1st visible token | done | completion (of which thinking) |
|-|-|-|-|-|
| `gpt-5.6-luna` | 1,329ms | 1,337ms | 4.3s | 458 (65) |
| `deepseek-v4.1-flash` | **549ms** | 3,038ms | 5.4s | 629 (314) |
| `DeepSeek-V4-Flash` | 830ms | 10,788ms | 11.9s | 2,775 (2,415) |
| `glm-5.3-flash` | 1,793ms | 11,273ms | 14.1s | 1,383 (977) |
| `glm-5.3` | 2,766ms | 17,227ms | 19.0s | 1,622 (1,273) |
| `DeepSeek-V4-Pro` | 636ms | 5,359ms | 11.6s | 573 (199) |
| `gemini-3.8-flash` | 5,406ms | 5,406ms | 6.6s | 384 visible + 1,078 hidden |

**There is no proxy buffering on the Requesty path.** `deepseek-v4.1-flash` puts its first
frame on the wire in 549ms — faster than Luna — and streams reasoning deltas continuously from
there. The 3s wait for visible text is the model thinking out loud, not the gateway holding
bytes. `DeepSeek-V4-Flash` spends 2,415 of its 2,775 tokens thinking; that, and only that, is
why it takes 11.9s.

Decode rate, computed as completion tokens over the window from the first frame:

| model | AA median tok/s | measured on IU |
|-|-|-|
| `gpt-5.6-luna` | 126 | 154 |
| `DeepSeek-V4-Flash` | 239 | 251 |
| `glm-5.3-flash` | 92 | 112 |
| `glm-5.3` | 53 | 100 |
| `gemini-3.8-flash` | 331 | 319–397 |
| `DeepSeek-V4-Pro` | 70 | 52 |
| `deepseek-v4.1-flash` | 267 | **129** |

Only `deepseek-v4.1-flash` is materially under its leaderboard number, and that is a *serving*
difference, not an IU one: the response body names its upstream as
`accounts/fireworks/models/deepseek-v4p1-flash`, i.e. Fireworks' shared serverless tier, whose
own published figure is "up to 90–130 tok/s" with the caveat that load changes it. AA measures
whichever endpoint it tests; the same open-weight model runs at different rates at different
hosts, which is the whole point of AA's provider leaderboard.

### Gemini streams nothing before the answer

`gemini-3.8-flash` delivers its whole answer in ~16 SSE frames with the first at ~5.3s, on
**both** IU doors (`/openai/v1` and native `/gemini/v1beta`) — Google does not emit thought
parts unless `includeThoughts` is set, so the thinking interval is simply invisible. Its
visible decode rate (319–397 tok/s) matches AA's 331 almost exactly. The intended external
control (AI Studio, per [decisions/iu-vs-ai-studio.md](./decisions/iu-vs-ai-studio.md))
returned 503 "high demand" on both passes, so there is no third-party comparison for this
model today.

Its token accounting is also the odd one out: `prompt 17 + completion 384` against
`total 1479` — 1,078 thinking tokens that appear in the total and nowhere else.

### The instrument was lying too

Both live benchmarks computed throughput as *all* completion tokens (reasoning included)
divided by the visible-decode window (reasoning excluded). That produced `DeepSeek-V4-Flash
1160 tok/s` and `glm-5.3-flash 1045 tok/s` — artifacts, roughly 4–10× the real rate. The same
code added `reasoning_tokens` on top of `completion_tokens` when pricing a turn, double-billing
thinking on every OpenAI-shaped route (measured: `completion_tokens` already includes
`reasoning_tokens` on Azure OpenAI *and* Requesty ids; only the Gemini-over-OpenAI shape hides
them in `total_tokens`). Both were fixed on 2026-09-11, and `ttfb_ms` (first SSE frame) is now
recorded alongside `ttft_ms` so transport latency and thinking time can never be conflated
again.

### What this means for picking a model

**Thinking is not overhead — it is the quality lever.** AA's own ladder for one model, same
weights and same price per token throughout:

| `gpt-5.6-luna` at | non-reasoning | low | medium | high | xhigh | max |
|-|-|-|-|-|-|-|
| AA intelligence | 16.8 | 21.8 | 25.8 | 32.4 | 34.8 | **37.5** |
| AA coding index | 39.3 | 44.2 | 50.7 | 63.3 | 68.6 | **71.4** |

A model run at `reasoning_effort: none` is a **different and much weaker model** than the row
you picked it from. Every headline leaderboard number in this repo is the max-effort row.

So the question is never "does it think too much", it is **who decides how much**. Measured
2026-09-11, same hard debugging prompt, `max_completion_tokens: 4000`:

| config | 1st visible token | wall | thinking | visible |
|-|-|-|-|-|
| Luna, default | 14,227ms | 17.9s | 1,396 tok | 488 tok |
| Luna, `none` | **795ms** | 4.9s | 0 | 428 tok |
| Luna, `low` | 3,991ms | 7.9s | 321 tok | 472 tok |
| Luna, `medium` | 5,781ms | 9.9s | 512 tok | 522 tok |
| Luna, `high` / `xhigh` | — | 34.5s | **4,000 (cap)** | **0** |
| `deepseek-v4.1-flash`, default | — | 38.9s | **4,000 (cap)** | **0** |
| `deepseek-v4.1-flash`, `none` | 34,919ms | 38.2s | **3,267** | 473 tok |

Three things fall out of that table:

1. **Luna's default effort is adaptive**, and correctly so — 3 thinking tokens on the easy
   250-word explainer above, 1,396 on this one. That is the behaviour you want by default;
   forcing `none` to win a latency benchmark throws away most of the model.
2. **`deepseek-v4.1-flash` ignores the dial.** `reasoning_effort: none` still produced 3,267
   thinking tokens and took 35s to the first word; at default effort it spent the entire
   4,000-token budget thinking and returned **no answer at all**. The parameter is accepted
   (HTTP 200) and not honoured — that is the real objection to it, not the thinking itself.
3. **`high`/`xhigh` need a bigger budget than 4,000**, on any model here: thinking bills
   against `max_completion_tokens`, so a high-effort run under a small cap returns an empty
   completion that is indistinguishable from a failure. Same trap as the bake-off's Gemini
   note and the 600-token cap that used to sit in `benchmark-throughput.ts`.

## T3 Code usage shares (`GET /api/usage/t3`)

slopalytics.com has no API; its usage page loads two static files, refreshed daily at about 02:17 UTC:
`/data/t3-usage.json` (schemaVersion 4: `sent`, `models`, `metrics`, `prices`, `completed`) and
`/data/t3-balance-history.json` (schemaVersion 3, columns `day, claudeShare, codexShare, antigravityShare, estimated`).
Only shares are published, never absolute counts. Private use, no attribution shown (owner, 2026-12-16).

- **Collector** `src/server/collectors/t3usage.ts`, a refresh step after the alerts (`make t3usage` runs it alone and is the first
  fill after a deploy). Due only after 03:00 UTC and when no answer was seen since that moment, so one request per file per
  day; the route never fetches. Generic User-Agent.
- **Schema guard.** Another `schemaVersion`, a missing key, other balance columns or a malformed row rejects the answer: logged,
  the last good snapshot stays, the attempt counts for the day, the refresh run is degraded (`t3usage`). An HTTP failure throws,
  records nothing and retries on the next run.
- **Store.** One row in `t3_usage`: every day of tool shares plus the model shares of the newest day. Table `t3_model_day` (unique on
  day, model, harness; `make db-push` creates both) keeps the model shares of every day: the usage file lists 30 days, so the first run
  backfills them and each accepted run replaces all of them whole (a day the site corrected is revised, rows it dropped included; a repeated day, harness and model rejects the answer); a rejected answer writes nothing.
  Days the file no longer lists stay.
- **Response.** `fetchedAt`, `days` (day, claude, codex, antigravity, estimated), `modelsDay`, `models` (published name, `harness`,
  `share` = turns per 100,000 that day / 100,000, `modelId` through `createIdResolver`, the Claude harness also tried with a
  `claude-` prefix; null for buckets such as "Other models" and for names the catalog lacks), sorted by share. A name appears once per
  harness. `modelDays`: the same entries for every stored day, oldest first. 503 until the first accepted fetch.

## Efficiency feed (`GET /api/efficiency`)

Argo renders the model decision surface by relaying this endpoint; modelpick only serves data.
Contract: `src/server/efficiency/types.ts` (change it only together with Argo).

- **Source.** The ArtificialAnalysis free API fetch the metrics collector already makes. The same
  fetch fills `aa_variant` (one row per AA slug, `store.ts` upserts it daily). Effort variants are
  separate slugs: `-non-reasoning` = `none`, `-low|-medium|-high|-xhigh`, and a bare slug takes the effort
  AA names in its `name` parenthetical (`Gemini 3.8 Flash (High)` -> `high`; first comma part only),
  else `max` when the lineage has any other effort row, else `default`. Slugs that vanish keep their row;
  `updated_at` shows how stale. An undated slug whose name states a 4-digit snapshot (`DeepSeek V4.1
  Flash 1214 (Max)`) joins the dated lineage its siblings carry (`resolveLineages`). AA terms: API only, never scrape the website, attribution required
  (`source.attribution` in the response).
- **Speed fields.** Since 2026-12 the free endpoint nulls `performance.median_*` and carries speed
  under `performance_v3` (`mean_output_tokens_per_second`, `mean_time_to_first_token_seconds`,
  `mean_time_to_first_answer_token_seconds`; no end-to-end time, so `e2eSec` is null). The collector reads
  v3 first and falls back to the legacy object. When no variant has a tps, `/api/efficiency` carries
  `unavailable: ["time"]`; a test fails if speed goes null without that declaration. The v3 values are means.
- **Estimates.** AA's free tier has no tokens or time per task, so `tokensPerTaskEst =
  costPerTask / priceOut * 1e6` and `timePerTaskEstSec = tokensPerTaskEst / tps`. Validated once:
  rank correlation 0.69 with AA's published time per task, overstated 2-4x for Anthropic/OpenAI and
  up to 21x for input-heavy models. Compare within a vendor, never as an absolute.
- **Superseded.** Per creator + family (`versionOf` after `v4` -> `4` and dropping a trailing
  snapshot) the highest version is current, the newest release wins among snapshots, and a lineage
  older than 12 months is superseded with `supersededBy: null`. A version segment >= 20 is a mangled
  id (`claude-35-sonnet`) and is ignored. No alias table: a wrong hide is worse than a safe miss.
  Computed over every AA row, scored or not.
- **Routes.** `agw routes --format json` (cached 5 min; an expired table is served while one renewal runs; after a failed run no retry for 5 min; LLM routes only), each
  mapped `(model, effort)` -> AA slug. Missing effort never falls back to another effort
  (`variantSlug: null` + `reason`). `claude-*` = `subscription`, everything else `metered`.
- **Known issue.** `coding_index` is null on every row of the AA free API since about 2026-10-28.
  The stored `coding_index` metrics are stale; nothing consumes them.

## New-release alerts (ntfy)

Refresh step after `collect` (`src/server/alerts/`); also `bun run alerts` standalone (no catalog
sync). One push per lineage, effort variants collapsed. State is the `release_alert` table
(`aa` / `iu` = pushed, `seed` / `iu_seed` = silent baselines). Candidates come from tables, never from a
run-local list: scored `aa_variant` lineages and `iu_listed` llm ids with no row. Not-big candidates
are not recorded and re-evaluated every run, so a lineage that crosses the bar later still pushes.

- **Big** = a lineage first seen and now scored where (creator in OpenAI, Anthropic, Google,
  DeepSeek, SpaceXAI, Meta, Alibaba, Kimi, Z AI, Mistral and best intelligence >= 30) or a variant
  sits on the current intelligence-vs-costPerTask Pareto frontier. Kind `iu`: a listed IU llm id
  with no row whose name maps to one of those labs, that is not a residency twin (`-eu`) of a
  known id and not already covered by an `aa` push.
- **Keys.** An `aa` push that resolves to a listed IU id records that `iu:<id>` too, so no "Now on IU" push follows.
  IU ids are stored as `iu:<id>`: an AA lineage slug can equal an IU id (`gpt-6-luna`) and the
  table's key is `lineage`. A listed IU id that resolves to a scored AA lineage reads "Now on IU" with its
  intelligence; one without a score reads "New on IU ... no AA score yet".
- **Seeding is per kind.** With no `aa`/`seed` rows every scored lineage is recorded silently; with
  no `iu`/`iu_seed` rows every listed IU id is (so a DB seeded before IU alerts existed stays quiet).
- **Marked only after a successful publish**, so a failure retries the next day. A failed publish
  degrades the refresh (`release-alerts` in `degraded`) and never aborts it. A missing `NTFY_URL`
  warns and skips; nothing is recorded.
- **Env.** `NTFY_TOKEN` from `.env.tpl` (`op://common/ntfy/TOKEN`), `NTFY_TOPIC` (default `models`),
  `NTFY_URL` is a private host, so `make refresh-setup` injects it into the refresh plist from
  the homelab ntfy config (`__NTFY_URL__`), never committed. `MODELPICK_NOTIFY_DRY=1` prints
  instead of publishing and records only the silent rows (a dry run is repeatable).

# Moved from AGENTS.md

## Daily refresh pipeline

`bun run refresh` runs `scripts/refresh.ts` locally: sync catalog → probe access → collect external
metrics (models.dev, OpenRouter, ArtificialAnalysis + its speech lists, Epoch AI, LMArena) → release alerts. Steps are independent; one failure doesn't abort the rest, but the exit is 1.
A collector that fails or returns 0 rows is a *degraded source*: its siblings' metrics are still
persisted, the run exits 1 (`RefreshResult.degraded`).
The run is also degraded when the accessible llm count, or the non-null count of an AA variant feed
field, falls below half of the last healthy run; the rows are stored anyway. Baselines live in
`~/.local/state/modelpick/refresh-baseline.json` (delete it to accept a new level). The agent runs under `jobrun`
(dotfiles: `--every 86400 --timeout 3600`, state in `~/.local/state/jobs/`), so a red run becomes
a warden `job` item for this repo.
Green tests ≠ working pipeline — confirm against live data after changes. On the mini the
`com.jkrumm.modelpick-refresh` LaunchAgent (`make refresh-setup`, 06:00, no `KeepAlive` —
a failed step must not retry all day) runs it; `make refresh-check` shows the last exit.
After the run, `src/server/snapshot-commit.ts` commits and pushes ONLY the regenerated
`epoch-benchmarks.ts` and `iu-catalog.ts` (one commit each) to `origin master` (`git commit --only`) when it differs from HEAD, so the
mini's checkout never stays dirty; it skips with a log line off `master`, mid merge/rebase/
cherry-pick, or when the file has someone else's staged changes; it pushes only when the snapshot commit is the sole unpushed one, and a failed push leaves the
local commit. It never fails the refresh.

## Price and speech collectors

`src/server/collectors/modelsdev.ts` reads `models.dev/api.json` (USD per 1M: `price_in`,
`price_out`, `price_cache_read`, `context_window`). A model's group (`canonical_model_id`) takes the
first-party provider's row, else the median across resellers.
`artificialanalysis-speech.ts` reads AA's `/media/{text-to-speech,speech-to-text}/models/free`
(`tts_elo`, `stt_wer_index`). The LLM list is already on
`/api/v2/language/models/free` (the legacy `/data/llms` path sunsets 2026-11-04).

## Writing collector — LMArena

`src/server/collectors/lmarena.ts` reads LMArena's official leaderboard export from Hugging Face
(CC-BY 4.0), one parquet file of the `text`/`latest` split, for
`arena_{elo,creative_writing,german,instruction_following,coding}`.
The dataset names rows with display names (`Claude Opus 5.5 (High)`); `arenaDisplayToSlug` drops the
parenthetical variants and hyphenates. EQ-Bench is gone (Claude judging Claude): **the `writing`
dimension scores Arena only.** Full argument, and the German gap (nothing public
scores German prose quality): [`docs/decisions/writing-model.md`](./decisions/writing-model.md).

A file that stays unavailable after two retries yields no rows, which degrades the run.

## Model-choice inputs

Third-party benchmarks only (ArtificialAnalysis, Epoch AI, LMArena, models.dev, OpenRouter) plus the live access
probe (`make probe`). We run no evals of our own (owner decision, 2026-11-17). The removed harness and its numbers
stay in [`docs/decisions/claude-code-model.md`](./decisions/claude-code-model.md).
