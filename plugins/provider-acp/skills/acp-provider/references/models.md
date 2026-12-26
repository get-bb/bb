# Models and reasoning levels

## How levels are discovered

Listing models reads only the levels the agent reports for its current model. It
never switches the model.

Selecting a model whose levels are unknown starts a separate discovery session,
with a five-second timeout. That session switches to the model, reads its
levels, and sets the starting model and other options back before it closes,
even after a failure. This protects agents that save every model change as their
default.

Request the same discovery without the picker:

```sh
bb provider models <provider-id> --selected-model <model-id> --json
```

The SDK call is `providers.models({ providerId, selectedModel })`. In the JSON:

- `reasoningDiscovery: "unknown"`: the levels haven't been discovered yet.
- `"known"` with an empty `supportedReasoningEfforts`: the model has no
  selectable levels. It may still reason.

## When no levels show

- While loading, after a failure, or after an unrecognized answer, bb shows no
  reasoning selector.
- A failed probe can be tried again after 30 seconds. A probe that the agent
  answered without levels is repeated only after a catalog refresh. Levels
  already found survive refreshes.
- Sending never waits for discovery. When the catalog doesn't list the thread's
  level, bb leaves it out and the agent keeps its own setting. Preferences set
  through the CLI or SDK stay stored.
- Refresh the catalog after changing the agent's default model.
- omp's proposed `_meta.thoughtLevels` extension isn't needed.

## Grok Build

Grok Build advertises all its models (Grok, Composer, Claude, GPT, Gemini, and
open models) with each one's levels and Fast option, so the picker shows every
level without switching models.

Sign in with `grok login`. Settings → Provider usage shows the plan limit and
pay-as-you-go spend from `grok usage`. Cursor CLI users switch with
`cursor-agent update --channel grok`, which points `cursor-agent`, `agent`, and
`grok` at Grok Build.
