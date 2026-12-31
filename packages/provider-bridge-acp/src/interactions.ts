import path from "node:path";
import {
  isApprovalPendingInteractionPayload,
  isApprovalPendingInteractionResolution,
} from "@bb/domain";
import type {
  PendingInteractionApprovalDecision,
  PendingInteractionApprovalSubject,
  PendingInteractionPayload,
  PendingInteractionResolution,
} from "@bb/domain";
import {
  fileReadPresentation,
  toOptionalRecord,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { toolKindPresentation } from "./presentation.js";
import {
  type AcpToolCallOperation,
  type AcpToolCallOperationInput,
  type AcpToolCallPathOptions,
  classifyAcpToolCall as classifyAcpToolCallOperation,
  extractAcpToolCallPaths,
  resolveAcpToolCallPath,
  resolveAcpFileChangeWriteScope,
} from "./tool-call-operation.js";
import {
  classifyAcpToolCall,
  extractAcpToolCallOutputText,
  type AcpInjectedTool,
} from "./tool-classification.js";
import type {
  AcpPermissionOptionKind,
  AcpToolCallUpdateEvent,
  AcpToolKind,
} from "./wire.js";
import type { AcpDialect } from "./dialect.js";

type AcpDialectToolCallClassifier = NonNullable<AcpDialect["classifyToolCall"]>;

type ToolUseApprovalSubject = Extract<
  PendingInteractionApprovalSubject,
  { kind: "tool_use" }
>;

interface AcpPermissionResponse {
  decision: "allow_once" | "allow_for_session" | "deny";
}

interface AcpPermissionToolCall extends AcpToolCallOperationInput {
  toolCallId: string;
  requestToolCallId?: string | undefined;
  kind?: AcpToolKind | undefined;
  rawKind?: string | undefined;
  startedToolCall?: AcpToolCallUpdateEvent | undefined;
  injectedTool?: AcpInjectedTool | undefined;
}

function classifyAcpPermission(
  toolCall: AcpPermissionToolCall,
  options: AcpToolCallPathOptions | undefined,
): AcpToolCallOperation {
  const own = classifyAcpToolCallOperation(toolCall, options);
  if (own.kind !== "generic" || !toolCall.startedToolCall) {
    return own;
  }
  return classifyAcpToolCallOperation(toolCall.startedToolCall, options);
}

function permissionToolCallEvent(
  toolCall: AcpPermissionToolCall,
): AcpToolCallUpdateEvent {
  return {
    sessionUpdate: "tool_call",
    toolCallId: toolCall.toolCallId,
    ...(toolCall.title !== undefined ? { title: toolCall.title } : {}),
    ...(toolCall.kind !== undefined ? { kind: toolCall.kind } : {}),
    ...(toolCall.rawKind !== undefined ? { rawKind: toolCall.rawKind } : {}),
    ...(toolCall.content !== undefined
      ? { content: [...toolCall.content] }
      : {}),
    ...(toolCall.locations !== undefined
      ? { locations: [...toolCall.locations] }
      : {}),
    ...(toolCall.rawInput !== undefined ? { rawInput: toolCall.rawInput } : {}),
  };
}

function buildToolUseSubject(
  toolCall: AcpPermissionToolCall | undefined,
  options: AcpToolCallPathOptions | undefined,
  dialectClassify: AcpDialectToolCallClassifier | undefined,
): ToolUseApprovalSubject {
  if (toolCall === undefined) {
    return {
      kind: "tool_use",
      itemId: "acp-permission",
      tool: "tool",
      presentation: toolKindPresentation({
        kind: undefined,
        title: "ACP permission request",
      }),
    };
  }
  const classify = (event: AcpToolCallUpdateEvent) =>
    (toolCall.injectedTool === undefined
      ? dialectClassify?.(event)
      : undefined) ??
    classifyAcpToolCall(event, toolCall.injectedTool, options);
  const own = classify(permissionToolCallEvent(toolCall));
  const described =
    own.presentation?.title === undefined && toolCall.startedToolCall
      ? classify(toolCall.startedToolCall)
      : own;
  return {
    kind: "tool_use",
    itemId: toolCall.toolCallId,
    tool:
      described.item.type === "tool"
        ? described.item.tool
        : (toolCall.kind ??
          toolCall.startedToolCall?.kind ??
          described.item.type),
    presentation:
      described.presentation ??
      (described.item.type === "imageView"
        ? fileReadPresentation(described.item.path)
        : toolKindPresentation({ kind: toolCall.kind, title: toolCall.title })),
  };
}

function permissionReason(
  toolCall: AcpPermissionToolCall | undefined,
): string | undefined {
  if (toolCall === undefined || toolCall.content === undefined) {
    return undefined;
  }
  return extractAcpToolCallOutputText({
    sessionUpdate: "tool_call",
    toolCallId: toolCall.toolCallId,
    content: [...toolCall.content],
  });
}

export function buildAcpApprovalDecisions(
  options: readonly { kind: AcpPermissionOptionKind }[],
): PendingInteractionApprovalDecision[] {
  const kinds = new Set(options.map((option) => option.kind));
  const decisions: PendingInteractionApprovalDecision[] = [];
  if (kinds.has("allow_once")) {
    decisions.push("allow_once");
  }
  if (kinds.has("allow_always")) {
    decisions.push("allow_for_session");
  }
  if (kinds.has("reject_once") || kinds.has("reject_always")) {
    decisions.push("deny");
  }
  return decisions.length > 0 ? decisions : ["deny"];
}

function isWindowsDisplayPath(value: string, volumeRoot: string): boolean {
  return path.posix.isAbsolute(value)
    ? volumeRoot.length > 1 || path.parse(value).root.length > 1
    : path.sep === "\\" || path.win32.isAbsolute(value);
}

function displayPathKey(value: string, volumeRoot: string): string {
  if (volumeRoot.length > 1 && /^[\\/](?![\\/])/.test(value)) {
    value = path.join(volumeRoot, value);
  }
  const normalized = isWindowsDisplayPath(value, volumeRoot)
    ? path.win32.normalize(value).replaceAll("\\", "/").toLowerCase()
    : path.posix.normalize(value);
  return normalized.replace(/\/$/, "");
}

function displayCandidates(
  event: AcpToolCallOperationInput,
  options: AcpToolCallPathOptions,
) {
  const volumeRoot = path.parse(options.cwd ?? "").root;
  const diffs = new Map(
    extractAcpToolCallPaths({ content: event.content }, options).map((file) => [
      displayPathKey(file, volumeRoot),
      file,
    ]),
  );
  const paths = new Map(diffs);
  const explicit = new Set(diffs.keys());
  const directories = new Set<string>();
  const raw = toOptionalRecord(event.rawInput);
  const parent = raw?.parentDir;
  if (typeof parent === "string" && parent.trim()) {
    directories.add(
      displayPathKey(resolveAcpToolCallPath(parent, options), volumeRoot),
    );
  }
  for (const value of [
    ...(event.locations ?? []).map((location) => location.path),
    raw?.path,
    raw?.filePath,
    raw?.file_path,
    raw?.filepath,
    raw?.target_file,
  ]) {
    if (typeof value !== "string" || !value.trim()) {
      continue;
    }
    const target = resolveAcpToolCallPath(value, options);
    const key = displayPathKey(target, volumeRoot);
    if (!diffs.has(key)) {
      paths.set(key, target);
    }
    const windowsPath = isWindowsDisplayPath(target, volumeRoot);
    const directoryHint = /(?:^|\/)\.{1,2}$|\/$/.test(
      windowsPath ? value.replaceAll("\\", "/") : value,
    );
    if (event.kind === "delete" && !directories.has(key)) {
      explicit.add(key);
    } else if (directoryHint) {
      directories.add(key);
    }
  }
  for (const key of paths.keys()) {
    for (const parent of parentPaths(key)) {
      if (!explicit.has(parent)) {
        paths.delete(parent);
      }
    }
  }
  return { paths, directories, explicit };
}

function fileChangeDisplayPaths(
  call: AcpPermissionToolCall,
  options: AcpToolCallPathOptions,
): string[] {
  const current = displayCandidates(call, options);
  const started = call.startedToolCall;
  const requestId = call.requestToolCallId ?? call.toolCallId;
  const bound =
    started?.toolCallId === requestId &&
    classifyAcpToolCallOperation(started, options).kind === "file_change"
      ? displayCandidates(started, options)
      : undefined;
  const { paths, directories, explicit } =
    current.paths.size || !bound ? current : bound;
  const children = new Map<string, string[]>();
  for (const [key, file] of bound?.paths ?? []) {
    if (bound?.directories.has(key) && !bound.explicit.has(key)) {
      continue;
    }
    for (const parent of parentPaths(key)) {
      if (paths.has(parent)) {
        const files = children.get(parent) ?? [];
        files.push(file);
        children.set(parent, files);
      }
    }
  }
  return [...paths].flatMap(([key, value]) => {
    if (explicit.has(key)) {
      return [value];
    }
    return children.get(key) ?? (directories.has(key) ? [] : [value]);
  });
}

function* parentPaths(key: string) {
  for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) {
    yield key.slice(0, i);
  }
}

