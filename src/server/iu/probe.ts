import { sql } from "drizzle-orm";
import {
  IU_UPSTREAM_HEADER,
  dialectForProvider,
  gatewayChat,
  parseResidency,
  rawFetch,
} from "./client.js";
import { classifyProbe, isAccessible } from "./classify.js";
import { probeReplicate } from "./replicate.js";
import { probeLive } from "./live-probe.js";
import { isRealtimeTranscription } from "./discover.js";
import { buildDecisionRequest, type DecisionQuestion } from "./decision-client.js";
import { DECISION_CATALOG } from "../../db/decision-models.js";
import type { Modality, ProbeStatus, Residency, Transport } from "../../db/schema.js";

export interface ProbeResult {
  model_id: string;
  modality: Modality;
  accessible: boolean;
  probe_status: ProbeStatus;
  error: string | null;
  latency_ms: number | null;
  residency: Residency;
}

// Working calls on the native gateway take up to ~25s (Claude via Vertex); the
// old 12s cap killed them as false negatives. Give real responses room.
const PROBE_TIMEOUT_MS = 30_000;

const openaiBase = (): string => process.env["IU_OPENAI_BASE_URL"] ?? "";
const decisionsBase = (): string => process.env["IU_DECISIONS_BASE_URL"] ?? "";
const geminiBase = (): string => process.env["IU_GEMINI_BASE_URL"] ?? "";

/** The smallest valid decision request: one yes/no question. A decision model
 *  rejects a plain chat prompt, so "hi" says nothing about whether it is
 *  reachable. */
const DECISION_PROBE_QUESTIONS: Record<string, DecisionQuestion> = {
  greeting: { type: "boolean", instructions: "Is this text a greeting?" },
};

/** Synthesizes a short spoken clip via a known-good tts alias, reused as the STT
 *  probe fixture. A silent frame yields false negatives — STT needs real audio. */
async function generateReferenceAudio(): Promise<Blob | null> {
  const key = process.env["IU_API_KEY"] ?? "";
  for (const model of ["tts", "tts-hd", "gpt-4o-mini-tts"]) {
    try {
      const resp = await fetch(`${openaiBase()}/audio/speech`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
          ...IU_UPSTREAM_HEADER,
        },
        body: JSON.stringify({
          model,
          input: "The quick brown fox jumps over the lazy dog.",
          voice: "alloy",
        }),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (resp.status >= 200 && resp.status < 300) {
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > 1000) return new Blob([buf], { type: "audio/mpeg" });
      }
    } catch {
      // try next tts alias
    }
  }
  return null;
}

export interface ProbeOptions {
  model_id: string;
  modality: Modality;
  provider: string;
  // Optional so existing IU-native callers/tests are unaffected; runProbe always
  // threads the catalog row's real transport through.
  transport?: Transport;
  audioFixture?: Blob | null;
  audioDataUri?: string | null;
  /** Tests shorten the wait for a socket that never answers. */
  timeoutMs?: number;
}

