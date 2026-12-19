import { readFile } from "node:fs/promises";
import { basename, isAbsolute, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createBuiltinPlanCommandTextInput,
  permissionModeInputSchema,
  type PermissionMode,
  type PromptInput,
  serviceTierSchema,
  type ServiceTier,
  threadParentNotificationsSchema,
  type ThreadParentNotifications,
} from "@bb/domain";
import { DEFAULT_THREAD_WAIT_TIMEOUT_MS } from "@bb/sdk";
import type { BbSdk } from "@bb/sdk/node";
import type { Command } from "commander";
import { collectOption } from "../helpers.js";
import { parseDurationMs } from "../../duration.js";

export const THREAD_WAIT_EXIT_CODE_TIMEOUT = 2;
export const THREAD_WAIT_EXIT_CODE_INVALID_REQUEST = 3;
export const THREAD_WAIT_EXIT_CODE_UNREACHABLE = 4;
export const DEFAULT_THREAD_WAIT_TIMEOUT_SECONDS =
  DEFAULT_THREAD_WAIT_TIMEOUT_MS / 1000;

export const SERVICE_TIER_HELP =
  "Service tier id the provider lists for the model, such as default or fast (see `bb provider models`)";
export const PERMISSION_MODE_HELP =
  "Permission mode: accept-edits, auto, or full";
export const PARENT_NOTIFICATIONS_HELP =
  "Which turn outcomes wake the parent thread: auto (every outcome), stuck (failed, interrupted, or blocked on an approval or question), or off";
export const PLAN_HELP =
  "Send the message as the provider's /plan action so the agent proposes a plan for approval before executing";

export function parseInputGroupIndex(
  value: string | undefined,
  sequence: number | undefined,
) {
  if (value === undefined) return undefined;
  const index = Number(value);
  if (
    !/^\d+$/u.test(value) ||
    !Number.isSafeInteger(index) ||
    sequence === undefined
  ) {
    throw new Error(
      "--input-group-index requires a non-negative index and a message sequence",
    );
  }
  return index;
}

export function parseParentNotifications(
  value: string | undefined,
): ThreadParentNotifications | undefined {
  return value === undefined
    ? undefined
    : threadParentNotificationsSchema.parse(value);
}

export interface PromptAttachmentOptions {
  file: string[];
  image: string[];
}

export function addPromptAttachmentOptions(command: Command): Command {
  const help =
    "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)";
  return command
    .option("--file <path>", help, collectOption, [])
    .option("--image <path>", help, collectOption, []);
}

export function promptTextInput(message: string, plan?: boolean): PromptInput {
  return plan
    ? createBuiltinPlanCommandTextInput(message)
    : { type: "text", text: message, mentions: [] };
}

function resolveClientAttachmentPath(pathOrToken: string): string | null {
  if (isAbsolute(pathOrToken) || win32.isAbsolute(pathOrToken)) {
    return pathOrToken;
  }
  if (!pathOrToken.toLowerCase().startsWith("file:")) {
    return null;
  }
  try {
    return fileURLToPath(pathOrToken);
  } catch {
    throw new Error(`Invalid client attachment URL '${pathOrToken}'.`);
  }
}

function clientAttachmentFilename(clientPath: string): string {
  const filename = win32.isAbsolute(clientPath)
    ? win32.basename(clientPath)
    : basename(clientPath);
  if (filename.length === 0) {
    throw new Error(`Attachment path '${clientPath}' has no filename.`);
  }
  return filename;
}

function inferPngMimeType(bytes: Uint8Array): "image/png" | undefined {
  return bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
    ? "image/png"
    : undefined;
}

async function clientAttachmentMimeType(
  clientPath: string,
  bytes: Uint8Array,
): Promise<string> {
  const { default: mimeTypes } = await import("mime-types");
  const inferred = mimeTypes.lookup(clientPath);
  return typeof inferred === "string"
    ? inferred
    : (inferPngMimeType(bytes) ?? "application/octet-stream");
}

export async function preparePromptInputs(args: {
  sdk: BbSdk;
  target: { projectId: string } | { threadId: string };
  message: string | undefined;
  attachments: PromptAttachmentOptions;
  plan?: boolean;
}): Promise<PromptInput[]> {
  const input: PromptInput[] = [];
  if (args.message !== undefined) {
    input.push(promptTextInput(args.message, args.plan));
  }
  for (const path of args.attachments.file) {
    input.push({ type: "localFile", path });
  }
  for (const path of args.attachments.image) {
    input.push({ type: "localImage", path });
  }
  const clientPaths = input.map((item) =>
    item.type === "localImage" || item.type === "localFile"
      ? resolveClientAttachmentPath(item.path)
      : null,
  );
  if (clientPaths.every((path) => path === null)) {
    return input;
  }

  const projectId =
    "projectId" in args.target
      ? args.target.projectId
      : (await args.sdk.threads.get({ threadId: args.target.threadId }))
          .projectId;
  const uploadedPathByClientPath = new Map<string, Promise<string>>();
  const upload = (clientPath: string): Promise<string> => {
    const existing = uploadedPathByClientPath.get(clientPath);
    if (existing) return existing;
    const pending = (async () => {
      const bytes = await readFile(clientPath);
      const filename = clientAttachmentFilename(clientPath);
      const uploaded = await args.sdk.projects.attachments.upload({
        clientFile: bytes,
        filename,
        mimeType: await clientAttachmentMimeType(clientPath, bytes),
        projectId,
      });
      return uploaded.path;
    })();
    uploadedPathByClientPath.set(clientPath, pending);
    return pending;
  };

  return Promise.all(
    input.map(async (item, index) => {
      const clientPath = clientPaths[index];
      return (item.type === "localImage" || item.type === "localFile") &&
        clientPath
        ? { ...item, path: await upload(clientPath) }
        : item;
    }),
  );
}

export function parseThreadWaitTimeoutMs(value: string | undefined): number {
  if (value === undefined) return DEFAULT_THREAD_WAIT_TIMEOUT_MS;
  return parseDurationMs({
    allowZero: true,
    defaultUnit: "s",
    label: "--timeout",
    value,
  });
}

export function parseServiceTier(
  value: string | undefined,
): ServiceTier | undefined {
  if (value === undefined) return undefined;
  const parsed = serviceTierSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  throw new Error(
    `Invalid service tier '${value}'. Expected a tier id the provider lists, such as default or fast.`,
  );
}

export function parsePermissionMode(
  value: string | undefined,
): PermissionMode | undefined {
  if (value === undefined) return undefined;
  const parsed = permissionModeInputSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  throw new Error(
    `Invalid permission mode '${value}'. Expected accept-edits, auto, or full.`,
  );
}
