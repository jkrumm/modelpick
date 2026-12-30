# Model-Choice Decision Records

**Start at [../GUIDELINES.md](../GUIDELINES.md)** for the settled patterns — this directory is
the evidence behind them, not the place to start reading. For exact per-model settings and the
gateway-leg map, go straight to [model-configs.md](./model-configs.md).

This directory captures the **rationale** behind the model choices across the personal AI
stack — the "why we picked X over Y," the bake-off verdicts, the residency constraints, and the
non-obvious lessons learned. Every record now opens with a **verdict block** stating its current
answer and whether it has been superseded, so it is safe to read from any point, not just top
to bottom.

The **operational wiring** (config files, ports, launchd plists, keychain commands, secret
references, deployment) lives in the `dotfiles` repo and is intentionally *not* duplicated here.
These records answer *why*; dotfiles answers *how*.

> ccbench was cut 2026-11-17 (owner decision, no own benchmarks); its records below are dated history.
>
> `STACK.md`, the deployment table and the recommender were removed on 2026-11-06; records below that mention them are dated history. The live config is `agw routes` (Argo `/models`).

## Philosophy

Every model choice is a three-way tradeoff between **capability**, **cost at the slot's real
operating point**, and **operational fitness**. None dominates universally.

- **Capability** — does the model actually do the job? Verdicts come from live bake-offs
  (dense-diagram reading, blind TTS listening tests, graded agent loops), not from spec sheets
  or vendor benchmarks. And *thinking is the capability lever*: an effort setting moves a model
  further than swapping it for a neighbour usually does.
- **Cost at the real operating point** — not the rate card. Prompt caching moves a turn's cost
  by an order of magnitude, so price the slot's real prefix and hit rate. One cache probe that
  read zero for `deepseek-v4.1-flash` put it at 14.9× Luna; its real sessions, 92–96% cached,
  came out ~2×.
- **Operational fitness** — which gateway leg serves it (Claude Code can only reach
  Anthropic-leg ids; OpenCode, as agent-gateway `dispatch` runs it, reaches the OpenAI leg), whether it starves under the slot's token budget,
  whether its thinking spend is predictable, whether it can hold a tool loop. This is where most
  picks are actually decided, and none of it appears on a leaderboard.

**Data residency is no longer a governing axis here.** It is recorded where a record's history
turned on it, and the live `capability_probe.residency` reading is still collected, but it is not
a per-slot gate and no longer flags anything on `/stack`.

Two cross-cutting principles:

- **The IU unified endpoint is the substrate.** A single OpenAI-compatible / Anthropic / Gemini /
  Replicate gateway fronts dozens of backends behind one key. Most model choices reduce to
  *picking the right alias on that endpoint* rather than integrating a new vendor.
- **Listed ≠ callable.** The catalog lists far more models than reliably serve real traffic.
  Every choice here is backed by a live completion that returned real output, not a `/models`
  listing.

## Records

Where the running config lives: the agent-workflows route table (`agw routes`, shown on Argo
`/models`) answers *which slot runs it today*; this repo does not hold it. One line per record
below — filename, the question it answers, its current verdict clause:

- [claude-5-6.md](./claude-5-6.md) — which seats moved to Sonnet 5.6 and Opus 5.6 → the Sonnet and Opus seats, mostly one
  effort step lower; the Hermes brain to Sonnet 5.6 `low`; Haiku 5.5 keeps the other cheap lanes on measured cost.
- [hermes-brain.md](./hermes-brain.md) — which model runs the Hermes personal-data brain →
  `claude-sonnet-5-6` at `low`; the record is mostly the history before it.
- [fast-model.md](./fast-model.md) — the `fast` category pick → `deepseek-v4.1-flash` (owner
  decision, 2026-09-13); the recommender still names `gpt-5.6-luna`.
- [claude-code-model.md](./claude-code-model.md) — which model drives Claude Code on the IU
  Anthropic route → `claude-sonnet-5` interactive, `claude-opus-5` EU-pinned (the
  `glm-5.3-flash` worker verdict is superseded; GLM retired 2026-09-23, workers per agent-gateway
  `GET /api/routing`).
- [coding-model.md](./coding-model.md) — stub, superseded by claude-code-model.md; kept for the
  DeepSeek Pro→Flash coding-index history.
- [vision-and-image.md](./vision-and-image.md) — diagram/screenshot reading + image generation →
  `gemini-3.5-flash` holds for reading, `gpt-image-2` for generation.
- [writing-model.md](./writing-model.md) — the `writing` category pick → `claude-opus-4-6`
- [agw-text-seats.md](./agw-text-seats.md) — agent-workflows' text seats: Claude tiers FAST/EASY/HARD/DECIDE measured on agw evals (Wave 6), cross-lab reviewers off Claude
  holds, explicitly under-evidenced for German.
- [audio-stack.md](./audio-stack.md) — cloud TTS → ElevenLabs via Replicate; STT is picked per use, see [STT per use (2026-12-09)](./audio-stack.md#stt-per-use-2026-12-09).
- [iu-vs-ai-studio.md](./iu-vs-ai-studio.md) — IU gateway vs a personal Google AI Studio key →
  stay on IU; AI Studio only as a control.
- [gemini-tool-calling-shapes.md](./gemini-tool-calling-shapes.md) — does the Hermes-brain
  verdict on Gemini transfer to other services → no, it inverts for single-shot forced-tool
  calls.
- [execution-modes.md](./execution-modes.md) — where agent work runs (inline / subagent / MCP /
  subprocess / research-gateway) → the rationale behind dotfiles' operational routing table.
- [agent-gateway-tiers.md](./agent-gateway-tiers.md) — agent-gateway's six routing tiers → CLASSIFY/AGENT/VISION
  scored (`coding`, `coding`, `vision`), JUDGE/PROSE/adversary structural; AGENT (`dispatch`)
  split off CLASSIFY on 2026-09-13.
- [podcast-writer.md](./podcast-writer.md) — which model writes/reviews/researches the podcast →
  role split, `claude-opus-4-6` as the sole voice owner, `deepseek-v4.1-flash` on every other
  structural role.
- [decision-model.md](./decision-model.md) — the `decision` category (typed-answer classifiers:
  Clef, Jev, PPLX Decider, Luna's Decisions API) → `clef-eu` for email-gateway's decision lane
  (owner decision, 2026-10-09); the graded bench ranks three other models above it on accuracy.
- [live-voice.md](./live-voice.md) — which model takes a voice call → `gpt-live-1.2`, the only one with WebRTC
  through IU.
- [model-configs.md](./model-configs.md) — the rollout reference: exact per-model settings,
  which gateway leg serves what, and the gateway-wide traps.
- [reasoning-effort.md](./reasoning-effort.md) — the two effort ladders and what they cost →
  closed as of the 2026-09-13 rollout: every slot now sets one deliberately.