export function buildAcpPermissionInteractionPayload(args: {
  toolCall: AcpPermissionToolCall | undefined;
  options: readonly { kind: AcpPermissionOptionKind }[];
  cwd?: string | undefined;
  classifyToolCall?: AcpDialectToolCallClassifier | undefined;
}): PendingInteractionPayload {
  const toolCall = args.toolCall;
  const pathOptions = { cwd: args.cwd };
  const availableDecisions = buildAcpApprovalDecisions(args.options);
  const reason = permissionReason(toolCall) ?? null;
  const operation = toolCall
    ? classifyAcpPermission(toolCall, pathOptions)
    : undefined;
  if (toolCall && operation?.kind === "file_change") {
    const ownPaths = extractAcpToolCallPaths(toolCall, pathOptions);
    return {
      kind: "approval",
      fileChangePaths: fileChangeDisplayPaths(toolCall, pathOptions),
      subject: {
        kind: "file_change",
        itemId: toolCall.toolCallId,
        writeScope: resolveAcpFileChangeWriteScope(
          ownPaths.length > 0 ? ownPaths : operation.paths,
        ),
        sessionGrant: null,
      },
      reason,
      availableDecisions,
    };
  }
  if (toolCall && operation?.kind === "command") {
    return {
      kind: "approval",
      subject: {
        kind: "command",
        itemId: toolCall.toolCallId,
        command: operation.command,
        cwd: null,
        actions: [{ type: "unknown", command: operation.command }],
        sessionGrant: null,
      },
      reason,
      availableDecisions,
    };
  }
  return {
    kind: "approval",
    subject: buildToolUseSubject(toolCall, pathOptions, args.classifyToolCall),
    reason,
    availableDecisions,
  };
}

export function resolveAcpPermissionDecision(args: {
  payload: PendingInteractionPayload;
  resolution: PendingInteractionResolution;
}): AcpPermissionResponse | null {
  if (
    !isApprovalPendingInteractionPayload(args.payload) ||
    !isApprovalPendingInteractionResolution(args.resolution)
  ) {
    return null;
  }
  return { decision: args.resolution.decision };
}

export function acpSessionGrantKey(
  payload: PendingInteractionPayload,
): string | null {
  if (!isApprovalPendingInteractionPayload(payload)) {
    return null;
  }
  const { itemId: _itemId, ...grant } = payload.subject;
  return JSON.stringify(grant);
}
