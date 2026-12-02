/**
 * `@get-bb/plugin-sdk/provider-bridge/acp` — the published ACP bridge kit.
 *
 * The Agent Client Protocol (https://agentclientprotocol.com) is one wire
 * protocol spoken by many agents, so bb runs all of them through one generic
 * bridge: the agent to launch arrives per command in the provider options,
 * and nothing in the bridge is bb-first-party. A plugin that wants to add an
 * ACP agent re-exports the bridge from its `bb.host` artifact and registers
 * its providers as any other plugin does:
 *
 * ```ts
 * // host.ts (the plugin's `bb.host` entry)
 * export { experimental_acpProviderBridge as experimental_providerBridge }
 *   from "@get-bb/plugin-sdk/provider-bridge/acp";
 *
 * // server.ts
 * bb.providers.register({
 *   id: "amp",
 *   displayName: "Amp",
 *   experimental_bridgeOptions: {
 *     acpLaunchSpec: { displayName: "Amp", command: "amp", args: ["acp"], env: {} },
 *     acpDialect: "acp",
 *   },
 *   // …the rest of the declaration
 * })
 * ```
 *
 * **Dialects.** Version 1 of the protocol has no sub-agent concept and
 * standardizes nothing about `rawInput`, so what most distinguishes one
 * agent from another lives beside the protocol: Grok Build stamps
 * `_meta["x.ai/tool"]` on every tool event; other agents report sub-agents
 * through a vendor request. A dialect is a small module that reads those
 * channels; the bridge ships `acp` (the generic one), `grok`, `omp`,
 * `opencode`, `fx` and `antigravity`, named by id in the registration's bridge
 * options (`acpDialect`). A plugin supplies its own with
 * `experimental_registerAcpDialect`, called at module load in the same
 * `bb.host` artifact that re-exports the bridge:
 *
 * ```ts
 * // host.ts
 * import {
 *   experimental_registerAcpDialect,
 * } from "@get-bb/plugin-sdk/provider-bridge/acp";
 *
 * experimental_registerAcpDialect({
 *   id: "amp",
 *   toolIdentity: (event) => readAmpToolName(event),
 * });
 * ```
 *
 * `normalizeCommandEvent` and `normalizeToolCallEvent` rewrite a tool call
 * update before bb reads its output: command output and exit code for the
 * first, progress and result text for every other tool. Each receives the
 * update and the call: everything the agent has reported for that tool call
 * so far, this update included. A dialect can therefore judge an update by
 * the call's `rawInput` without keeping per-call state; the two arguments
 * are the same event when the call closes.
 *
 * `systemPromptParams` receives bb's instructions and the capabilities the
 * agent advertised in `initialize`, and returns the extra `session/new`
 * params that deliver the instructions as the agent's system prompt, or
 * `undefined` when this agent cannot take one. When it returns params, the
 * first prompt carries no `<system_instructions>` block; otherwise the
 * instructions are prepended to the first prompt.
 *
 * `deferBridgeTools: true` is for an agent that keeps only part of a long
 * MCP tool list (the `antigravity` dialect sets it): bb's `bb-bridge` server
 * then lists only always-listed tools plus `bb_search_tools` and
 * `bb_call_tool`, and every other bb tool stays callable through the latter.
 *
 * `classifyReplyFailure` is for agents that report a failure as assistant
 * reply text and then end the turn with `end_turn`. It receives `{ text,
 * standalone }` (the trailing 2,000 characters of assistant text since the
 * last non-assistant update, and whether the turn had only that untruncated
 * assistant text) and the timestamp when the last assistant chunk arrived.
 * Return `{ message, detail, errorInfo, rateLimits? }` to fail the turn with
 * a `provider/error` and optional `provider/rateLimits/updated`, or
 * `undefined` to let the turn complete. During `/compact`, a match fails
 * compaction with `detail` as its error and without emitting
 * `thread/compacted` or a retryable `provider/error`. `antigravity` uses it
 * for `agy`'s quota notice.
 *
 * The registration then names it: `acpDialect: "amp"`. A built-in id cannot
 * be replaced, and an id nothing registered falls back to the generic
 * dialect. The registry is one per host artifact, and a dialect's hooks are
 * unversioned — see docs/api_to_audit.md.
 *
 * Curated by hand — named exports only, never `export *`. Value exports
 * carry the `experimental_` prefix every new plugin API member ships with
 * (see docs/api_to_audit.md); types are unprefixed. Exports no plugin
 * consumes are not published: the surface grows with a consumer, not ahead
 * of one.
 */
import type { AcpLaunchSpec } from "@bb/provider-bridge-acp";

export { acpProviderBridge as experimental_acpProviderBridge } from "@bb/provider-bridge-acp";
/**
 * Add an agent dialect to the bridge in this host artifact. Call it at
 * module load, before the bridge handles a command. Throws for an empty id
 * and for the id of a dialect the bridge ships; registering the same id
 * again replaces the earlier registration.
 */
export { registerAcpDialect as experimental_registerAcpDialect } from "@bb/provider-bridge-acp";
export type {
  AcpClassifiedToolCall,
  AcpClientRequestOutcome,
  AcpDelegationReport,
  AcpDialect,
  AcpToolIdentity,
} from "@bb/provider-bridge-acp";

export {
  acpAgentProbeSchema as experimental_acpAgentProbeSchema,
  probeAcpAgent as experimental_probeAcpAgent,
} from "@bb/provider-bridge-acp";
export type {
  AcpAgentProbe,
  AcpAgentProbeRequest,
} from "@bb/provider-bridge-acp";

export { acpLaunchSpecSchema as experimental_acpLaunchSpecSchema } from "@bb/provider-bridge-acp";
export type { AcpLaunchSpec } from "@bb/provider-bridge-acp";
/**
 * @deprecated The bridge reads the parsed `AcpLaunchSpec` directly; the
 * profile it used to derive from the spec carried the same fields under
 * other names, and nothing outside the bridge produced or consumed it. Kept
 * as an alias because 0.4.x published the name; scheduled for removal at the
 * next major (docs/api_to_audit.md).
 */
export type AcpAgentProfile = AcpLaunchSpec;

export type {
  AcpToolCallContent,
  AcpToolCallStatus,
  AcpToolCallUpdateEvent,
  AcpToolKind,
} from "@bb/provider-bridge-acp";
export type { AgentModelCatalog as AcpAgentModelCatalog } from "@bb/provider-bridge-acp";
