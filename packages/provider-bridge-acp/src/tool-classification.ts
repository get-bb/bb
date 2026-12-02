import type {
  DeltaFileChange,
  DeltaItemShape,
  DeltaPresentation,
} from "@bb/provider-bridge-protocol";
import {
  REASONING_PRESENTATION,
  extractResultText,
  fileReadPresentation,
  searchPresentation,
  toOptionalString,
  toolPresentation,
  webFetchPresentation,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import {
  commandPresentation,
  delegationPresentation,
  fileChangePresentation,
  toolKindPresentation,
  type AcpFileChangeVerb,
} from "./presentation.js";
import {
  classifyAcpToolCall as classifyAcpToolCallOperation,
  extractAcpToolCallPaths,
  isAcpLocalAbsolutePath,
  resolveAcpToolCallPath,
  type AcpToolCallOperation,
  type AcpToolCallPathOptions,
} from "./tool-call-operation.js";
import {
  extractAcpContentText,
  readAcpClaudeCodeToolName,
  type AcpToolCallUpdateEvent,
} from "./wire.js";
import { truncateWithMarker } from "@bb/text-utils";
import {
  BRIDGE_CALL_TOOL_NAME,
  readProxiedToolCall,
} from "./bridge/deferred-tools.js";

export interface AcpClassifiedToolCall {
  item: DeltaItemShape;
  presentation: DeltaPresentation | undefined;
}

export interface AcpInjectedTool {
  name: string;
  presentation?: DeltaPresentation;
}

const BB_TOOL_SERVER = "bb";

export function proxiedBridgeToolCall(
  event: AcpToolCallUpdateEvent,
): { name: string; arguments: Record<string, unknown> } | undefined {
  if (!event.title?.includes(BRIDGE_CALL_TOOL_NAME)) return undefined;
  const call = readProxiedToolCall(event.rawInput);
  return call.ok ? { name: call.name, arguments: call.arguments } : undefined;
}

export function isInjectedToolCandidate(
  event: AcpToolCallUpdateEvent,
): boolean {
  if (event.kind !== undefined && event.kind !== "other") {
    return false;
  }
  return classifyAcpToolCallOperation(event).kind === "generic";
}

const INLINE_IMAGE_DATA_URL_PATTERN =
  /data:image\/[a-z0-9.+-]+(?:;[^,]*)?;base64,[a-z0-9+/_=-]+/giu;

export const ACP_TOOL_PAYLOAD_MAX_CHARS = 64 * 1024;

function scrubInlineImageDataUrls(text: string): string {
  return text.replace(INLINE_IMAGE_DATA_URL_PATTERN, "[image]");
}

function scrubToolPayloadStrings(value: unknown): unknown {
  if (typeof value === "string") {
    return scrubInlineImageDataUrls(value);
  }
  if (Array.isArray(value)) {
    return value.map(scrubToolPayloadStrings);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        scrubToolPayloadStrings(entry),
      ]),
    );
  }
  return value;
}

function truncatedPayloadText(text: string): string {
  return truncateWithMarker(text, ACP_TOOL_PAYLOAD_MAX_CHARS);
}

export function boundAcpToolPayload(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }
  const scrubbed = scrubToolPayloadStrings(value);
  const serialized = JSON.stringify(scrubbed);
  if (serialized === undefined) {
    return undefined;
  }
  if (serialized.length <= ACP_TOOL_PAYLOAD_MAX_CHARS) {
    return scrubbed;
  }
  return truncatedPayloadText(
    typeof scrubbed === "string" ? scrubbed : extractResultText(scrubbed),
  );
}

function boundAcpToolArgs(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const bounded = boundAcpToolPayload(value);
  if (typeof bounded === "string") {
    return { truncated: bounded };
  }
  return bounded !== null &&
    typeof bounded === "object" &&
    !Array.isArray(bounded)
    ? (bounded as Record<string, unknown>)
    : undefined;
}

