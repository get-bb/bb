import { ApiError } from "../../errors.js";
import { getAiServiceSelections } from "@bb/db";
import type {
  AiServiceSelection,
  AiServiceStatus,
  AiTask,
  AiTextTask,
  JsonObject,
} from "@bb/domain";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { cleanGeneratedLine } from "./ai-reply.js";
import {
  aiServiceKey,
  aiServiceSupportsTask,
  type AiServiceRegistration,
} from "./ai-service-registry.js";

export const AI_TASK_TIMEOUT_MS: Record<AiTask, number> = {
  "thread-title": 8_000,
  "commit-message": 8_000,
  voice: 70_000,
};

export type AiTaskFailureReason =
  | "off"
  | "unavailable"
  | "timeout"
  | "failed"
  | "cancelled";

export type AiTaskOutcome<T> =
  | {
      ok: true;
      value: T;
      service: AiServiceRegistration;
      durationMs: number;
    }
  | {
      ok: false;
      reason: AiTaskFailureReason;
      message: string;
      durationMs: number;
    };

export type AiTaskDeps = Pick<
  LoggedWorkSessionDeps,
  "aiServices" | "db" | "logger"
> & {
  config: Pick<LoggedWorkSessionDeps["config"], "isDevelopment">;
};

interface RunAiTaskArgs<T> {
  task: AiTask;
  label: string;
  logContext?: JsonObject;
  timeoutMs?: number;
  signal?: AbortSignal;
  call: (service: AiServiceRegistration, signal: AbortSignal) => Promise<T>;
  accept: (value: T) => T | null;
}

const REQUEST_CANCELLED_MESSAGE = "The request was cancelled";

class AiTaskTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms`);
    this.name = "AiTaskTimeoutError";
  }
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function orderedAiServices(
  deps: Pick<AiTaskDeps, "aiServices">,
): AiServiceRegistration[] {
  return deps.aiServices
    .list()
    .sort(
      (a, b) =>
        Number(b.pluginId === "bb-ai") - Number(a.pluginId === "bb-ai") ||
        compareIds(a.pluginId, b.pluginId) ||
        compareIds(a.id, b.id),
    );
}

export function automaticAiServices(
  deps: Pick<AiTaskDeps, "aiServices">,
  task: AiTask,
): AiServiceRegistration[] {
  return orderedAiServices(deps).filter((service) =>
    aiServiceSupportsTask(service, task),
  );
}

export function selectedAiService(
  deps: Pick<AiTaskDeps, "aiServices">,
  task: AiTask,
  selection: Extract<AiServiceSelection, { mode: "service" }>,
): AiServiceRegistration | null {
  const service = deps.aiServices.get(selection);
  return service !== null && aiServiceSupportsTask(service, task)
    ? service
    : null;
}

export function aiTaskServices(
  deps: Pick<AiTaskDeps, "aiServices">,
  task: AiTask,
  selection: AiServiceSelection,
): AiServiceRegistration[] {
  if (selection.mode === "off") return [];
  if (selection.mode === "automatic") return automaticAiServices(deps, task);
  const service = selectedAiService(deps, task, selection);
  return service === null ? [] : [service];
}

export function catalogTaskAvailable(
  deps: Pick<AiTaskDeps, "aiServices" | "db">,
  task: AiTask,
): boolean {
  const selection = getAiServiceSelections(deps.db)[task];
  return aiTaskServices(deps, task, selection).some(
    (service) =>
      deps.aiServices.peekStatus(aiServiceKey(service))?.ready === true,
  );
}

function linkedSignal(
  timeoutMs: number,
  parent: AbortSignal | undefined,
): { signal: AbortSignal; dispose(): void; timedOut(): boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new AiTaskTimeoutError(timeoutMs));
  }, timeoutMs);
  timer.unref();
  const onParentAbort = (): void => controller.abort(parent?.reason);
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener("abort", onParentAbort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function skipMessage(
  service: AiServiceRegistration,
  status: AiServiceStatus,
): string | null {
  return status.ready ? null : `${service.displayName}: ${status.message}`;
}

export async function runAiTask<T>(
  deps: AiTaskDeps,
  args: RunAiTaskArgs<T>,
): Promise<AiTaskOutcome<T>> {
  const startedAt = Date.now();
  const selection = getAiServiceSelections(deps.db)[args.task];
  const fail = (
    reason: AiTaskFailureReason,
    message: string,
  ): AiTaskOutcome<T> => ({
    ok: false,
    reason,
    message,
    durationMs: Date.now() - startedAt,
  });
  if (selection.mode === "off") {
    return fail("off", "Turned off in Settings → AI services");
  }
  if (args.signal?.aborted) {
    return fail("cancelled", REQUEST_CANCELLED_MESSAGE);
  }
  const services = aiTaskServices(deps, args.task, selection);
  if (services.length === 0) {
    return fail(
      "unavailable",
      selection.mode === "service"
        ? `The selected AI service "${selection.serviceId}" is not loaded`
        : "No AI service is available",
    );
  }
  const timeoutMs = args.timeoutMs ?? AI_TASK_TIMEOUT_MS[args.task];
  let last: { reason: AiTaskFailureReason; message: string } = {
    reason: "unavailable",
    message: "No AI service is ready",
  };
  for (const service of services) {
    const lifetime = deps.aiServices.lifetime(service);
    if (!lifetime) continue;
    const signal = args.signal
      ? AbortSignal.any([args.signal, lifetime])
      : lifetime;
    if (signal.aborted) return fail("cancelled", REQUEST_CANCELLED_MESSAGE);
    const status = await abortable(
      deps.aiServices.status(aiServiceKey(service)),
      signal,
    ).catch((error: unknown) => {
      if (!signal.aborted) throw error;
      return null;
    });
    if (!status || signal.aborted)
      return fail("cancelled", REQUEST_CANCELLED_MESSAGE);
    const skipped = skipMessage(service, status);
    if (skipped !== null) {
      last = { reason: "unavailable", message: skipped };
      continue;
    }
    const link = linkedSignal(timeoutMs, signal);
    const fields = {
      task: args.task,
      serviceId: service.id,
      pluginId: service.pluginId,
      ...args.logContext,
    };
    try {
      const raw = await abortable(
        Promise.resolve().then(() => {
          link.signal.throwIfAborted();
          return args.call(service, link.signal);
        }),
        link.signal,
      );
      link.signal.throwIfAborted();
      const value = args.accept(raw);
      if (value !== null) {
        return {
          ok: true,
          value,
          service,
          durationMs: Date.now() - startedAt,
        };
      }
      last = {
        reason: "failed",
        message: `${service.displayName} returned an empty reply`,
      };
      deps.logger.warn(fields, `${args.label} returned an empty reply`);
    } catch (error) {
      if (signal.aborted) {
        last = { reason: "cancelled", message: REQUEST_CANCELLED_MESSAGE };
        deps.logger.info(fields, `${args.label} was cancelled`);
        break;
      }
      if (link.timedOut()) {
        last = {
          reason: "timeout",
          message: `${service.displayName} timed out after ${timeoutMs}ms`,
        };
        deps.logger.info({ ...fields, timeoutMs }, `${args.label} timed out`);
      } else {
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : "Request failed";
        last = {
          reason: "failed",
          message: `${service.displayName}: ${message}`,
        };
        deps.logger.warn(
          { ...fields, ...runtimeErrorLogFields(deps.config, error) },
          `${args.label} failed`,
        );
      }
    } finally {
      link.dispose();
    }
  }
  return fail(last.reason, last.message);
}

export function runCatalogTextTask(
  deps: AiTaskDeps,
  args: {
    task: AiTextTask;
    label: string;
    prompt: string;
    logContext?: JsonObject;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<AiTaskOutcome<string>> {
  return runAiTask(deps, {
    task: args.task,
    label: args.label,
    ...(args.logContext === undefined ? {} : { logContext: args.logContext }),
    ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
    ...(args.signal === undefined ? {} : { signal: args.signal }),
    call: (service, signal) => {
      if (service.complete === null) {
        throw new Error("This service does not answer text prompts");
      }
      return service.complete(args.prompt, { signal });
    },
    accept: (raw) => (typeof raw === "string" ? cleanGeneratedLine(raw) : null),
  });
}

interface TranscribeVoiceInputArgs {
  file: File;
  prompt?: string;
  signal: AbortSignal;
}

const VOICE_TRANSCRIPTION_MAX_BYTES = 25 * 1024 * 1024;

function trimPrompt(prompt: string | undefined): string | null {
  const trimmed = prompt?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export async function runCatalogVoiceTask(
  deps: AiTaskDeps,
  args: TranscribeVoiceInputArgs & { timeoutMs?: number },
) {
  if (args.file.size === 0) {
    throw new ApiError(400, "invalid_request", "Audio file must not be empty");
  }
  if (args.file.size > VOICE_TRANSCRIPTION_MAX_BYTES) {
    throw new ApiError(400, "invalid_request", "Audio file exceeds 25MB limit");
  }

  const hint = trimPrompt(args.prompt);
  return runAiTask(deps, {
    task: "voice",
    label: "Voice transcription",
    signal: args.signal,
    timeoutMs: args.timeoutMs,
    call: (service, signal) => {
      if (service.transcribe === null) {
        throw new Error("This service does not transcribe audio");
      }
      return service.transcribe(args.file, { signal, hint });
    },
    accept: (raw) => (typeof raw === "string" ? raw.trim() : null),
  });
}
