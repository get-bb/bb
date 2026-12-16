# AI services: caller audit

BB-209 tests whether choosing an implementation actually changes bb, not
just a plugin's view of it. There are **two choices**, at different levels:

- One server provider owns `ai-services`. Only reviewed built-ins may supply
  it. The service graph must never try a second provider after a call fails.
- Many plugins contribute models. A task selection of `automatic` tries ready,
  compatible contributions in rank order within that one provider, including
  the existing fallback after a failed or empty reply. An explicit selection
  pins both plugin ID and service ID. A missing explicit selection does not
  fall back. `off` must not start any model.

## Paths to verify

Source paths below are relative to the repository root. Search both the
entry points and the lower-level names: the CLI is not the only client,
and generated titles are not initiated by the AI settings route.

| Caller                  | Path to selection or execution                                                                                                                                                         | Behavior that must survive                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App settings            | `apps/app/src/hooks/queries/system-settings-queries.ts` and `components/settings/AiServicesSettingsSection.tsx` → `sdk.system.aiServices`, `setAiServiceSelection` and `testAiService` | Show rank, status and the saved selection. Update the cached view. A test uses the same selected model as a real task.                                                              |
| CLI and SDK             | `apps/cli/src/commands/settings.ts` (`bb settings ai-services show/set/test`), `voice.ts` (`bb voice transcribe`) → `packages/sdk/src/areas/system.ts`                                 | Keep the same request shapes, cancellation and errors. The MCP policy allowlists the read command, not a separate implementation.                                                   |
| Server settings         | `apps/server/src/routes/system.ts` → `services/ai/ai-services-view.ts` and `ai-routing.ts`                                                                                             | Validate model identity and task support before persisting. Notify `config-changed`. Preserve sample prompts, sanitization and failure envelopes.                                   |
| Voice                   | App `components/promptbox/VoiceInputTextarea.tsx` and `usePromptVoice.ts` → `lib/api.ts`, mobile development probe or SDK → system multipart route → `voice-transcription.ts`          | The system config microphone flag is a synchronous cached readiness read. Validate file size, trim the hint, link request cancellation, and map outcomes to HTTP errors.            |
| Title jobs              | `services/threads/thread-metadata-inference.ts` → `title-generation.ts`; manual regeneration from `routes/threads/actions.ts`                                                          | Keep prompt selection and sanitation, cancellation, the guard against overwriting a title and provider rename outside inference.                                                    |
| Commit messages         | `routes/environments.ts` → `services/ai/commit-message.ts`                                                                                                                             | Keep the diff prompt, length cap and existing fallback subject. Never duplicate the commit.                                                                                         |
| V1 and preview          | `bb.sdk.system` and `packages/plugin-sdk/src/internal/next-system.ts` via `@bb/aiServices` → product SDK routes                                                                        | Preserve old grants, test samples and voice behavior. No new model callbacks or provider-selection controls on either ABI.                                                          |
| Injected server readers | `@get-bb/plugin/ai-services` → `ctx.aiServices`                                                                                                                                        | Explicit injection. No registration objects in replies. Abort on retirement; reject draft writes and inference.                                                                     |
| Model contributions     | `plugins/bb-ai/src/server.ts`, `plugins/bb-harness/server.ts` and `plugins/provider-codex/src/ai-service.ts` → `plugin-api.ts` and `plugin-runtime.ts` → `ai-service-registry.ts`      | Keep the per-server catalog, readiness cache, caller ownership, duplicate rejection, and disposal by registration identity. These are contributors, not three competing registries. |

## Proof status

The [trusted entry](../../apps/server/src/services/plugins/builtin-ai.ts) loads
the [AI plugin](../../packages/ai-services-plugin/src/index.ts). The [binding tests](../../apps/server/test/ai/ai-bindings.test.ts)
and [installed tests](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
use synthetic responses. They cover committed callers, model identity,
removal, malformed inputs, draft restrictions, timeout and cancellation.

The [core consumer](../../apps/server/src/services/plugins/builtin-ai.ts)
injects the same contract. It binds one client per server on commit.
[AI routing](../../apps/server/src/services/ai/ai-routing.ts) is the entry
point for settings, jobs and voice. Before the server has mounted the
graph, including the early HTTP listener, the stock catalog serves those
calls. After the first commit, a missing or retired binding does not fall
back. A call interrupted by replacement is cancelled rather than reissued.

The [routing test](../../apps/server/test/ai/ai-routing.test.ts) puts two
built-in instances with distinct deterministic model catalogs into one
native graph. It runs the product SDK against real app routes, invokes
title and commit generation and calls from an injected server plugin.
A rejected draft leaves the old callers live. A successful switch cancels
one pending operation, retires saved handles and keeps an unrelated
consumer live. Switching back preserves the selection even when that
model is now unavailable.

The [exclusive model test](../../apps/server/test/services/plugins/plugin-ai-services.test.ts)
installs a V1 registration, fails a reload before publication and then
observes the old key released before the new registration owns it.
Entering safe mode withdraws the contribution but not the core binding.
This is a handoff, not rollback of external side effects.

## Extraction and rollback

The private `@bb/ai-services-plugin` package owns model ordering, selection
checks, task execution, timeouts, reply cleanup and voice validation. Its
entry is a `definePlugin` definition. Only the reviewed built-in factory
gets the [host adapter](../../apps/server/src/services/ai/ai-host.ts):
read registered models and their lifetimes, read and write the existing
selections, create input errors and log. It has no database connection,
generic SDK, registration rights or dependency on the server package.
The server still owns the registration table, readiness cache, persistence,
caller checks, config notifications and recovery. Installed plugins cannot
claim the reserved service, even with a matching schema. Ignore stale
installed-provider preferences for reserved roots without deleting them.
This does not change the per-task model choices.

The same routing suite ran before and after extraction. In a separate
two-generation run, provider A used the native wrapper and AI modules from
[411f81bcdc](https://github.com/get-bb/bb/commit/411f81bcdc26e6ac1c13db403f73f8cff3306a9e),
loaded alongside the new package as B. Only A's import and construction
changed in the test fixture. The same readers, commands and choice store
passed A → rejected B → B → A on Node 22 and 24. No migration is needed.

## Local cost

Run `node --conditions=source --import tsx scripts/ai-services-benchmark.ts`
from `apps/server` in a prepared checkout. This compares calls to the
same plugin implementation directly and through the committed core
binding on a temporary database with one ready, deterministic model.
Each path alternates order, discards two warm-up pairs and reports the
median of 11 batches of 250 sequential calls. Times are microseconds per
call. The last column is the median of the paired differences, not a
difference of medians.

| Node    | Path             | Direct | Routed | Added |
| ------- | ---------------- | -----: | -----: | ----: |
| 22.23.2 | Voice readiness  |  20.26 |  26.65 |  6.03 |
| 22.23.2 | Settings list    |  21.05 |  29.29 | 10.62 |
| 22.23.2 | Title completion |  29.95 |  46.93 | 19.33 |
| 24.18.0 | Voice readiness  |  16.69 |  17.94 |  1.67 |
| 24.18.0 | Settings list    |  19.72 |  28.19 |  8.50 |
| 24.18.0 | Title completion |  28.72 |  47.94 | 19.64 |

This sample measures local selection, validation, cancellation setup and
dispatch, not inference, network latency or a release budget. Measure
busier domains separately before adopting the same path.
