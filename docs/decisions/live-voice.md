# Live voice model

## Current verdict

**`gpt-live-1.2` for voice calls** (30 December 2026). Making it live is the `audio.live` route in agw, not this repo.

## Why

Only GPT Live gives the iPhone a direct audio path (WebRTC through IU). The Gemini live models are WebSocket only or have no WebRTC there.

Picking GPT has a cost. It hands a task over with only the transcript, while Gemini names the task in a function call. It speaks a result after 1.2 s (Gemini 0.4 to 0.6 s) and stops when interrupted after 1.3 s (Gemini 0.1 to 0.2 s). Its list price is 0.05 USD a minute, 0.02 on standby (Gemini up to 0.023 USD).

## Figures

30 December 2026, one or two runs each, generated German speech, straight at IU.

| | gpt-live-1.2 | gemini-live-1 | gemini-4-live |
|-|-|-|-|
| first word after a question | 1.2 to 2.0 s | 1.1 to 1.2 s | 1.1 to 1.2 s |
| hands a task over after | 1.2 s | 1.3 s | 1.3 s |
| speaks a result after | 1.2 s | 0.4 s | 0.6 s |
| stops when interrupted, after | 1.3 s | 0.1 s | 0.2 s |
| names the task it hands over | no, only the transcript | yes, as a function call | yes |
| WebRTC through IU | yes | no, WebSocket only | no |
| list price a minute | 0.05 USD, 0.02 on standby | up to 0.023 USD | up to 0.023 USD |

Prices: developers.openai.com and ai.google.dev, read December 2026.

## When to look again

Look again when IU offers Gemini over WebRTC, or gpt-live is dropped.

## What the catalogue does

Speech-to-speech models have the modality `live`. `make probe` opens their socket through the gateway, sends the first message and closes at `session.started` or `setupComplete`; no audio is sent. It proves the route, never that the model is good. `gpt-realtime*` is not probed, because IU refuses its socket (HTTP 500).

Realtime transcription models stay `stt`. The Gemini ones are probed on the same Live socket. `gpt-live-transcribe`, `gpt-realtime-whisper` and the Voxtral realtime ids are stored `unknown`: they need a realtime transcription socket, which IU refuses (HTTP 500 on 1 January 2027), and `/live/sessions` rejects them.
