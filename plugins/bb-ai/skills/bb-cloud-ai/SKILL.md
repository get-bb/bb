---
name: bb-cloud-ai
description: "Checks, turns on or off, and troubleshoots bb cloud, the hosted service behind thread titles, commit messages, and voice input. Use when titles, generated commit messages, or the microphone are missing or fall back, when a daily limit is reached, or when the user asks what bb sends to getbb.app."
---

# bb cloud AI

bb cloud writes thread titles (branch names follow them) and commit messages and
transcribes voice input for a signed-in bb account, within a daily spend limit.

```sh
bb ai status [--json]   # account, on or off, ready or not, today's usage
bb ai usage [--json]    # spend against the limit, and when it resets (00:00 UTC)
bb ai off | on
```

Turn it on only when the user asks: it sends prompt text, diffs, and voice
recordings off the machine.

## When it isn't working

1. **Signed out**: `bb ai status` says not ready. Sign in with
   `bb account login`.
2. **Turned off**: it stays off across restarts and upgrades. Turning off the
   `bb-ai` plugin has the same effect.
3. **Limit used up**: not ready until the reset. All three tasks share one
   budget. Signing in to a different account clears the limit message.

While it is not ready, a task set to Automatic moves on to the next service. A
task set to `bb` falls back to the prompt text for titles and
`bb: automated commit` for commits, and the microphone hides unless another
voice service is ready.

## Choose the service for a task

```sh
bb settings ai-services set <thread-title|commit-message|voice> <bb|automatic|off>
bb settings ai-services test thread-title
```

`automatic` tries bb cloud first, then other compatible services ordered by
plugin ID and service ID.

## Transcribe a recording

`bb voice transcribe <file> [--type <mime>]` takes WebM, Ogg, MP4/M4A, MP3, WAV,
FLAC, and AAC up to 10 MB. It reads the format from the MIME type, then the file
extension, and refuses anything else without contacting getbb.app. Each model
gets 30 seconds before the next one is tried.

## What leaves the machine

While it is on, bb sends getbb.app a thread's first prompt (titles), the changed
files with a diff excerpt (commit messages), and recordings with a vocabulary
hint (voice). getbb.app forwards them to OpenRouter providers with zero data
retention. It stores daily usage totals and, for 30 days, request metadata such
as time, model, token counts, and cost. It never stores prompts, recordings, or
replies.
