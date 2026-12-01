import { useEffect, useState } from "react";
import { z } from "zod";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import { createLastKnownCache } from "@/lib/last-known-cache";
import {
  type LocalHostDaemonAccessState,
  viewerIsOnThisComputer,
} from "@/lib/local-host-daemon-access";

const LOCAL_HOST_DAEMON_ACCESS_STATES = [
  "available",
  "denied",
  "permission-required",
  "unavailable",
  "unsupported",
] as const satisfies readonly LocalHostDaemonAccessState[];

const localOpenTargetAccessSchema = z.object({
  accessState: z.enum(LOCAL_HOST_DAEMON_ACCESS_STATES),
  hasDaemon: z.boolean(),
});

export type LocalOpenTargetAccess = z.infer<typeof localOpenTargetAccessSchema>;

const localOpenTargetAccessCache = createLastKnownCache({
  prefix: "bb.local-open-target-access",
  version: "1",
  schema: localOpenTargetAccessSchema,
});

const LOCAL_OPEN_TARGET_ACCESS_KEY = localOpenTargetAccessCache.key("all");

function firstVisitLocalOpenTargetAccess(): LocalOpenTargetAccess {
  const onThisComputer = viewerIsOnThisComputer({
    hostname: typeof window === "undefined" ? null : window.location.hostname,
    isDesktop: getBbDesktopInfo() !== null,
  });
  return onThisComputer
    ? { accessState: "available", hasDaemon: true }
    : { accessState: "permission-required", hasDaemon: false };
}

export function useSettledLocalOpenTargetAccess({
  accessState,
  hasDaemon,
  pending,
}: LocalOpenTargetAccess & { pending: boolean }): LocalOpenTargetAccess {
  const [remembered] = useState(
    () =>
      localOpenTargetAccessCache.read(LOCAL_OPEN_TARGET_ACCESS_KEY) ??
      firstVisitLocalOpenTargetAccess(),
  );
  useEffect(() => {
    if (pending) return;
    localOpenTargetAccessCache.write(LOCAL_OPEN_TARGET_ACCESS_KEY, {
      accessState,
      hasDaemon,
    });
  }, [accessState, hasDaemon, pending]);
  return pending ? remembered : { accessState, hasDaemon };
}
