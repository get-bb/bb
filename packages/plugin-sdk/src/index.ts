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

/**
 * Reads Markdown the way bb's chat does (GFM, math, directives, thread and
 * project mentions, local file links) and returns a label for every
 * reference chat makes clickable: links, bare URLs and `<url>` autolinks,
 * images, inline-code file paths, bare `/` and `~/` file paths in prose
 * (`syntax: "text"`), `@thread:`/`thr_` thread mentions and `@project:`
 * project mentions. `~/` file paths, also in link targets, keep the `~`. A
 * file path written with a machine prefix (`M4:/abs/REPORT.md`,
 * `M4:~/notes.md`) in a link target, inline code or prose keeps the machine
 * name as written in `reference.machine`; a one-letter prefix is a Windows
 * drive, not a machine. The name may match no enrolled machine (for example
 * an scp-style `host:~/path`), so resolve it against the machine list and
 * skip unknown names, as chat does. Each label carries the reference, its syntax,
 * its visible label, its `start`/`end` offsets in the input string and whether
 * it sits inside a block quote. `options` defaults to an agent reply in chat:
 * local file links, thread mentions and directives on; heading ids and soft
 * line breaks off; no prompt mentions. Experimental: see docs/api_to_audit.md.
 */
export { findReferences as experimental_findReferences } from "@bb/markdown/references";

/**
 * Finds the thread and project mentions bb recognizes in plain text
 * (`@thread:<id>[#msg=N]`, `@thr_…`, bare `thr_…` ids, `@project:<id>`,
 * `@proj_…`) with chat's boundary rules; offsets are relative to `text`.
 * Experimental: see docs/api_to_audit.md.
 */
export { referencesInText as experimental_referencesInText } from "@bb/markdown/references";

/**
 * Parses Markdown with chat's settings and returns the plain text of every
 * paragraph in document order, including paragraphs inside lists and quotes.
 * Headings, code blocks, tables, math and leaf or container directives are not
 * paragraphs; text directives keep their source. `options` has the same
 * agent-reply defaults as `experimental_findReferences`. Experimental: see
 * docs/api_to_audit.md.
 */
export { markdownParagraphs as experimental_markdownParagraphs } from "@bb/markdown/references";

/**
 * Settings for `experimental_findReferences` and
 * `experimental_markdownParagraphs`. Every field is optional; omitted fields
 * read text like an agent reply in chat: `localFileLinks: true` (repair and
 * label local file links), `threadMentions: true`, `directives: true`,
 * `headingIds: false`, `breaks: false` (soft line breaks stay soft) and
 * `promptMentions: null` (pass a user message's prompt mentions to substitute
 * them first). Experimental: see docs/api_to_audit.md.
 */
export type { MarkdownParseOptions as experimental_MarkdownParseOptions } from "@bb/markdown/references";

/**
 * A reference `experimental_findReferences` or `experimental_referencesInText`
 * found (`url`, `file` with an optional line range and the machine name
 * written before the path or `null`, `thread` with an optional message
 * sequence, or `project`) and its label: syntax, visible text,
 * `start`/`end` offsets in the original input, and whether it sits in a block
 * quote. A file's `machine` is the name as written and may match no
 * enrolled machine; callers resolve it and skip unknown names. Experimental:
 * see docs/api_to_audit.md.
 */
export type {
  MarkdownReference as experimental_MarkdownReference,
  MarkdownReferenceLabel as experimental_MarkdownReferenceLabel,
} from "@bb/markdown/references";