function extractAcpToolCallContentText(
  event: AcpToolCallUpdateEvent,
): string | undefined {
  const chunks: string[] = [];
  for (const entry of event.content ?? []) {
    if (entry.type !== "content") {
      continue;
    }
    const text = extractAcpContentText(entry.content);
    if (text) {
      chunks.push(text);
    }
  }
  return chunks.length > 0 ? chunks.join("\n") : undefined;
}

export function extractAcpToolCallOutputText(
  event: AcpToolCallUpdateEvent,
): string | undefined {
  const contentText = extractAcpToolCallContentText(event);
  if (contentText !== undefined) {
    return contentText;
  }
  if (event.rawOutput === undefined) {
    return undefined;
  }
  const rawOutputText = scrubInlineImageDataUrls(
    extractResultText(event.rawOutput),
  ).trim();
  return rawOutputText.length > 0 ? rawOutputText : undefined;
}

export const commandRawOutputSchema = z
  .object({
    exitCode: z.number().int().nullable().optional(),
    exit_code: z.number().int().nullable().optional(),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
    output_for_prompt: z.string().optional(),
    signal: z.string().nullable().optional(),
    timed_out: z.boolean().optional(),
  })
  .passthrough();
type CommandRawOutput = z.infer<typeof commandRawOutputSchema>;

