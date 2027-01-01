import type { Modality } from "../../db/schema.js";
import { isDecisionModel } from "../../db/decision-models.js";

/** Transcription models that take audio over a socket only; the batch route refuses them. */
export function isRealtimeTranscription(id: string): boolean {
  return /^gemini-.*transcribe-live|^gemini-transcribe-live|^gpt-live-transcribe|^gpt-realtime-whisper|^voxtral-.*realtime/.test(
    id.toLowerCase(),
  );
}

/** Voice models the capability list and the patterns below get wrong. `live` holds a spoken
 *  conversation over its own socket; the realtime models that only write down speech stay `stt`.
 *  Null = not one of them. */
export function voiceModality(id: string): "live" | "stt" | null {
  const s = id.toLowerCase();
  if (isRealtimeTranscription(s)) return "stt";
  if (/^gpt-live-|^gpt-realtime(-|$)|^gemini-(.*-)?live(-|$)/.test(s)) return "live";
  return null;
}

/** Classifies an IU model id into a catalog modality by id heuristics.
 *  Order matters: more specific audio/vision patterns win before the llm default. */
export function classifyModality(id: string): Modality {
  // First, and by exact id: decision models look like ordinary chat models to
  // every pattern below, and treating one as an llm is the bug — it is probed
  // with a plain "hi" it can only reject, and scored against chat leaderboards.
  if (isDecisionModel(id)) return "decision";
  const voice = voiceModality(id);
  if (voice) return voice;
  const s = id.toLowerCase();
  if (/embedding|embed|ada-002/.test(s)) return "embedding";
  if (/transcribe|whisper|(^|[-/])stt(-|$)/.test(s)) return "stt";
  if (/(^|[-/])tts(-|$)|text-to-speech|-audio|voice/.test(s)) {
    return "tts";
  }
  if (/dall-e|dalle|gpt-image|[-/]image|imagen|stable-diffusion|sdxl|flux|ocr/.test(s)) {
    return "image";
  }
  return "llm";
}

/** Maps an IU model id to a canonical provider key (aligned with chart series colors). */
export function deriveProvider(id: string): string {
  const s = id.toLowerCase();
  if (/^claude|anthropic/.test(s)) return "anthropic";
  if (/^(gpt|o1|o3|o4|chatgpt|dall-e|text-embedding|tts|whisper|omni-moderation)/.test(s)) {
    return "openai";
  }
  if (/^gemini|google/.test(s)) return "google";
  // nano-banana is Google's internal codename for its image model line.
  if (s.startsWith("nano-banana")) return "google";
  if (/^llama|meta/.test(s)) return "meta";
  if (/^qwen|qwq/.test(s)) return "qwen";
  if (/deepseek/.test(s)) return "deepseek";
  if (s.startsWith("phi")) return "microsoft";
  if (/^cohere|command-r/.test(s)) return "cohere";
  if (s.startsWith("jamba")) return "ai21";
  if (
    /^mistral|mixtral|dolphin|^codestral|^devstral|^ministral|^magistral|^pixtral|^voxtral/.test(s)
  ) {
    return "mistral";
  }
  if (s.startsWith("iu-")) return "iu";
  if (s.startsWith("glm")) return "zhipu";
  if (s.startsWith("kimi")) return "moonshot";
  // Also catches HF-style "MiniMaxAI/..." ids, which would otherwise split into "minimaxai".
  if (s.startsWith("minimax")) return "minimax";
  if (s.startsWith("mimo")) return "xiaomi";
  if (/^nvidia|nemotron/.test(s)) return "nvidia";
  if (s.startsWith("hermes-4")) return "nousresearch";
  // Hy3 is Tencent's Hunyuan model line.
  if (s.startsWith("hy3")) return "tencent";
  if (s.startsWith("sonar") || s.startsWith("pplx-")) return "perplexity";
  if (s.startsWith("clef")) return "cloudflare";
  // Not a guess: `premium-4.1` answers with `x-middleware-forwarded-model: gpt-4.1`
  // off the West Europe OAI server. It is IU's own alias, not a third-party model.
  if (s === "premium-4.1") return "openai";
  const seg = id.includes("/") ? id.split("/")[0] : "";
  return seg ? seg.toLowerCase() : "other";
}

/** A trailing release stamp (`-2024-11-20`, `-20250929`, `-2512`), shown in parentheses so dated
 *  snapshots stay distinguishable from their alias. */
const DATE_SUFFIX = /[-_]((?:19|20)\d{2}-\d{2}-\d{2}|(?:19|20)\d{6}|2\d(?:0[1-9]|1[0-2]))$/;

/** Builds a readable display name from a raw model id. */
export function prettifyName(id: string): string {
  const base = id.includes("/") ? id.split("/").slice(1).join("/") : id;
  const stamp = DATE_SUFFIX.exec(base)?.[1];
  const name = (stamp ? base.slice(0, -stamp.length - 1) : base)
    // `opus-5-5` / `sonnet-4-5` are versions, not two numbers.
    .replace(/(?<![\d.])(\d{1,2})[-_](\d)(?![\d.])/g, "$1.$2")
    .replace(/[-_]+/g, " ")
    .replace(/\bgpt\b/gi, "GPT")
    .replace(/\bllm\b/gi, "LLM")
    .replace(/\btts\b/gi, "TTS")
    .replace(/\bhd\b/gi, "HD")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return stamp ? `${name} (${stamp})` : name;
}
