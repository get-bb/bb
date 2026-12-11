# Voice Transcription Quality Runbook

Use this after changing voice input: the transcription model order in
`apps/ai-gateway/wrangler.jsonc`, `buildTranscribeRequest`, the recorder's audio
format, or the prompt/hint sent from the composer. It also applies when a user
reports that voice input drops or mangles part of what they said.

## Scope

Voice input is one recording in, one transcript out. The failure that motivated
this runbook is language-specific: Korean-only and English-only recordings
transcribe cleanly, but a recording that switches between Korean and English
loses the minority language. The same clip can fail on one attempt and pass on
the next, so a single manual try is not evidence.

`scripts/voice-eval` measures this. It runs committed clips through every
registered voice service, repeats each clip, and scores the worst run.

## Reproduce

```sh
node scripts/voice-eval/run.mjs --self-test
node scripts/voice-eval/run.mjs --service bb --service codex --repeat 10
```

The report has one row per service. The gate fails when any clip exceeds 15%
Hangul CER, exceeds 35% Latin WER, or drops a reference sentence in any run.
Dropped segments are the first thing to read; the error rates explain the rest.

To measure a real recording, keep it out of the repository, point `--corpus` at
its directory, and pass a local manifest whose `segments` are the sentences as
spoken. See `scripts/voice-eval/README.md`.

## Baseline, 2026-12-11

`code-switching-plan.m4a`, ten runs per service. The clip alternates Korean and
English sentences and contains no proper nouns outside the English sentences.

| service                  | runs keeping both English sentences | worst Hangul CER | worst Latin WER |
| ------------------------ | ----------------------------------- | ---------------- | --------------- |
| bb cloud (`automatic`)   | 1 / 10                              | 27%              | 100%            |
| Codex (`gpt-transcribe`) | 10 / 10                             | 0%               | 10%             |

Both services transcribed the Korean-only and English-only clips without
dropping a sentence.

## What To Check When It Regresses

- `AI_TRANSCRIBE_MODELS` is tried in order and falls back on a refusal,
  timeout, or rate limit. The order is `microsoft/mai-transcribe-2`, then
  `microsoft/mai-transcribe-2.5`. Keep the list at two entries: each model gets
  30 seconds and `bb-ai` waits 65 seconds in total, so a third entry makes the
  client give up before the last model answers.
- MAI refuses WebM and some containers, so the fallback runs often for browser
  recordings. Confirm which model answered before blaming the first one.
- Whisper Large V3 Turbo decodes one language per request. It does not switch
  languages mid-recording, and it hallucinates Korean filler over English
  speech. It used to be the second entry, which is why mixed-language notes lost
  whole sentences. It is still a valid `AI_TRANSCRIBE_MODELS` value when cost
  matters more than mixed-language accuracy.
- `buildTranscribeRequest` sends the composer hint. OpenRouter forwards a
  canonical top-level `prompt` to OpenAI, Azure OpenAI, Groq, and Together;
  provider-specific options only apply to the provider that serves the request.
  Sending the hint as `provider.options.groq.prompt` reached only Groq.
- The recorder's MIME type decides the `format` sent to the gateway. Check the
  actual container before blaming the model.

## Limitations

- Fixtures are synthesized with macOS `say`, so voices and prosody are not a
  real speaker's. The harness is a regression gate, not an absolute quality
  score; confirm a fix against a real recording before shipping it.
- Sentence boundaries are language boundaries. Intra-sentence code-switching is
  not covered because a Korean TTS voice pronounces English phonetically and
  makes the reference text wrong.
- Results depend on provider routing and the daily bb cloud budget. Run enough
  repetitions to see variance, and expect a model fallback to change results
  between runs.
