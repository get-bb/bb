import type {
  AiServiceSelection,
  AiServiceSelections,
  AiTask,
} from "@bb/domain";
import {
  aiServiceKey,
  aiServiceSupportsTask,
  type AiServiceRegistration,
  type AiServiceRegistry,
} from "./registry.js";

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

export interface AiTaskEnv {
  readonly registry: AiServiceRegistry;
  selections(): AiServiceSelections;
  readonly log: { info(message: string): void; warn(message: string): void };
}

interface RunAiTaskArgs<T> {
  task: AiTask;
  label: string;
  log?: Readonly<Record<string, string>>;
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
  registry: AiServiceRegistry,
): AiServiceRegistration[] {
  return registry
    .list()
    .sort(
      (a, b) =>
        Number(b.pluginId === "bb-ai") - Number(a.pluginId === "bb-ai") ||
        compareIds(a.pluginId, b.pluginId) ||
        compareIds(a.id, b.id),
    );
}

export function automaticAiServices(
  env: AiTaskEnv,
  task: AiTask,
): AiServiceRegistration[] {
  return orderedAiServices(env.registry).filter((service) =>
    aiServiceSupportsTask(service, task),
  );
}

export function selectedAiService(
  env: AiTaskEnv,
  task: AiTask,
  selection: Extract<AiServiceSelection, { mode: "service" }>,
): AiServiceRegistration | null {
  const service = env.registry.get(selection);
  return service !== null && aiServiceSupportsTask(service, task)
    ? service
    : null;
}

export function aiTaskServices(
  env: AiTaskEnv,
  task: AiTask,
  selection: AiServiceSelection,
): AiServiceRegistration[] {
  if (selection.mode === "off") return [];
  if (selection.mode === "automatic") return automaticAiServices(env, task);
  const service = selectedAiService(env, task, selection);
  return service === null ? [] : [service];
}

export function isAiTaskAvailable(env: AiTaskEnv, task: AiTask): boolean {
  const selection = env.selections()[task];
  return aiTaskServices(env, task, selection).some(
    (service) => env.registry.peekStatus(aiServiceKey(service))?.ready === true,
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

export async function runAiTask<T>(
  env: AiTaskEnv,
  args: RunAiTaskArgs<T>,
): Promise<AiTaskOutcome<T>> {
  const startedAt = Date.now();
  const selection = env.selections()[args.task];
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
  const services = aiTaskServices(env, args.task, selection);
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
    const status = await env.registry.status(aiServiceKey(service));
    if (!status.ready) {
      last = {
        reason: "unavailable",
        message: `${service.displayName}: ${status.message}`,
      };
      continue;
    }
    if (args.signal?.aborted) {
      last = { reason: "cancelled", message: REQUEST_CANCELLED_MESSAGE };
      break;
    }
    const link = linkedSignal(timeoutMs, args.signal);
    const where = Object.entries({
      task: args.task,
      service: `${service.pluginId}/${service.id}`,
      ...args.log,
    })
      .map(([name, value]) => `${name}=${value}`)
      .join(" ");
    try {
      const raw = await abortable(
        Promise.resolve().then(() => args.call(service, link.signal)),
        link.signal,
      );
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
      env.log.warn(`${args.label} returned an empty reply (${where})`);
    } catch (error) {
      if (args.signal?.aborted) {
        last = { reason: "cancelled", message: REQUEST_CANCELLED_MESSAGE };
        env.log.info(`${args.label} was cancelled (${where})`);
        break;
      }
      if (link.timedOut()) {
        last = {
          reason: "timeout",
          message: `${service.displayName} timed out after ${timeoutMs}ms`,
        };
        env.log.info(`${args.label} timed out after ${timeoutMs}ms (${where})`);
      } else {
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : "Request failed";
        last = {
          reason: "failed",
          message: `${service.displayName}: ${message}`,
        };
        env.log.warn(`${args.label} failed: ${message} (${where})`);
      }
    } finally {
      link.dispose();
    }
  }
  return fail(last.reason, last.message);
}
