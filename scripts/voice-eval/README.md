# Voice transcription eval

A repeatable check for how well bb's voice input transcribes Korean, English,
and recordings that switch between them mid-thought. It exists because a single
transcription is not evidence: the same clip can come back clean once and lose
half its sentences the next time. The harness runs every clip several times and
scores the worst run, so an intermittent regression cannot hide behind a lucky
sample.

```
node scripts/voice-eval/run.mjs --self-test
node scripts/voice-eval/run.mjs --service bb --service codex
```

`run.mjs` switches the `voice` AI task to each service, transcribes every clip,
restores the previous selection, and prints a Markdown report. It exits non-zero
when a clip fails the gate. The JSON report goes to `scripts/voice-eval/.cache/`
unless `--out` is given.

## Requirements

- A signed-in bb with a voice service that is ready (`bb settings ai-services show`).
- macOS with the `Yuna` and `Samantha` system voices to rebuild the fixtures.
  Running the committed fixtures does not need macOS.
- This calls paid AI services. Each clip runs once per `--repeat` per service,
  so the default `--repeat 3` sends 12 requests per service. Do not wire it into
  CI; run it when changing a transcription model, prompt, or recorder format.

## Options

| flag                | meaning                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `--service <id>`    | Service to measure. Repeat for several. Defaults to the current `voice` selection.         |
| `--repeat <n>`      | Runs per clip. Default `3`. Error rates use the worst run and dropped segments are summed. |
| `--corpus <dir>`    | Audio directory. Defaults to `scripts/voice-eval/fixtures`.                                |
| `--manifest <path>` | Clip manifest. Defaults to `scripts/voice-eval/manifest.json`.                             |
| `--out <path>`      | Where to write the JSON report.                                                            |
| `--json`            | Print the JSON report instead of Markdown.                                                 |
| `--self-test`       | Score built-in cases and exit; no network, no audio.                                       |

## Metrics

- **hangul CER**: character error rate over Hangul syllables only, so spacing
  and punctuation changes do not count.
- **latin WER**: word error rate over Latin words only.
- **segment recall**: for each reference sentence, the LCS of the normalized
  sentence against the transcript divided by its length. It falls when a
  sentence is paraphrased or missing.
- **dropped segments**: reference sentences with segment recall below 0.5. This
  is the metric that catches the failure this harness was built for: a model
  that decodes the whole recording as one language and silently discards the
  sentences in the other one.
- **term recall**: technical terms from the manifest that appear in the
  transcript. Reported, not gated, because proper nouns vary between models.

The gate checks every clip: hangul CER ≤ 15%, latin WER ≤ 35%, and no dropped
segments in any run. Because error rates use the worst run, one bad run in three
still fails.

## Corpus

`fixtures/*.m4a` are committed so the corpus is identical on every machine. Each
clip is built from the sentences in `manifest.json` with macOS `say`, alternating
the Korean `Yuna` voice and the English `Samantha` voice, then encoded to AAC.
The reference transcript is the manifest text itself, so no human transcription
is involved.

Rebuild after editing a sentence:

```
node scripts/voice-eval/build-corpus.mjs --force
```

Sentence boundaries are language boundaries. That covers the reported failure
(whole English sentences lost inside Korean speech) but not intra-sentence
switching, where a Korean voice would pronounce English words phonetically and
make the reference wrong.

### Measuring your own recordings

Keep private audio out of the repository. Point `--corpus` at a local directory
and pass a local manifest with `file`, `mime`, and `segments`:

```json
{
  "terms": [],
  "thresholds": { "hangulCer": 0.15, "latinWer": 0.35 },
  "clips": [
    {
      "id": "handoff",
      "file": "handoff.m4a",
      "segments": [
        { "lang": "ko", "text": "첫 번째 문장" },
        { "lang": "en", "text": "Second sentence" }
      ]
    }
  ]
}
```

`manifest.local.json` is gitignored. Write each reference sentence exactly as
spoken; the score compares against that text, not against another model.

## Baseline (2026-12-11)

`--repeat 10` on `code-switching-plan.m4a`:

| service                  | runs keeping both English sentences |
| ------------------------ | ----------------------------------- |
| bb cloud                 | 1 / 10                              |
| Codex (`gpt-transcribe`) | 10 / 10                             |

The Korean-only and English-only clips pass on both services. The failure is
specific to switching languages inside one recording: at the time of this
baseline, bb cloud fell back from MAI-Transcribe 2 to Whisper Large V3 Turbo,
which decodes one language per request. See
`qa/voice-transcription-quality.md`.
