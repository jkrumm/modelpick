import { describe, it, expect, vi, beforeEach } from "bun:test";
import { generateTts, pcmToWav } from "../server/audio/generate.js";

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetchMock);

vi.mock("node:fs/promises", () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
}));

function makeFetchResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
  isAudio = false,
): Response {
  const contentType = isAudio ? "audio/mpeg" : "application/json";
  const responseHeaders = new Headers({ "content-type": contentType, ...headers });
  return {
    status,
    headers: responseHeaders,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => new ArrayBuffer(512),
  } as unknown as Response;
}

beforeEach(() => {
  fetchMock.mockReset();
  process.env["IU_OPENAI_BASE_URL"] = "https://iu-test.example/openai/v1";
  process.env["IU_GEMINI_BASE_URL"] = "https://iu-test.example/gemini/v1beta";
  process.env["IU_API_KEY"] = "test-key";
});

// ── generateTts ────────────────────────────────────────────────────────────────

describe("generateTts", () => {
  it("POSTs to /audio/speech with correct JSON body", async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse(200, new ArrayBuffer(512), { "x-ms-region": "Sweden Central" }, true),
    );

    const result = await generateTts("tts-hd", "Hello world");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("tts-hd");
    expect(body.input).toBe("Hello world");
    expect(result.audioBuffer).toBeInstanceOf(ArrayBuffer);
  });

  it("captures EU residency from Sweden Central header", async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse(200, new ArrayBuffer(512), { "x-ms-region": "Sweden Central" }, true),
    );

    const result = await generateTts("tts", "Test");
    expect(result.residency).toBe("eu");
  });

  it("captures US residency from OpenAI vendor header", async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse(
        200,
        new ArrayBuffer(512),
        { "x-middleware-forwarded-server": "OpenAI Vendor Group Key" },
        true,
      ),
    );

    const result = await generateTts("gpt-4o-mini-tts", "Test");
    expect(result.residency).toBe("us");
  });

  it("throws on non-2xx status", async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse(400, { error: { message: "invalid voice" } }),
    );

    await expect(generateTts("bad-model", "test")).rejects.toThrow(
      "TTS generation failed: HTTP 400",
    );
  });

  it("includes numeric latency_ms in result", async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(200, new ArrayBuffer(512), {}, true));

    const result = await generateTts("tts", "Test");
    expect(result.latency_ms).toBeTypeOf("number");
    expect(result.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it("reports mp3 ext for OpenAI-route models", async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(200, new ArrayBuffer(512), {}, true));
    const result = await generateTts("tts-hd", "Test");
    expect(result.ext).toBe("mp3");
  });
});

// ── generateTts (Gemini native route) ───────────────────────────────────────────

describe("generateTts — Gemini", () => {
  const pcmBase64 = Buffer.from(new Uint8Array(64)).toString("base64");

  function geminiResponse(): Response {
    return makeFetchResponse(200, {
      candidates: [
        {
          content: {
            parts: [
              { inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: pcmBase64 } },
            ],
          },
        },
      ],
    });
  }

  it("routes to native :generateContent with an AUDIO response modality + style prompt", async () => {
    fetchMock.mockResolvedValueOnce(geminiResponse());

    const result = await generateTts("gemini-3.1-flash-tts-preview", "Guten Morgen.", {
      style: "Sprich ruhig",
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://iu-test.example/gemini/v1beta/models/gemini-3.1-flash-tts-preview:generateContent",
    );
    const body = JSON.parse(init.body as string);
    expect(body.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(body.contents[0].parts[0].text).toBe("Sprich ruhig: Guten Morgen.");
    expect(result.ext).toBe("wav");
  });

  it("returns a playable WAV (RIFF header) wrapping the PCM payload", async () => {
    fetchMock.mockResolvedValueOnce(geminiResponse());
    const result = await generateTts("gemini-3.1-flash-tts-preview", "hi");
    const header = Buffer.from(result.audioBuffer.slice(0, 4)).toString("ascii");
    expect(header).toBe("RIFF");
    expect(result.audioBuffer.byteLength).toBe(44 + 64); // header + PCM
  });

  it("uses the default voice when none is supplied", async () => {
    fetchMock.mockResolvedValueOnce(geminiResponse());
    await generateTts("gemini-3.1-flash-tts-preview", "hi");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe(
      "Charon",
    );
  });

  it("throws when Gemini returns no audio data", async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(200, { candidates: [] }));
    await expect(generateTts("gemini-3.1-flash-tts-preview", "hi")).rejects.toThrow(
      "no audio data",
    );
  });
});

// ── pcmToWav ─────────────────────────────────────────────────────────────────

describe("pcmToWav", () => {
  it("prepends a 44-byte RIFF/WAVE header with the right sample rate", () => {
    const pcm = new Uint8Array(100);
    const wav = pcmToWav(pcm, 24000, 1, 16);
    const view = new DataView(wav);
    expect(Buffer.from(wav.slice(0, 4)).toString("ascii")).toBe("RIFF");
    expect(Buffer.from(wav.slice(8, 12)).toString("ascii")).toBe("WAVE");
    expect(view.getUint32(24, true)).toBe(24000); // sample rate
    expect(view.getUint16(22, true)).toBe(1); // channels
    expect(wav.byteLength).toBe(44 + 100);
  });
});