export async function probeModel(opts: ProbeOptions): Promise<ProbeResult> {
  const { model_id, modality, provider, transport = "iu", timeoutMs = PROBE_TIMEOUT_MS } = opts;
  const start = Date.now();

  if (modality === "live" || (modality === "stt" && isRealtimeTranscription(model_id))) {
    const { probe_status, error } = await probeLive({ modelId: model_id, timeoutMs });
    return {
      model_id,
      modality,
      accessible: isAccessible(probe_status),
      probe_status,
      error,
      latency_ms: Date.now() - start,
      // The socket handshake's headers are not readable, so no region.
      residency: "unknown",
    };
  }

  const signal = AbortSignal.timeout(timeoutMs);

  let status: number | "timeout";
  let body: string;
  let headers: Headers | null;

  if (transport === "replicate") {
    // Replicate's route only serves speech models; stt additionally needs a
    // real audio fixture as a data URI (the gateway takes a URL, not multipart).
    if (modality === "stt" && !opts.audioDataUri) {
      return {
        model_id,
        modality,
        accessible: false,
        probe_status: "unknown",
        error: "no audio fixture available for STT probe",
        latency_ms: null,
        residency: "unknown",
      };
    }
    const r = await probeReplicate({ model_id, modality, audioDataUri: opts.audioDataUri ?? null });
    status = r.status;
    body = r.body;
    // The gateway's Replicate route returns no region header — residency stays
    // unknown, so there's no headers object to parse.
    headers = null;
  } else if (modality === "decision") {
    const request = buildDecisionRequest({
      modelId: model_id,
      state: "hi",
      questions: DECISION_PROBE_QUESTIONS,
      apiKey: process.env["IU_API_KEY"] ?? "",
    });
    const base = request.base === "systemone" ? decisionsBase() : openaiBase();
    const r = await rawFetch(`${base.replace(/\/+$/, "")}${request.path}`, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal,
    });
    ({ status, body, headers } = r);
  } else if (modality === "llm") {
    const r = await gatewayChat({ model: model_id, provider, prompt: "hi", maxTokens: 4, signal });
    ({ status, body, headers } = r);
  } else if (modality === "embedding") {
    const r = await rawFetch(`${openaiBase()}/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: model_id, input: "hi" }),
      signal,
    });
    ({ status, body, headers } = r);
  } else if (modality === "tts") {
    // Gemini TTS isn't served on the OpenAI-compat /audio/speech route — it only
    // answers on the native generateContent endpoint with an AUDIO response
    // modality. Everything else (OpenAI, Mistral voxtral) uses /audio/speech.
    if (dialectForProvider(provider) === "gemini") {
      const r = await rawFetch(`${geminiBase()}/models/${model_id}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "hi" }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
          },
        }),
        signal,
      });
      ({ status, body, headers } = r);
    } else {
      const r = await rawFetch(`${openaiBase()}/audio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: model_id, input: "hi", voice: "alloy" }),
        signal,
      });
      ({ status, body, headers } = r);
    }
  } else {
    // stt — multipart with REAL audio (filename .mp3; middleware sniffs extension)
    if (!opts.audioFixture) {
      return {
        model_id,
        modality,
        accessible: false,
        probe_status: "unknown",
        error: "no audio fixture available for STT probe",
        latency_ms: null,
        residency: "unknown",
      };
    }
    const form = new FormData();
    form.append("model", model_id);
    form.append("file", opts.audioFixture, "audio.mp3");
    const r = await rawFetch(`${openaiBase()}/audio/transcriptions`, {
      method: "POST",
      body: form,
      signal,
    });
    ({ status, body, headers } = r);
  }

  const latency_ms = Date.now() - start;
  const { status: probe_status, error } = classifyProbe({ status, body });
  const residency = headers ? parseResidency(headers) : "unknown";

  return {
    model_id,
    modality,
    accessible: isAccessible(probe_status),
    probe_status,
    error,
    latency_ms,
    residency,
  };
}

/** A realtime transcription model is probed on its socket, which takes no audio. */
const needsReferenceAudio = (row: { model_id: string; modality: Modality }): boolean =>
  row.modality === "stt" && !isRealtimeTranscription(row.model_id);

/** The catalog rows this run calls. Image models are catalog-only: a real generation costs
 *  money. Without reference audio no speech-to-text model can be tested, and a row stored
 *  anyway would read as "inaccessible", so they keep their last real probe instead. */
export function selectProbeTargets<Row extends { model_id: string; modality: Modality }>({
  catalog,
  hasReferenceAudio,
}: {
  catalog: Row[];
  hasReferenceAudio: boolean;
}): Row[] {
  return catalog.filter(
    (c) => c.modality !== "image" && (!needsReferenceAudio(c) || hasReferenceAudio),
  );
}

// How many models to probe in parallel. The gateway tolerates this comfortably
// and it keeps a full-catalog probe to a few minutes instead of ~hour.
const PROBE_CONCURRENCY = 8;

/** Runs `worker` over `items` with a fixed concurrency cap, preserving order. */
async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from({ length: items.length }) as R[];
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

export async function runProbe(): Promise<ProbeResult[]> {
  // Lazy imports keep probeModel() testable without a live DB connection
  const [{ db }, { capabilityProbe, models }] = await Promise.all([
    import("../../db/index.js"),
    import("../../db/schema.js"),
  ]);

  // The rows come from the catalog sync (catalog-sync.ts); the probe adds and removes none.
  // Only the registered decision models are pinned here: older rows carry them as chat
  // models, and the Luna decisions route is in no listing at all.
  await db
    .insert(models)
    .values(DECISION_CATALOG)
    .onConflictDoUpdate({
      target: models.id,
      set: {
        provider: sql`excluded.provider`,
        family: sql`excluded.family`,
        modality: sql`excluded.modality`,
        display_name: sql`excluded.display_name`,
      },
    });

  const catalog = await db
    .select({
      model_id: models.id,
      modality: models.modality,
      provider: models.provider,
      transport: models.transport,
    })
    .from(models);

  // Image models are recorded as listed without a live probe (see selectProbeTargets).
  const imageOnly: ProbeResult[] = catalog
    .filter((c) => c.modality === "image")
    .map((c) => ({
      model_id: c.model_id,
      modality: c.modality,
      accessible: true,
      probe_status: "available" as ProbeStatus,
      error: "listed (image generation not probed)",
      latency_ms: null,
      residency: "unknown" as Residency,
    }));

  // One reference audio clip for the whole run, reused across STT probes.
  const audioFixture = catalog.some((c) => c.modality === "stt")
    ? await generateReferenceAudio()
    : null;
  const toProbe = selectProbeTargets({ catalog, hasReferenceAudio: audioFixture !== null });
  const skippedStt = audioFixture ? 0 : catalog.filter(needsReferenceAudio).length;
  if (skippedStt > 0) {
    console.warn(`[probe] no reference audio: ${skippedStt} speech-to-text models left out of this run`);
  }
  // Replicate's route takes a URL or a data URI for audio input, not multipart —
  // and Replicate's own hosted URLs expire within minutes, so a data URI is the
  // only stable fixture. Converted once and reused across Replicate STT probes.
  const audioDataUri =
    audioFixture && catalog.some((c) => c.modality === "stt" && c.transport === "replicate")
      ? `data:audio/mpeg;base64,${Buffer.from(await audioFixture.arrayBuffer()).toString("base64")}`
      : null;

  const probed = await mapPool(
    toProbe,
    PROBE_CONCURRENCY,
    ({ model_id, modality, provider, transport }) =>
      probeModel({ model_id, modality, provider, transport, audioFixture, audioDataUri }),
  );

  const results = [...probed, ...imageOnly];

  if (results.length > 0) {
    await db.insert(capabilityProbe).values(
      results.map((r) => ({
        model_id: r.model_id,
        accessible: r.accessible,
        probe_status: r.probe_status,
        error: r.error,
        latency_ms: r.latency_ms,
        residency: r.residency,
      })),
    );
  }

  return results;
}
