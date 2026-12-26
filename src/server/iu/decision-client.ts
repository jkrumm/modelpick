import { decisionSpec, type DecisionWire } from "../../db/decision-models.js";

/**
 * Request builder for IU's two decision wires, behind one neutral question shape. The probe
 * (probe.ts) sends the request itself, so nothing here does I/O or parses an answer.
 *
 *  - `systemone`: `POST {IU_DECISIONS_BASE_URL}/systemone` (Jev's native format,
 *    adopted by Clef and Decision-1), Bearer auth, body `{ model, state,
 *    questions }` where `state` is a string or a JSON object as given.
 *    Clef family, Decision-1, PPLX Decider, Jev.
 *  - `decisions`: `POST {IU_OPENAI_BASE_URL}/decisions` (OpenAI's Decisions API). GPT-6 Luna.
 *
 * Neither wire takes sampling parameters. Response envelopes verified live 2026-10-13:
 * docs/decisions/model-configs.md.
 */

// ── neutral question shape ─────────────────────────────────────────

export type DecisionQuestion =
  | {
      /** Yes/no. `noul` on the systemone wire, `predicate` on the decisions wire. */
      type: "boolean";
      instructions: string;
      criteria?: { true: string; false: string };
    }
  | {
      type: "choice";
      instructions: string;
      /** option value -> description */
      criteria: Record<string, string>;
    }
  | {
      type: "score";
      instructions: string;
      /** Low to high; the answer is a fractional index into this list. */
      levels: Array<{ label: string; description: string }>;
    };

export type DecisionState = string | Record<string, unknown> | unknown[];

// ── routing ──────────────────────────────────────────────────────────────────

export interface DecisionRoute {
  wire: DecisionWire;
  /** The model name to put on the wire. */
  apiModel: string;
}

/** Unknown ids default to the systemone wire — the generic decision shape. */
export function routeFor(modelId: string): DecisionRoute {
  const spec = decisionSpec(modelId);
  return { wire: spec?.wire ?? "systemone", apiModel: spec?.apiModel ?? modelId };
}

// ── request building ─────────────────────────────────────────────────────────

export interface DecisionRequest {
  /** Which configured base URL the path hangs off. */
  base: "openai" | "systemone";
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

function stateText(state: DecisionState): string {
  return typeof state === "string" ? state : JSON.stringify(state);
}

function toSystemoneQuestion(question: DecisionQuestion): unknown {
  if (question.type === "boolean") {
    return {
      type: "noul",
      instructions: question.instructions,
      ...(question.criteria && { criteria: question.criteria }),
    };
  }
  if (question.type === "choice") {
    return { type: "choice", instructions: question.instructions, criteria: question.criteria };
  }
  return {
    type: "score",
    instructions: question.instructions,
    criteria: question.levels.map((l) => `${l.label}: ${l.description}`),
  };
}

function toDecisionsWire(name: string, question: DecisionQuestion): unknown {
  if (question.type === "boolean") {
    return { type: "predicate", name, instructions: question.instructions };
  }
  if (question.type === "choice") {
    return {
      type: "choice",
      name,
      instructions: question.instructions,
      choices: Object.entries(question.criteria).map(([value, description]) => ({
        value,
        description,
      })),
    };
  }
  return {
    type: "score",
    name,
    instructions: question.instructions,
    levels: question.levels,
  };
}

export function buildDecisionRequest(input: {
  modelId: string;
  state: DecisionState;
  questions: Record<string, DecisionQuestion>;
  apiKey: string;
}): DecisionRequest {
  const { modelId, state, questions, apiKey } = input;
  const route = routeFor(modelId);
  if (route.wire === "decisions") {
    return {
      base: "openai",
      path: "/decisions",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: {
        model: route.apiModel,
        input: stateText(state),
        questions: Object.entries(questions).map(([name, q]) => toDecisionsWire(name, q)),
      },
    };
  }
  return {
    base: "systemone",
    path: "/systemone",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: {
      model: route.apiModel,
      state,
      questions: Object.fromEntries(
        Object.entries(questions).map(([name, q]) => [name, toSystemoneQuestion(q)]),
      ),
    },
  };
}
