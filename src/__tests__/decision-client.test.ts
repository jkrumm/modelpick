import { describe, it, expect } from "bun:test";
import {
  buildDecisionRequest,
  routeFor,
  type DecisionQuestion,
} from "../server/iu/decision-client.js";

const QUESTIONS: Record<string, DecisionQuestion> = {
  kind: {
    type: "choice",
    instructions: "Classify.",
    criteria: { legit: "genuine", spam: "spam" },
  },
  spam: { type: "boolean", instructions: "Is it spam?" },
  urg: {
    type: "score",
    instructions: "Urgency",
    levels: [
      { label: "none", description: "x" },
      { label: "high", description: "z" },
    ],
  },
};

describe("routeFor", () => {
  it("sends Luna's decisions entry to /decisions under its chat model name", () => {
    expect(routeFor("gpt-6-luna:decisions")).toEqual({ wire: "decisions", apiModel: "gpt-6-luna" });
  });

  it("sends registered models and unknown ids to systemone under their own name", () => {
    expect(routeFor("clef-eu")).toEqual({
      wire: "systemone",
      apiModel: "clef-eu",
    });
    expect(routeFor("decision-1")).toEqual({
      wire: "systemone",
      apiModel: "decision-1",
    });
    expect(routeFor("something-new")).toEqual({
      wire: "systemone",
      apiModel: "something-new",
    });
  });
});

describe("buildDecisionRequest", () => {
  it("builds the systemone body on the decisions base with Bearer auth and no sampling params", () => {
    const req = buildDecisionRequest({
      modelId: "clef-eu",
      state: "plain text state",
      questions: QUESTIONS,
      apiKey: "k",
    });
    expect(req.base).toBe("systemone");
    expect(req.path).toBe("/systemone");
    expect(req.headers["authorization"]).toBe("Bearer k");
    expect(req.body).toEqual({
      model: "clef-eu",
      state: "plain text state",
      questions: {
        kind: {
          type: "choice",
          instructions: "Classify.",
          criteria: { legit: "genuine", spam: "spam" },
        },
        spam: { type: "noul", instructions: "Is it spam?" },
        urg: {
          type: "score",
          instructions: "Urgency",
          criteria: ["none: x", "high: z"],
        },
      },
    });
  });

  it("passes an object state through to systemone untouched", () => {
    const state = { from: "a@b.c", subject: "hi" };
    const req = buildDecisionRequest({
      modelId: "decision-1",
      state,
      questions: QUESTIONS,
      apiKey: "k",
    });
    expect((req.body as { state: unknown }).state).toEqual(state);
  });

  it("builds the Decisions API body with typed questions matched by name", () => {
    const req = buildDecisionRequest({
      modelId: "gpt-6-luna:decisions",
      state: "state string",
      questions: QUESTIONS,
      apiKey: "k",
    });
    expect(req.base).toBe("openai");
    expect(req.path).toBe("/decisions");
    expect(req.headers["authorization"]).toBe("Bearer k");
    expect(req.body).toEqual({
      model: "gpt-6-luna",
      input: "state string",
      questions: [
        {
          type: "choice",
          name: "kind",
          instructions: "Classify.",
          choices: [
            { value: "legit", description: "genuine" },
            { value: "spam", description: "spam" },
          ],
        },
        { type: "predicate", name: "spam", instructions: "Is it spam?" },
        {
          type: "score",
          name: "urg",
          instructions: "Urgency",
          levels: [
            { label: "none", description: "x" },
            { label: "high", description: "z" },
          ],
        },
      ],
    });
  });
});