export interface AcpCommandResult {
  exitCode?: number;
  output?: string;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

function joinStreams(stdout: string, stderr: string): string | undefined {
  if (stdout.length === 0 && stderr.length === 0) {
    return undefined;
  }
  if (stdout.length === 0 || stderr.length === 0) {
    return stdout.length > 0 ? stdout : stderr;
  }
  return stdout.endsWith("\n") ? `${stdout}${stderr}` : `${stdout}\n${stderr}`;
}

function acpCommandOutputSoFar(
  event: AcpToolCallUpdateEvent,
  raw: CommandRawOutput | undefined,
): { reported: boolean; output: string | undefined } {
  const content = extractAcpToolCallContentText(event);
  if (content !== undefined) {
    return { reported: true, output: content };
  }
  if (typeof event.rawOutput === "string") {
    return {
      reported: true,
      output: emptyToUndefined(
        scrubInlineImageDataUrls(event.rawOutput).trim(),
      ),
    };
  }
  if (raw === undefined) {
    return { reported: false, output: undefined };
  }
  if (raw.stdout !== undefined || raw.stderr !== undefined) {
    return {
      reported: true,
      output: joinStreams(raw.stdout ?? "", raw.stderr ?? ""),
    };
  }
  if (raw.output_for_prompt !== undefined) {
    return { reported: true, output: emptyToUndefined(raw.output_for_prompt) };
  }
  return { reported: false, output: undefined };
}

export function extractAcpStreamedCommandOutput(
  event: AcpToolCallUpdateEvent,
): string | undefined {
  const parsed = commandRawOutputSchema.safeParse(event.rawOutput);
  const { output } = acpCommandOutputSoFar(
    event,
    parsed.success ? parsed.data : undefined,
  );
  return output === undefined ? undefined : scrubInlineImageDataUrls(output);
}

export function extractAcpCommandResult(
  event: AcpToolCallUpdateEvent,
): AcpCommandResult {
  const parsed = commandRawOutputSchema.safeParse(event.rawOutput);
  const raw = parsed.success ? parsed.data : undefined;
  const exitCode = raw?.exitCode ?? raw?.exit_code ?? undefined;
  const reported = acpCommandOutputSoFar(event, raw);
  let output = reported.reported
    ? reported.output
    : extractAcpToolCallOutputText(event);
  const notes = [
    ...(raw?.timed_out === true ? ["[timed out]"] : []),
    ...(raw?.signal ? [`[signal ${raw.signal}]`] : []),
  ];
  if (notes.length > 0) {
    const body = output ?? "";
    output = `${body}${body.length > 0 && !body.endsWith("\n") ? "\n" : ""}${notes.join(" ")}`;
  }
  return {
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(output === undefined
      ? {}
      : { output: scrubInlineImageDataUrls(output) }),
  };
}

const optionalNonBlank = z
  .string()
  .optional()
  .transform((value) =>
    value !== undefined && value.trim().length > 0 ? value : undefined,
  );

const searchRawInputSchema = z
  .object({
    pattern: optionalNonBlank,
    query: optionalNonBlank,
    regex: optionalNonBlank,
    glob: optionalNonBlank,
    globPattern: optionalNonBlank,
    path: optionalNonBlank,
    directory: optionalNonBlank,
  })
  .passthrough();

const fetchRawInputSchema = z
  .object({ url: optionalNonBlank, uri: optionalNonBlank })
  .passthrough();

const thinkRawInputSchema = z
  .object({ thought: optionalNonBlank, thinking: optionalNonBlank })
  .passthrough();

const claudeCodeAgentRawInputSchema = z.object({
  description: optionalNonBlank,
  subagent_type: optionalNonBlank,
  run_in_background: z.boolean().optional(),
});

function claudeCodeDelegationItem(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall | undefined {
  const toolName = readAcpClaudeCodeToolName(event);
  if (toolName !== "Agent" && toolName !== "Task") {
    return undefined;
  }
  const parsed = claudeCodeAgentRawInputSchema.safeParse(event.rawInput);
  const input = parsed.success ? parsed.data : undefined;
  const label = input?.description ?? toOptionalString(event.title) ?? toolName;
  const summary =
    event.status === "completed" || event.status === "failed"
      ? extractAcpToolCallOutputText(event)
      : undefined;
  return {
    item: {
      type: "delegation",
      childRef: event.toolCallId,
      label,
      background: input?.run_in_background === true,
      ...(summary === undefined ? {} : { summary }),
    },
    presentation: delegationPresentation({
      label,
      ...(input?.subagent_type === undefined
        ? {}
        : { detail: input.subagent_type }),
    }),
  };
}

const SINGLE_TICKED_TOKEN_PATTERN = /^[^`]*`([^`\n]+)`[^`]*$/;
const URL_PATTERN = /https?:\/\/[^\s`'"<>]+/g;

function tickedTokenFromTitle(title: string | undefined): string | undefined {
  if (title === undefined) {
    return undefined;
  }
  const match = SINGLE_TICKED_TOKEN_PATTERN.exec(title);
  const token = match?.[1]?.trim();
  return token !== undefined && token.length > 0 ? token : undefined;
}

function urlFromTitle(title: string | undefined): string | undefined {
  if (title === undefined) {
    return undefined;
  }
  const urls = title.match(URL_PATTERN);
  return urls !== null && urls.length === 1 ? urls[0] : undefined;
}

function looksLikePath(token: string): boolean {
  return (
    token.startsWith("/") || token.startsWith("~") || token.startsWith(".")
  );
}

function fileChangeVerb(
  changes: readonly DeltaFileChange[],
  fallback: AcpFileChangeVerb,
): AcpFileChangeVerb {
  if (changes.length === 0) {
    return fallback;
  }
  if (changes.every((change) => change.kind === "add")) {
    return "add";
  }
  if (changes.every((change) => change.kind === "delete")) {
    return "delete";
  }
  return "update";
}

const DEV_NULL_OLD_TEXT = /^-{2,3} \/dev\/null$/u;
const NEW_FILE_HEADER = /^\+{2,3} b\/[^\n]*(?:\n|$)/u;

function buildAcpFileChanges(
  event: AcpToolCallUpdateEvent,
  operation: Extract<AcpToolCallOperation, { kind: "file_change" }>,
  options: AcpToolCallPathOptions | undefined,
): DeltaFileChange[] {
  const changes: DeltaFileChange[] = [];
  for (const entry of event.content ?? []) {
    if (entry.type !== "diff") {
      continue;
    }
    const createsFile =
      entry.oldText === null ||
      entry.oldText === undefined ||
      DEV_NULL_OLD_TEXT.test(entry.oldText);
    changes.push({
      path: resolveAcpToolCallPath(entry.path, options),
      kind: createsFile ? "add" : "update",
      ...(createsFile ? {} : { oldText: entry.oldText ?? undefined }),
      newText: createsFile
        ? entry.newText.replace(NEW_FILE_HEADER, "")
        : entry.newText,
    });
  }
  if (changes.length > 0) {
    return changes;
  }
  const [path] = operation.paths;
  if (path === undefined) {
    return [];
  }
  return [
    {
      path,
      kind:
        operation.changeKind === "update" &&
        options?.existedBefore?.get(path) === false
          ? "add"
          : operation.changeKind,
    },
  ];
}

function fileChangeItem(
  changes: DeltaFileChange[],
  fallbackVerb: AcpFileChangeVerb,
): AcpClassifiedToolCall {
  return {
    item: { type: "fileChange", changes },
    presentation: fileChangePresentation({
      verb: fileChangeVerb(changes, fallbackVerb),
      paths: changes.map((change) => change.path),
    }),
  };
}

const IMAGE_PATH_PATTERN = /\.(?:png|jpe?g|gif|webp|bmp)$/i;

function fileReadItem(
  event: AcpToolCallUpdateEvent,
  title: string | undefined,
  options: AcpToolCallPathOptions | undefined,
): AcpClassifiedToolCall | null {
  const ticked = tickedTokenFromTitle(title);
  const readPath =
    extractAcpToolCallPaths(event, options)[0] ??
    (ticked !== undefined && looksLikePath(ticked)
      ? resolveAcpToolCallPath(ticked, options)
      : undefined);
  if (readPath === undefined) {
    return null;
  }
  if (isAcpLocalAbsolutePath(readPath) && IMAGE_PATH_PATTERN.test(readPath)) {
    return {
      item: { type: "imageView", path: readPath },
      presentation: undefined,
    };
  }
  return {
    item: { type: "fileRead", path: readPath },
    presentation: fileReadPresentation(readPath),
  };
}

function searchItem(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall | null {
  const parsed = searchRawInputSchema.safeParse(event.rawInput);
  if (!parsed.success) {
    return null;
  }
  const input = parsed.data;
  const glob = input.glob ?? input.globPattern;
  const contentQuery = input.pattern ?? input.query ?? input.regex;
  const mode = contentQuery !== undefined ? "content" : "path";
  const query = contentQuery ?? glob;
  if (query === undefined) {
    return null;
  }
  const root = input.path ?? input.directory;
  return {
    item: {
      type: "search",
      mode,
      query,
      ...(root === undefined ? {} : { path: root }),
    },
    presentation: searchPresentation({ mode, query }),
  };
}

function webFetchItem(
  event: AcpToolCallUpdateEvent,
  title: string | undefined,
): AcpClassifiedToolCall | null {
  const parsed = fetchRawInputSchema.safeParse(event.rawInput);
  const url =
    (parsed.success ? (parsed.data.url ?? parsed.data.uri) : undefined) ??
    urlFromTitle(title);
  if (url === undefined) {
    return null;
  }
  return {
    item: { type: "webFetch", url, pattern: null },
    presentation: webFetchPresentation(url),
  };
}

function reasoningItem(event: AcpToolCallUpdateEvent): AcpClassifiedToolCall {
  const parsed = thinkRawInputSchema.safeParse(event.rawInput);
  const thought =
    extractAcpToolCallOutputText(event) ??
    (parsed.success
      ? (parsed.data.thought ?? parsed.data.thinking)
      : undefined);
  return {
    item: {
      type: "reasoning",
      summary: [],
      content: thought === undefined ? [] : [thought],
    },
    presentation: REASONING_PRESENTATION,
  };
}

const acpTextBlocksSchema = z
  .array(z.object({ type: z.literal("text"), text: z.string() }))
  .nonempty();

const acpTextResultSchema = z.union([
  acpTextBlocksSchema,
  z.object({ content: acpTextBlocksSchema }),
]);

function acpTextResult(rawOutput: unknown): string | undefined {
  const parsed = acpTextResultSchema.safeParse(rawOutput);
  if (!parsed.success) {
    return undefined;
  }
  const blocks = Array.isArray(parsed.data) ? parsed.data : parsed.data.content;
  return blocks.map((block) => block.text).join("\n");
}

function genericToolFields(
  event: AcpToolCallUpdateEvent,
): Pick<
  Extract<DeltaItemShape, { type: "tool" }>,
  "args" | "result" | "error"
> {
  const args = boundAcpToolArgs(event.rawInput);
  const result = boundAcpToolPayload(
    acpTextResult(event.rawOutput) ?? event.rawOutput,
  );
  const error =
    event.status === "failed" ? extractAcpToolCallOutputText(event) : undefined;
  return {
    ...(args === undefined ? {} : { args }),
    ...(result === undefined ? {} : { result }),
    ...(error === undefined ? {} : { error }),
  };
}

export function acpToolItem(
  event: AcpToolCallUpdateEvent,
  tool: string,
  presentation: DeltaPresentation,
): AcpClassifiedToolCall {
  return {
    item: { type: "tool", tool, ...genericToolFields(event) },
    presentation,
  };
}

function genericToolItem(
  event: AcpToolCallUpdateEvent,
  title: string | undefined,
): AcpClassifiedToolCall {
  const name = toOptionalString(event.name);
  return {
    item: {
      type: "tool",
      tool: name ?? event.rawKind ?? event.kind ?? "tool",
      ...genericToolFields(event),
    },
    presentation: toolKindPresentation({ kind: event.kind, name, title }),
  };
}

function bbToolItem(
  event: AcpToolCallUpdateEvent,
  injected: AcpInjectedTool,
): AcpClassifiedToolCall {
  const proxied = proxiedBridgeToolCall(event);
  return {
    item: {
      type: "tool",
      tool: injected.name,
      server: BB_TOOL_SERVER,
      ...genericToolFields(
        proxied?.name === injected.name
          ? { ...event, rawInput: proxied.arguments }
          : event,
      ),
    },
    presentation: injected.presentation ?? toolPresentation(injected.name),
  };
}

export function classifyAcpToolCall(
  event: AcpToolCallUpdateEvent,
  injected?: AcpInjectedTool,
  options?: AcpToolCallPathOptions,
): AcpClassifiedToolCall {
  if (injected !== undefined && isInjectedToolCandidate(event)) {
    return bbToolItem(event, injected);
  }
  const delegation = claudeCodeDelegationItem(event);
  if (delegation !== undefined) {
    return delegation;
  }
  const operation = classifyAcpToolCallOperation(event, options);
  if (operation.kind === "command") {
    const cwd = toOptionalString(options?.cwd);
    if (cwd !== undefined) {
      return {
        item: { type: "command", command: operation.command, cwd },
        presentation: commandPresentation(operation.command),
      };
    }
  }
  if (operation.kind === "file_change") {
    const changes = buildAcpFileChanges(event, operation, options);
    return fileChangeItem(changes, operation.changeKind);
  }
  const title = toOptionalString(event.title);
  switch (event.kind) {
    case "read":
      return (
        fileReadItem(event, title, options) ?? genericToolItem(event, title)
      );
    case "search":
      return searchItem(event) ?? genericToolItem(event, title);
    case "fetch":
      return webFetchItem(event, title) ?? genericToolItem(event, title);
    case "think":
      return reasoningItem(event);
    case "execute":
    case "edit":
    case "delete":
    case "move":
    case "switch_mode":
    case "other":
    case undefined:
      return genericToolItem(event, title);
  }
}
