import type { RetryDiagnostic } from "./diagnostic.js";
import type { RetryAvailability } from "./availability.js";
import {
  DEFAULT_MAXIMUM_WAIT_MS,
  decideRetry,
  isRateLimitFailure,
  type RetryFailure,
} from "./retry-policy.js";

export function maximumWaitMs(value: string): number | null {
  switch (value) {
    case "6 hours":
      return DEFAULT_MAXIMUM_WAIT_MS;
    case "24 hours":
      return 24 * 60 * 60 * 1_000;
    case "No limit":
      return null;
    default:
      throw new Error(
        `Unsupported maximum provider retry wait: ${String(value)}`,
      );
  }
}

export const maximumWaitSetting = {
  type: "select",
  label: "Maximum automatic wait",
  description:
    "Do not schedule a subscription-limit retry when its reset is farther away than this.",
  options: ["6 hours", "24 hours", "No limit"],
  default: "6 hours",
} as const;

interface Source {
  availability(
    input: { threadId: string; requestId: string },
    options: { signal: AbortSignal },
  ): Promise<RetryAvailability>;
}
export function retryHandler(ports: {
  maximumWait(): number | null;
  sources(): Promise<readonly Source[]>;
  log: { info(message: string): void; warn(message: string): void };
  record(key: string, value: RetryDiagnostic): Promise<void>;
  retry(
    threadId: string,
    input: { turnRequestId: string; sendAt: number; reason: string },
  ): Promise<unknown>;
}) {
  return async (event: RetryFailure) => {
    let availability: RetryAvailability = { kind: "not-routed" };
    if (isRateLimitFailure(event)) {
      const sources = await ports.sources();
      for (const source of sources) {
        try {
          const result = await source.availability(
            { threadId: event.threadId, requestId: event.requestId },
            { signal: AbortSignal.timeout(5_000) },
          );
          if (result.kind !== "not-routed") {
            availability = result;
            break;
          }
        } catch (error) {
          ports.log.warn(
            `Retry availability failed for ${event.threadId}: ${String(error)}`,
          );
          availability = {
            kind: "unavailable",
            reason: "source-unavailable",
          };
        }
      }
    }
    const decision = decideRetry({
      availability,
      failure: event,
      maximumWaitMs: ports.maximumWait(),
      now: Date.now(),
      random: Math.random(),
    });
    const recordDecision = () =>
      ports.record(`decision:${event.threadId}`, {
        requestId: event.requestId,
        observedAt: Date.now(),
        availability,
        decision,
      });
    if (decision.kind === "decline") {
      await recordDecision();
      ports.log.info(
        `Automatic retry skipped for ${event.threadId}: ${decision.reason}${availability.kind === "unavailable" ? ` (${availability.reason})` : ""}.`,
      );
      return;
    }
    await ports.retry(event.threadId, {
      turnRequestId: event.requestId,
      sendAt: decision.sendAt,
      reason: decision.reason,
    });
    await recordDecision();
  };
}
