import { classifyProbe } from "./classify.js";
import { isRealtimeTranscription } from "./discover.js";
import { IU_UPSTREAM_HEADER } from "./client.js";
import type { ProbeStatus } from "../../db/schema.js";

// A live model or a realtime transcription model has no HTTP route that says "it works": its
// session is a socket. The probe opens it, sends the session's first message and closes on the provider's "ready" answer.
// No audio is ever sent.

const GEMINI_SOCKET_PATH = "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

export interface LiveProbeOutcome {
  probe_status: ProbeStatus;
  error: string | null;
}

interface LiveProtocol {
  url: string;
  first: unknown;
  /** True when the frame says the session is up. */
  ready: (frame: Record<string, unknown>) => boolean;
  /** Sent before closing, to end a billed session at once. */
  goodbye?: unknown;
}

const socketUrl = (base: string, path: string): string => `${base.replace(/^http/, "ws").replace(/\/+$/, "")}${path}`;

function protocolFor(modelId: string): LiveProtocol | null {
  if (modelId.startsWith("gpt-live-")) {
    return {
      url: socketUrl(process.env["IU_OPENAI_BASE_URL"] ?? "", "/live/sessions"),
      first: {
        type: "session.start",
        session: { model: modelId, delegation: { type: "client" }, audio: { format: { type: "audio/pcm", rate: 24_000 } } },
      },
      ready: (frame) => frame["type"] === "session.started",
      goodbye: { type: "session.close" },
    };
  }
  if (modelId.startsWith("gemini-")) {
    // The socket sits beside the `/v1beta` REST routes, not under them.
    const base = (process.env["IU_GEMINI_BASE_URL"] ?? "").replace(/\/v1beta\/?$/, "");
    return {
      url: socketUrl(base, GEMINI_SOCKET_PATH),
      first: {
        setup: {
          model: `models/${modelId}`,
          generationConfig: {
            // A transcription model writes down what it hears.
            responseModalities: [isRealtimeTranscription(modelId) ? "TEXT" : "AUDIO"],
            // The thinking variant closes a setup that names no level.
            ...(modelId.includes("extended-thinking") ? { thinkingConfig: { thinkingLevel: "low" } } : {}),
          },
        },
      },
      ready: (frame) => "setupComplete" in frame,
    };
  }
  return null;
}

/** A handshake answered with a status instead of 101. */
function refused(status: number, message: string): LiveProbeOutcome {
  const probe_status: ProbeStatus =
    status === 404 ? "not_routed" : status === 429 ? "throttled" : status === 400 ? "bad_request" : "backend_error";
  return { probe_status, error: `socket refused with HTTP ${status}: ${message}`.slice(0, 240) };
}

function frameText(data: unknown): string {
  return typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer);
}

export async function probeLive({ modelId, timeoutMs }: { modelId: string; timeoutMs: number }): Promise<LiveProbeOutcome> {
  // Of the transcription models only Gemini's have a socket IU serves.
  if (isRealtimeTranscription(modelId) && !modelId.startsWith("gemini-")) {
    return {
      probe_status: "unknown",
      error: "not probed: realtime transcription socket only, which IU refuses (HTTP 500)",
    };
  }
  if (modelId.startsWith("gpt-realtime")) {
    return { probe_status: "unknown", error: "not probed: IU refuses the Realtime socket (HTTP 500)" };
  }
  const protocol = protocolFor(modelId);
  if (!protocol) return { probe_status: "unknown", error: "no live probe for this id" };

  return new Promise((resolve) => {
    // Bun's WebSocket takes handshake headers as an init option.
    const socket = new WebSocket(protocol.url, {
      headers: { Authorization: `Bearer ${process.env["IU_API_KEY"] ?? ""}`, ...IU_UPSTREAM_HEADER },
    } as never);
    socket.binaryType = "arraybuffer";
    let done = false;
    const finish = (outcome: LiveProbeOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.close();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ probe_status: "timeout", error: "probe timed out" }), timeoutMs);

    socket.addEventListener("open", () => socket.send(JSON.stringify(protocol.first)));
    socket.addEventListener("message", (event) => {
      const text = frameText(event.data);
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (protocol.ready(frame)) {
        if (protocol.goodbye) socket.send(JSON.stringify(protocol.goodbye));
        const note = isRealtimeTranscription(modelId) ? "reachable over the Gemini Live socket only" : null;
        finish({ probe_status: "available", error: note });
      } else if (frame["type"] === "error" || "error" in frame) {
        const { status: probe_status, error } = classifyProbe({ status: 400, body: text });
        finish({ probe_status, error });
      }
    });
    socket.addEventListener("error", (event) => {
      const message = (event as ErrorEvent).message || "socket error";
      const status = /status code: (\d{3})/.exec(message)?.[1];
      // Without a status the close event that follows says why.
      if (status) finish(refused(Number(status), message));
    });
    socket.addEventListener("close", (event) => {
      const said = `socket closed before the session started: ${event.code} ${event.reason}`.trim();
      const { status: probe_status, error } = classifyProbe({ status: 500, body: said });
      finish({ probe_status, error });
    });
  });
}
