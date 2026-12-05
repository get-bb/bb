import { useEffect, useMemo } from "react";
import type { RealtimeSubscriptionTarget } from "@bb/server-contract";
import { wsManager } from "@/lib/ws";

interface RealtimeSubscriptionOptions {
  enabled?: boolean;
}

const THREAD_LIST_TARGET = {
  kind: "thread-list",
} satisfies RealtimeSubscriptionTarget;
const PROJECT_LIST_TARGET = {
  kind: "project-list",
} satisfies RealtimeSubscriptionTarget;
const ENVIRONMENT_LIST_TARGET = {
  kind: "environment-list",
} satisfies RealtimeSubscriptionTarget;
const HOST_LIST_TARGET = {
  kind: "host-list",
} satisfies RealtimeSubscriptionTarget;
const SYSTEM_TARGET = { kind: "system" } satisfies RealtimeSubscriptionTarget;

function useRealtimeSubscription(
  target: RealtimeSubscriptionTarget | null,
  options?: RealtimeSubscriptionOptions,
): void {
  const enabled = options?.enabled ?? true;

  useEffect(() => {
    if (!enabled || !target) {
      return;
    }

    wsManager.subscribe(target);
    return () => {
      wsManager.unsubscribe(target);
    };
  }, [enabled, target]);
}

export function useThreadDetailRealtimeSubscription(
  threadId: string | null | undefined,
  options?: RealtimeSubscriptionOptions,
): void {
  const target = useMemo<RealtimeSubscriptionTarget | null>(
    () => (threadId ? { kind: "thread-detail", threadId } : null),
    [threadId],
  );
  useRealtimeSubscription(target, options);
}

interface ThreadTimelineRealtimeSubscriptionOptions {
  deferContent: boolean;
  enabled: boolean;
  segmentLimit: number | null;
}

export function useThreadTimelineRealtimeSubscription(
  threadId: string,
  options: ThreadTimelineRealtimeSubscriptionOptions,
): void {
  const { deferContent, enabled, segmentLimit } = options;
  const target = useMemo<RealtimeSubscriptionTarget | null>(
    () =>
      threadId
        ? { kind: "thread-timeline", threadId, segmentLimit, deferContent }
        : null,
    [deferContent, segmentLimit, threadId],
  );
  useRealtimeSubscription(target, { enabled });
}

export function useEnvironmentDetailRealtimeSubscription(
  environmentId: string | null | undefined,
  options?: RealtimeSubscriptionOptions,
): void {
  const target = useMemo<RealtimeSubscriptionTarget | null>(
    () =>
      environmentId ? { kind: "environment-detail", environmentId } : null,
    [environmentId],
  );
  useRealtimeSubscription(target, options);
}

export function useEnvironmentDetailRealtimeSubscriptions(
  environmentIds: readonly string[],
  options?: RealtimeSubscriptionOptions,
): void {
  const enabled = options?.enabled ?? true;
  const key = environmentIds.join("\n");

  useEffect(() => {
    if (!enabled || key === "") {
      return;
    }
    const targets = key
      .split("\n")
      .map((environmentId): RealtimeSubscriptionTarget => ({
        kind: "environment-detail",
        environmentId,
      }));
    for (const target of targets) {
      wsManager.subscribe(target);
    }
    return () => {
      for (const target of targets) {
        wsManager.unsubscribe(target);
      }
    };
  }, [enabled, key]);
}

export function useProjectDetailRealtimeSubscription(
  projectId: string | null | undefined,
  options?: RealtimeSubscriptionOptions,
): void {
  const target = useMemo<RealtimeSubscriptionTarget | null>(
    () => (projectId ? { kind: "project-detail", projectId } : null),
    [projectId],
  );
  useRealtimeSubscription(target, options);
}

export function useThreadListRealtimeSubscription(
  options?: RealtimeSubscriptionOptions,
): void {
  useRealtimeSubscription(THREAD_LIST_TARGET, options);
}

export function useProjectListRealtimeSubscription(
  options?: RealtimeSubscriptionOptions,
): void {
  useRealtimeSubscription(PROJECT_LIST_TARGET, options);
}

export function useEnvironmentListRealtimeSubscription(
  options?: RealtimeSubscriptionOptions,
): void {
  useRealtimeSubscription(ENVIRONMENT_LIST_TARGET, options);
}

export function useHostListRealtimeSubscription(
  options?: RealtimeSubscriptionOptions,
): void {
  useRealtimeSubscription(HOST_LIST_TARGET, options);
}

export function useSystemRealtimeSubscription(
  options?: RealtimeSubscriptionOptions,
): void {
  useRealtimeSubscription(SYSTEM_TARGET, options);
}
