import { z } from "zod";
import {
  createDirectDeviceAuth,
  redeemDevicePairing,
  type DeviceAccessRecord,
  type DeviceAccessStore,
  type DeviceCryptoDeps,
} from "../device-auth";
import {
  createScopedAbortSignal,
  probeServerRoute,
  SERVER_ROUTE_PROBE_TIMEOUT_MS,
} from "./route-selection";

const ENROLL_REQUEST_TIMEOUT_MS = 8_000;

const pairingCodeResponseSchema = z.object({
  code: z.string().min(1),
});

const credentialsListSchema = z.object({
  credentials: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.string().min(1),
      deviceBound: z.boolean(),
    }),
  ),
});

const accessSessionSchema = z.object({
  authenticated: z.boolean(),
});

export interface AutoEnrollRouteDeviceArgs {
  ownerUrl: string;
  ownerFetch: typeof fetch;
  targetRouteUrl: string;
  expectedServerId: string;
  deviceLabel: string;
  crypto: DeviceCryptoDeps;
  plainFetch: typeof fetch;
  store: DeviceAccessStore;
  signal?: AbortSignal;
  now?: () => number;
}

export type AutoEnrollRouteDeviceResult =
  | { kind: "enrolled"; record: DeviceAccessRecord }
  | { kind: "unreachable" }
  | { kind: "untrusted-target" }
  | { kind: "failed"; reason: string };

function trimmedBase(url: string): string {
  return url.replace(/\/+$/u, "");
}

export async function autoEnrollRouteDevice(
  args: AutoEnrollRouteDeviceArgs,
): Promise<AutoEnrollRouteDeviceResult> {
  const signal = args.signal ?? new AbortController().signal;
  const probe = await probeServerRoute({
    url: args.targetRouteUrl,
    expectedServerId: args.expectedServerId,
    fetchFn: args.plainFetch,
    signal,
    timeoutMs: SERVER_ROUTE_PROBE_TIMEOUT_MS,
  });
  if (probe.kind === "different-server") {
    return { kind: "untrusted-target" };
  }
  if (probe.kind !== "answered") {
    return { kind: "unreachable" };
  }

  const ownerBase = trimmedBase(args.ownerUrl);
  const mintScoped = createScopedAbortSignal(signal, ENROLL_REQUEST_TIMEOUT_MS);
  let pairingCode: string;
  try {
    const response = await args.ownerFetch(
      `${ownerBase}/api/v1/access/pairings`,
      {
        method: "POST",
        signal: mintScoped.signal,
      },
    );
    if (!response.ok) {
      return {
        kind: "failed",
        reason: `Could not mint pairing code (HTTP ${response.status})`,
      };
    }
    const parsed = pairingCodeResponseSchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!parsed.success) {
      return { kind: "failed", reason: "Unexpected pairing response" };
    }
    pairingCode = parsed.data.code;
  } catch (error) {
    return {
      kind: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    mintScoped.dispose();
  }

  const redeemed = await redeemDevicePairing({
    serverUrl: args.targetRouteUrl,
    code: pairingCode,
    label: args.deviceLabel,
    crypto: args.crypto,
    fetchImpl: args.plainFetch,
    ...(args.now === undefined ? {} : { now: args.now }),
  });
  if (!redeemed.ok) {
    return { kind: "failed", reason: redeemed.error };
  }

  const verifyScoped = createScopedAbortSignal(
    signal,
    ENROLL_REQUEST_TIMEOUT_MS,
  );
  try {
    const response = await args.ownerFetch(
      `${ownerBase}/api/v1/access/credentials`,
      {
        method: "GET",
        signal: verifyScoped.signal,
      },
    );
    if (!response.ok) {
      return {
        kind: "failed",
        reason: `Could not verify device credential (HTTP ${response.status})`,
      };
    }
    const parsed = credentialsListSchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!parsed.success) {
      return { kind: "failed", reason: "Unexpected credentials response" };
    }
    const confirmed = parsed.data.credentials.some(
      (credential) =>
        credential.id === redeemed.record.credentialId &&
        credential.kind === "device" &&
        credential.deviceBound,
    );
    if (!confirmed) {
      return { kind: "untrusted-target" };
    }
  } catch (error) {
    return {
      kind: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    verifyScoped.dispose();
  }

  let record = redeemed.record;
  const auth = createDirectDeviceAuth({
    profileId: "route-enroll",
    serverUrl: args.targetRouteUrl,
    record,
    store: {
      read: async () => null,
      write: async (_id, next) => {
        record = next;
      },
      remove: async () => {},
    },
    crypto: args.crypto,
    baseFetch: args.plainFetch,
    ...(args.now === undefined ? {} : { now: args.now }),
  });

  const sessionScoped = createScopedAbortSignal(
    signal,
    SERVER_ROUTE_PROBE_TIMEOUT_MS,
  );
  try {
    const sessionResponse = await auth.fetch(
      `${trimmedBase(args.targetRouteUrl)}/api/v1/access/session`,
      { method: "GET", signal: sessionScoped.signal },
    );
    if (!sessionResponse.ok) {
      return {
        kind: "failed",
        reason: `Enrolled credential was rejected (HTTP ${sessionResponse.status})`,
      };
    }
    const parsed = accessSessionSchema.safeParse(
      await sessionResponse.json().catch(() => null),
    );
    if (!parsed.success || !parsed.data.authenticated) {
      return {
        kind: "failed",
        reason: "Enrolled credential did not authenticate",
      };
    }
  } catch (error) {
    return {
      kind: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    sessionScoped.dispose();
  }

  await args.store.write(record.credentialId, record);
  return { kind: "enrolled", record };
}
