# Claude 5.6 — which seats moved, and where Haiku stays

> **Current verdict (2026-12-22):** the `sonnet` and `opus` seats run 5.6, one effort step lower where they ran `high`. The Hermes brain
> moved from Haiku 5.5 `high` to Sonnet 5.6 `low` (owner). Haiku keeps the other cheap lanes: on our own traffic Sonnet costs 7 to 20
> times as much for the same tokens.
> **Re-open when:** the first coding scores for 5.6 arrive (Epoch: CursorBench, SciCode); a week of `factory read seats` shows the
> `lead` row's first-pass rate under 97 %; or a Haiku 5.6 ships.
> **Status of this record:** current. The index figures are from release day and have no speed or coding score yet.

## What changed upstream

Price per token is the same as 5.5 on every column: Sonnet 5.6 $2 / $10, Opus 5.6 $4 / $20, cache reads $0.10 / $0.20. Context (1M) and
output (128K) are the same too. The gain is intelligence per task. The index values themselves are in the database
(`aa_variant`) and at Argo `/models`; this repo is public, so they are not tabled here (AGENTS.md, ArtificialAnalysis terms).
In words: Sonnet 5.6 at `medium` scores above Opus 5.5 at `high` for less than a fifth of its cost a task, and Opus 5.6 at `low` equals
Sonnet 5.6 at `max`.

Breaking for callers (probed through the gateway the same day):

- `thinking: disabled` is a 400 on both. Lowest setting is effort `low`.
- Editing `system`, `tools` or an earlier message while replaying thinking blocks is a 400 on every account. The pinned OpenCode build
  passed a shell loop with a compaction on both models (10 calls each, all 200). Hermes strips thinking blocks on a loopback base URL, so it
  is not exposed.
- A structured output can end with `schema_enforcement_failed` on a 200. agw's transports treat any unknown stop as a failed call.

## Seats

| Seat | Before | Now | Lives in |
|-|-|-|-|
| agw `HARD` (judges, prose, podcast, plan steward) | Sonnet 5.5 medium | Sonnet 5.6 medium | agent-workflows `packages/routes` |
| agw `FAST`, `EASY`, `QUICK` | Haiku 5.5 | unchanged | same |
| agw eval labeller and judge | Sonnet 5.5 medium | unchanged, pinned: a new model would move the ground truth | same |
| factory `lead`, `member-basalt-maintainer` | sonnet high | sonnet medium | software-factory `config/roles.json` |
| factory `member-queue-manager` | opus high | opus medium | same |
| factory `strong` | opus high | unchanged | same |
| factory `light` | haiku high | unchanged | same |
| `implementer` (Claude Code agent and factory role) | haiku high | sonnet low | dotfiles `agents/`, software-factory |
| `cs`, bare `claude --model sonnet`, `rd work` | sonnet high | sonnet medium | dotfiles `config/claude-effort.json` |
| review, tier deep | sonnet high | unchanged: the check on leads that now think less | agent-workflows `review/route.ts` |
| Hermes brain, Iris preset Standard | Haiku 5.5 high | Sonnet 5.6 low (2026-12-22) | agent-workflows `hermes.brain`, hermes-agent `config.yaml`, iris `.env.mini.tpl` |
| Iris presets Klug / Gründlich | Sonnet 5.5 medium / high | Sonnet 5.6 medium / high | iris `.env.mini.tpl` |
| Hermes compression, titles, approval, vision | Haiku 5.5 | unchanged | hermes-agent `config.yaml` |

## Why Haiku stays where it is

The index says Sonnet 5.6 `low` costs less a task than Haiku 5.5 `high` and scores far higher. That holds for the index's own tasks:
long agent runs, where Haiku needs many more tokens and pays five times the rate above 100K prompt tokens. Our lanes are not that
shape, so cost was measured on our own usage rows (30 days, the same tokens at Sonnet's rate):

| Lane | Calls | Haiku 5.5 | Same tokens on Sonnet | Calls over 100K |
|-|-|-|-|-|
| Hermes | 1,814 | $3.02 | $35.94 | 5 % |
| agw research | 2,130 | $21.90 | $144.65 | 24 % |
| agw factory hygiene | 5,441 | $13.13 | $154.77 | 8 % |
| agw factory triage | 2,935 | $3.33 | $65.26 | 0 % |

Prompts dominate these lanes, so Sonnet's thriftier thinking cannot close a 20x gap in the input rate. These figures are an upper
bound: Sonnet at `low` may need fewer calls. Haiku `xhigh` is no answer either: more than twice the wait for the first answer token.

On the Max plan the picture differs, because the window does not follow list prices. `make window-fit` (usage-tracker, 14 days)
weighs a Haiku token at 0.24 to 0.42 of a Sonnet token, not at a twentieth. With the index's cost ratio between Sonnet 5.6 `low` and 5.5
`high` (about 0.28), an implementer run is **estimated** at about the same share of the window on Sonnet `low` as on Haiku `high`. So the implementer
moved. The factory's `light` row did not: 98.8 % of its first watches passed over 14 days, so there is little left to gain.

## The Hermes brain on Sonnet 5.6 `low` (2026-12-22)

Hermes is the one lane where the price is worth paying: a person waits on it, and the whole lane cost $3 a month. Seven cases through the
live Hermes gateway, one run per arm (table: hermes-agent `docs/model-context-reasoning.md`): Sonnet `low` took a third less model time (104 s
against 157 s), 28 calls against 34 and half the output tokens. Every closing block was valid on both. Haiku broke the dry-run instruction once
and opened a real issue; Sonnet never did. Sonnet cost about 17 times as much on these cases, so the expected bill is $35 to $50 a month.

Re-open when the Hermes lane passes $60 in 30 days, or when it starts draining the credit pools agw shares.

## What moves by itself and what does not

- The daily refresh adds a new model to the catalog, pulls its scores and marks the old one superseded, and pushes a release alert.
- `opus` and `sonnet` in Claude Code follow the newest model with the client's version.
- **The routes do not move.** A pick is a change to `agw routes`, by hand, and so are the price tables (usage-tracker
  `src/prices/aliases.ts`, iris `memo/pricing.ts`).
