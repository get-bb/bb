/**
 * `@get-bb/plugin-sdk` — the typed facade plugin authors compile against.
 *
 * The root export carries the side-effect-free app and host-contract types
 * plus the backend contract (`BbPluginApi`, the
 * `server.ts` factory argument — types only, implemented by the BB server).
 * The `./app` subpath adds the runtime bindings that `bb plugin build` shims
 * to the host's shared runtime.
 */
export * from "./app-contract.js";
export * from "./backend-contract.js";
export type {
  PluginProviderPlacement as experimental_PluginProviderPlacement,
  ExternalSessionHost as experimental_ExternalSessionHost,
  ExternalSessionProvider as experimental_ExternalSessionProvider,
  ExternalSessionEntry as experimental_ExternalSessionEntry,
  ExternalSessionIdentity as experimental_ExternalSessionIdentity,
  PluginServerBridge as experimental_PluginServerBridge,
  PluginServerBridgeAttachment as experimental_PluginServerBridgeAttachment,
  PluginServerBridgeAttachmentRequest as experimental_PluginServerBridgeAttachmentRequest,
  PluginServerBridgeAttachmentWriteRequest as experimental_PluginServerBridgeAttachmentWriteRequest,
  PluginServerBridgeFactory as experimental_PluginServerBridgeFactory,
  PluginServerBridgeHost as experimental_PluginServerBridgeHost,
  PluginServerBridgeInteractionRequest as experimental_PluginServerBridgeInteractionRequest,
  PluginServerBridgeModel as experimental_PluginServerBridgeModel,
  PluginServerBridgeModelList as experimental_PluginServerBridgeModelList,
  PluginServerBridgeRecoverableThread as experimental_PluginServerBridgeRecoverableThread,
  PluginServerBridgeRecoverThreadsParams as experimental_PluginServerBridgeRecoverThreadsParams,
  PluginServerBridgeRecoverThreadsResult as experimental_PluginServerBridgeRecoverThreadsResult,
  PluginServerBridgeThreadIdentity as experimental_PluginServerBridgeThreadIdentity,
  PluginServerBridgeThreadResumeParams as experimental_PluginServerBridgeThreadResumeParams,
  PluginServerBridgeThreadStartParams as experimental_PluginServerBridgeThreadStartParams,
  PluginServerBridgeThreadStopParams as experimental_PluginServerBridgeThreadStopParams,
  PluginServerBridgeToolCallRequest as experimental_PluginServerBridgeToolCallRequest,
  PluginServerBridgeTurnStartParams as experimental_PluginServerBridgeTurnStartParams,
  PluginServerBridgeTurnSteerParams as experimental_PluginServerBridgeTurnSteerParams,
  PluginServerBridgeWrittenAttachment as experimental_PluginServerBridgeWrittenAttachment,
} from "./server-bridge-contract.js";
export * from "./cli-spec.js";
export * from "./host-contract.js";
export type * from "./json-value.js";
export * from "./rpc-contract.js";
export { experimental_THREAD_ACTION_GROUPS } from "./thread-action-groups.js";
export { experimental_MESSAGE_ACTION_GROUPS } from "./message-action-groups.js";
export {
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "./thread-info-groups.js";
export { experimental_threadDisplayTitle } from "./thread-display-title.js";
export { experimental_machineIconName } from "./machine-icon-name.js";
export { experimental_matchFileName } from "./file-name-match.js";
export { BbHttpError as experimental_BbHttpError } from "@bb/sdk/http-error";
export type {
  ExperimentalDesktopBrowsersArea,
  ExperimentalDesktopBrowserScope,
  ExperimentalDesktopBrowserLease,
  ExperimentalDesktopBrowserCreateInput,
  ExperimentalDesktopBrowserAcquireInput,
} from "@bb/sdk";

export type * from "./machine-bootstrap.js";

export {
  normalizeHostPath as experimental_normalizeHostPath,
  resolveHostPath as experimental_resolveHostPath,
  isHostPathWithin as experimental_isHostPathWithin,
  joinHostPath as experimental_joinHostPath,
  getHostPathDirname as experimental_getHostPathDirname,
  getHostPathBasename as experimental_getHostPathBasename,
  getRelativeHostPath as experimental_getRelativeHostPath,
  getHostPathComparisonKey as experimental_getHostPathComparisonKey,
} from "@bb/domain";

/**
 * Cuts `value` to at most `maxChars` UTF-16 code units without splitting a
 * surrogate pair, so an emoji at the cut is dropped whole instead of leaving
 * half of it. Experimental: see docs/api_to_audit.md.
 */
export { sliceUtf16Head as experimental_sliceUtf16Head } from "@bb/text-utils";
