import type {
  AiServiceSelection,
  AiServiceStatus,
  AiTask,
  AiTextTask,
  JsonObject,
} from "@bb/domain";
import { cleanGeneratedLine } from "./ai-reply.js";
import {
  aiServiceKey,
  aiServiceSupportsTask,
  type AiHost,
  type Model,
} from "./host.js";

const AI_TASK_TIMEOUT_MS: Record<AiTask, number> = {
  "thread-title": 8_000,
  "commit-message": 8_000,
  voice: 70_000,
};

type AiTaskFailureReason =
  | "off"
  | "unavailable"
  | "timeout"
  | "failed"
  | "cancelled";

export type AiTaskOutcome<T> =
  | {
      ok: true;
      value: T;
      service: Model;
      durationMs: number;
    }
  | {
      ok: false;
      reason: AiTaskFailureReason;
      message: string;
      durationMs: number;
    };

interface RunAiTaskArgs<T> {
  task: AiTask;
  label: string;
  logContext?: JsonObject;
  timeoutMs?: number;
  signal?: AbortSignal;
  call: (service: Model, signal: AbortSignal) => Promise<T>;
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

export function orderedAiServices(deps: AiHost): Model[] {
  return deps.models
    .list()
    .sort(
      (a, b) =>
        Number(b.pluginId === "bb-ai") - Number(a.pluginId === "bb-ai") ||
        compareIds(a.pluginId, b.pluginId) ||
        compareIds(a.id, b.id),
    );
}

function automaticAiServices(deps: AiHost, task: AiTask): Model[] {
  return orderedAiServices(deps).filter((service) =>
    aiServiceSupportsTask(service, task),
  );
}

function selectedAiService(
  deps: AiHost,
  task: AiTask,
  selection: Extract<AiServiceSelection, { mode: "service" }>,
): Model | null {
  const service = deps.models.get(selection);
  return service !== null && aiServiceSupportsTask(service, task)
    ? service
    : null;
}

function aiTaskServices(
  deps: AiHost,
  task: AiTask,
  selection: AiServiceSelection,
): Model[] {
  if (selection.mode === "off") return [];
  if (selection.mode === "automatic") return automaticAiServices(deps, task);
  const service = selectedAiService(deps, task, selection);
  return service === null ? [] : [service];
}

export function catalogTaskAvailable(deps: AiHost, task: AiTask): boolean {
  const selection = deps.selections()[task];
  return aiTaskServices(deps, task, selection).some(
    (service) => deps.models.peekStatus(aiServiceKey(service))?.ready === true,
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

function skipMessage(service: Model, status: AiServiceStatus): string | null {
  return status.ready ? null : `${service.displayName}: ${status.message}`;
}

async function runAiTask<T>(
  deps: AiHost,
  args: RunAiTaskArgs<T>,
): Promise<AiTaskOutcome<T>> {
  const startedAt = Date.now();
  const selection = deps.selections()[args.task];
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
    const lifetime = deps.models.lifetime(service);
    if (!lifetime) continue;
    const signal = args.signal
      ? AbortSignal.any([args.signal, lifetime])
      : lifetime;
    if (signal.aborted) return fail("cancelled", REQUEST_CANCELLED_MESSAGE);
    const status = await abortable(
      deps.models.status(aiServiceKey(service)),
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
          { ...fields, ...deps.errorFields(error) },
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
  deps: AiHost,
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
  deps: AiHost,
  args: TranscribeVoiceInputArgs & { timeoutMs?: number },
) {
  if (args.file.size === 0) {
    throw deps.invalid("Audio file must not be empty");
  }
  if (args.file.size > VOICE_TRANSCRIPTION_MAX_BYTES) {
    throw deps.invalid("Audio file exceeds 25MB limit");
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
