import {
  Component,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ExperimentalPluginActionContext,
  PluginBoundThreadAction,
  PluginThreadAction,
  PluginThreadActionEntry,
  PluginThreadActionPlacement,
  PluginThreadActionRegistration,
  PluginThreadActionRegistrationInfo,
  PluginThreadActionTarget,
  PluginThreadActionsOptions,
} from "@get-bb/plugin-sdk";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  FocusedAppNavigationSurfaceProvider,
  getFocusedAppNavigationSurface,
  useAppNavigationHost,
} from "@/lib/app-navigation-host";
import { usePluginActionContextBinder } from "@/lib/plugin-navigation-hooks";
import { compareGroupedPlacement } from "@/lib/grouped-placement";
import {
  usePluginSlotKind,
  type PluginThreadActionSlot,
} from "@/lib/plugin-slots";
import {
  ThreadActionTargetLoaders,
  useStableThreadIds,
  useThreadActionTarget,
  useThreadActionTargets,
} from "./thread-action-target";

export interface ThreadActionRegistrationRecord {
  key: string;
  instanceKey: string;
  pluginId: string;
  placement: PluginThreadActionPlacement;
  registration: PluginThreadActionRegistration<unknown>;
}

interface CollectedThreadAction {
  data: unknown;
  context: ExperimentalPluginActionContext;
}

interface ThreadActionRegistrySnapshot {
  records: readonly ThreadActionRegistrationRecord[];
  collected: ReadonlyMap<string, CollectedThreadAction>;
  requestRename: (threadId: string) => void;
}

function requestRenameUnavailable(threadId: string): void {
  console.warn(`thread actions: no rename editor for ${threadId}`);
}

let snapshot: ThreadActionRegistrySnapshot = {
  records: [],
  collected: new Map(),
  requestRename: requestRenameUnavailable,
};
const listeners = new Set<() => void>();

function setSnapshot(next: ThreadActionRegistrySnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThreadActionRegistrySnapshot {
  return snapshot;
}

function publishCollected(key: string, value: CollectedThreadAction): void {
  const current = snapshot.collected.get(key);
  if (
    current !== undefined &&
    Object.is(current.data, value.data) &&
    current.context === value.context
  ) {
    return;
  }
  const collected = new Map(snapshot.collected);
  collected.set(key, value);
  setSnapshot({ ...snapshot, collected });
}

function dropCollected(key: string): void {
  if (!snapshot.collected.has(key)) return;
  const collected = new Map(snapshot.collected);
  collected.delete(key);
  setSnapshot({ ...snapshot, collected });
}

function publishRecords(
  records: readonly ThreadActionRegistrationRecord[],
): void {
  if (
    records.length === snapshot.records.length &&
    records.every(
      (record, index) =>
        record.registration === snapshot.records[index]?.registration,
    )
  ) {
    return;
  }
  setSnapshot({ ...snapshot, records });
}

type SubscribedThreadIds = Readonly<
  Record<PluginThreadActionPlacement, readonly string[]>
>;

const subscribedThreadCounts: Record<
  PluginThreadActionPlacement,
  Map<string, number>
> = { menu: new Map(), header: new Map() };
const NO_SUBSCRIBED_THREAD_IDS: SubscribedThreadIds = { menu: [], header: [] };
let subscribedThreadIds = NO_SUBSCRIBED_THREAD_IDS;
const threadIdListeners = new Set<() => void>();

function subscribeThreadIds(listener: () => void): () => void {
  threadIdListeners.add(listener);
  return () => {
    threadIdListeners.delete(listener);
  };
}

function getSubscribedThreadIds(): SubscribedThreadIds {
  return subscribedThreadIds;
}

const THREAD_IDS_QUIET_MS = 32;
const THREAD_IDS_MAX_WAIT_MS = 100;
let threadIdsFlushTimer: ReturnType<typeof setTimeout> | null = null;
let threadIdsPendingSince: number | null = null;

function cancelThreadIdsFlush(): void {
  if (threadIdsFlushTimer !== null) clearTimeout(threadIdsFlushTimer);
  threadIdsFlushTimer = null;
  threadIdsPendingSince = null;
}

function flushSubscribedThreadIds(): void {
  cancelThreadIdsFlush();
  const settle = (placement: PluginThreadActionPlacement) => {
    const current = subscribedThreadIds[placement];
    const next = [...subscribedThreadCounts[placement].keys()].sort();
    return next.length === current.length &&
      next.every((id, index) => id === current[index])
      ? current
      : next;
  };
  const next = { menu: settle("menu"), header: settle("header") };
  if (
    next.menu === subscribedThreadIds.menu &&
    next.header === subscribedThreadIds.header
  ) {
    return;
  }
  subscribedThreadIds = next;
  for (const listener of threadIdListeners) listener();
}

function scheduleSubscribedThreadIdsFlush(): void {
  const now = performance.now();
  threadIdsPendingSince ??= now;
  if (threadIdsFlushTimer !== null) clearTimeout(threadIdsFlushTimer);
  const remaining = THREAD_IDS_MAX_WAIT_MS - (now - threadIdsPendingSince);
  threadIdsFlushTimer = setTimeout(
    flushSubscribedThreadIds,
    Math.max(0, Math.min(THREAD_IDS_QUIET_MS, remaining)),
  );
}

function retainThreadId(
  threadId: string,
  placement: PluginThreadActionPlacement,
): () => void {
  const counts = subscribedThreadCounts[placement];
  counts.set(threadId, (counts.get(threadId) ?? 0) + 1);
  scheduleSubscribedThreadIdsFlush();
  return () => {
    const count = counts.get(threadId) ?? 0;
    if (count <= 1) counts.delete(threadId);
    else counts.set(threadId, count - 1);
    scheduleSubscribedThreadIdsFlush();
  };
}

const ThreadActionSurfaceVisibleContext = createContext(true);

export function ThreadActionSurfaceVisibility({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  return (
    <ThreadActionSurfaceVisibleContext.Provider value={visible}>
      {children}
    </ThreadActionSurfaceVisibleContext.Provider>
  );
}

export function resetThreadActionRegistryForTest(): void {
  reportedFailures.clear();
  subscribedThreadCounts.menu.clear();
  subscribedThreadCounts.header.clear();
  subscribedThreadIds = NO_SUBSCRIBED_THREAD_IDS;
  cancelThreadIdsFlush();
  setSnapshot({
    records: [],
    collected: new Map(),
    requestRename: requestRenameUnavailable,
  });
}

const reportedFailures = new Set<string>();

function reportFailure(key: string, phase: string, error: unknown): void {
  const id = `${key}:${phase}`;
  if (reportedFailures.has(id)) return;
  reportedFailures.add(id);
  console.error(`thread action "${key}" failed in ${phase}`, error);
}

type ThreadActionUseData = PluginThreadActionRegistration<unknown>["useData"];

interface ThreadActionDataHostProps {
  record: ThreadActionRegistrationRecord;
  threadIds: readonly string[];
  threads: readonly PluginThreadActionTarget[];
}

function createThreadActionDataHost(useData: ThreadActionUseData) {
  if (useData === undefined) {
    return function ThreadActionDataHost({
      record,
    }: ThreadActionDataHostProps) {
      return <ThreadActionPublisher record={record} data={undefined} />;
    };
  }
  return function ThreadActionDataHost({
    record,
    threadIds,
    threads,
  }: ThreadActionDataHostProps) {
    const data = useData({ threadIds, experimental_threads: threads });
    return <ThreadActionPublisher record={record} data={data} />;
  };
}

function ThreadActionCollector({
  record,
  threadIds,
  threads,
}: {
  record: ThreadActionRegistrationRecord;
  threadIds: readonly string[];
  threads: readonly PluginThreadActionTarget[];
}) {
  const useData = record.registration.useData;
  const [dataHost, setDataHost] = useState(() => ({
    useData,
    Component: createThreadActionDataHost(useData),
  }));
  if (dataHost.useData !== useData) {
    setDataHost({ useData, Component: createThreadActionDataHost(useData) });
  }
  const { Component } = dataHost;
  return <Component record={record} threadIds={threadIds} threads={threads} />;
}

function ThreadActionPublisher({
  record,
  data,
}: {
  record: ThreadActionRegistrationRecord;
  data: unknown;
}) {
  const bind = usePluginActionContextBinder();
  const host = useAppNavigationHost();
  const context = useMemo(
    () => bind(record.pluginId, () => getFocusedAppNavigationSurface() ?? host),
    [bind, host, record.pluginId],
  );
  useLayoutEffect(() => {
    publishCollected(record.key, { data, context });
  }, [context, data, record.key]);
  useLayoutEffect(() => () => dropCollected(record.key), [record.key]);
  return null;
}

class ThreadActionCollectorBoundary extends Component<
  { registrationKey: string; children: ReactNode },
  { crashed: boolean }
> {
  override state = { crashed: false };

  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }

  override componentDidCatch(error: Error): void {
    reportFailure(this.props.registrationKey, "useData", error);
    dropCollected(this.props.registrationKey);
  }

  override render(): ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}

function useThreadActionRecords(
  coreRegistrations: readonly PluginThreadActionSlot[],
): readonly ThreadActionRegistrationRecord[] {
  const slots = usePluginSlotKind("threadActions");
  const records = [...coreRegistrations, ...slots].map((slot) => ({
    key: `${slot.pluginId}/${slot.id}`,
    instanceKey: `${slot.pluginId}/${slot.id}/${slot.generation}`,
    pluginId: slot.pluginId,
    registration: slot,
  }));
  return records
    .map((record, index) => ({ record, index }))
    .sort((left, right) =>
      compareGroupedPlacement(
        left.record.registration,
        left.index,
        right.record.registration,
        right.index,
      ),
    )
    .map(({ record }) => ({
      ...record,
      placement: record.registration.placement ?? "menu",
    }));
}

export function ThreadActionCollectors({
  coreRegistrations,
  requestRename,
}: {
  coreRegistrations: readonly PluginThreadActionSlot[];
  requestRename: (threadId: string) => void;
}) {
  const records = useThreadActionRecords(coreRegistrations);
  const threadIds = useSyncExternalStore(
    subscribeThreadIds,
    getSubscribedThreadIds,
  );
  const threads = {
    menu: useThreadActionTargets(threadIds.menu),
    header: useThreadActionTargets(threadIds.header),
  };
  const loadedThreadIds = useMemo(
    () => [...new Set([...threadIds.menu, ...threadIds.header])],
    [threadIds],
  );
  const latestRename = useRef(requestRename);
  useLayoutEffect(() => {
    latestRename.current = requestRename;
  });
  useLayoutEffect(() => {
    publishRecords(records);
  });
  useLayoutEffect(() => {
    setSnapshot({
      ...snapshot,
      requestRename: (threadId) => latestRename.current(threadId),
    });
    return () => {
      setSnapshot({ ...snapshot, requestRename: requestRenameUnavailable });
    };
  }, []);
  return (
    <FocusedAppNavigationSurfaceProvider>
      <ThreadActionTargetLoaders threadIds={loadedThreadIds} />
      {records.map((record) => (
        <PluginContext.Provider
          key={record.instanceKey}
          value={record.pluginId}
        >
          <ThreadActionCollectorBoundary registrationKey={record.key}>
            <ThreadActionCollector
              record={record}
              threadIds={threadIds[record.placement]}
              threads={threads[record.placement]}
            />
          </ThreadActionCollectorBoundary>
        </PluginContext.Provider>
      ))}
    </FocusedAppNavigationSurfaceProvider>
  );
}

function containRun(
  key: string,
  run: () => void | Promise<void>,
): Promise<void> {
  try {
    return Promise.resolve(run()).catch((error: unknown) => {
      console.error(`thread action "${key}" failed`, error);
    });
  } catch (error) {
    console.error(`thread action "${key}" failed`, error);
    return Promise.resolve();
  }
}

export function bindThreadAction(
  key: string,
  action: PluginThreadAction,
  requestRename: (threadId: string) => void,
): PluginBoundThreadAction {
  return {
    ...action,
    run: (value) =>
      containRun(key, () =>
        action.run({
          ...(value !== undefined ? { value } : {}),
          requestRename,
        }),
      ),
  };
}

function evaluateRecord(
  record: ThreadActionRegistrationRecord,
  target: ThreadActionEvaluationTarget,
  registry: ThreadActionRegistrySnapshot,
  requestRename: (threadId: string) => void,
): PluginThreadActionEntry | null {
  const input = registry.collected.get(record.key);
  if (input === undefined) return null;
  const { registration } = record;
  try {
    const action =
      target.kind === "thread"
        ? registration.item({
            ...input.context,
            thread: target.thread,
            data: input.data,
          })
        : (registration.experimental_bulkItem?.({
            ...input.context,
            threads: target.threads,
            data: input.data,
          }) ?? null);
    if (action === null) return null;
    return {
      key: record.key,
      pluginId: record.pluginId,
      group: record.registration.group,
      action: bindThreadAction(record.key, action, requestRename),
    };
  } catch (error) {
    reportFailure(
      record.key,
      target.kind === "thread" ? "item" : "experimental_bulkItem",
      error,
    );
    return null;
  }
}

type ThreadActionEvaluationTarget =
  | { kind: "thread"; thread: PluginThreadActionTarget }
  | { kind: "bulk"; threads: readonly PluginThreadActionTarget[] };

function hasPlacement(
  record: ThreadActionRegistrationRecord,
  placement: PluginThreadActionPlacement,
): boolean {
  return record.placement === placement;
}

function selectThreadActionRecords(
  registry: ThreadActionRegistrySnapshot,
  placement: PluginThreadActionPlacement,
  keys?: readonly string[],
): readonly ThreadActionRegistrationRecord[] {
  const placed = registry.records.filter((record) =>
    hasPlacement(record, placement),
  );
  if (keys === undefined) return placed;
  return keys.flatMap((key) => {
    const record = placed.find((candidate) => candidate.key === key);
    return record === undefined ? [] : [record];
  });
}

function evaluateThreadActions(
  registry: ThreadActionRegistrySnapshot,
  target: ThreadActionEvaluationTarget,
  records: readonly ThreadActionRegistrationRecord[],
  requestRename = registry.requestRename,
): PluginThreadActionEntry[] {
  return records.flatMap((record) => {
    const entry = evaluateRecord(record, target, registry, requestRename);
    return entry === null ? [] : [entry];
  });
}

interface RetainedThreadActionEntries {
  signature: string;
  entries: readonly PluginThreadActionEntry[];
  latest: Map<string, PluginBoundThreadAction>;
}

function retainThreadActionEntries(
  retained: RetainedThreadActionEntries | undefined,
  evaluated: readonly PluginThreadActionEntry[],
): RetainedThreadActionEntries {
  const signature = JSON.stringify(evaluated);
  if (retained === undefined || retained.signature !== signature) {
    const latest = new Map<string, PluginBoundThreadAction>();
    retained = {
      signature,
      latest,
      entries: evaluated.map((entry) => ({
        ...entry,
        action: {
          ...entry.action,
          run: (value) => (latest.get(entry.key) ?? entry.action).run(value),
        },
      })),
    };
  }
  for (const entry of evaluated) retained.latest.set(entry.key, entry.action);
  return retained;
}

function sameActionKeys(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((key, index) => key === right[index]))
  );
}

function createThreadEntriesReader() {
  let editor: PluginThreadActionsOptions["requestRename"];
  const requestRename = (id: string) =>
    (editor ?? getSnapshot().requestRename)(id);
  let previous:
    | {
        thread: PluginThreadActionTarget;
        placement: PluginThreadActionPlacement;
        keys: readonly string[] | undefined;
        registry: ThreadActionRegistrySnapshot;
        records: readonly ThreadActionRegistrationRecord[];
        retained: RetainedThreadActionEntries;
      }
    | undefined;

  const read = (
    thread: PluginThreadActionTarget,
    placement: PluginThreadActionPlacement,
    keys: readonly string[] | undefined,
  ) => {
    const registry = getSnapshot();
    const cached = previous;
    if (
      cached !== undefined &&
      cached.thread === thread &&
      cached.placement === placement &&
      cached.registry.records === registry.records &&
      sameActionKeys(cached.keys, keys)
    ) {
      const { collected } = cached.registry;
      if (
        collected === registry.collected ||
        cached.records.every(
          ({ key }) => collected.get(key) === registry.collected.get(key),
        )
      ) {
        cached.registry = registry;
        return cached.retained.entries;
      }
    }

    const records = selectThreadActionRecords(registry, placement, keys);
    const evaluated = evaluateThreadActions(
      registry,
      { kind: "thread", thread },
      records,
      requestRename,
    ).filter(
      (entry) => placement === "menu" || entry.action.choices === undefined,
    );
    const retained = retainThreadActionEntries(cached?.retained, evaluated);
    previous = { thread, placement, keys, registry, records, retained };
    return retained.entries;
  };
  return {
    read,
    setEditor(next: PluginThreadActionsOptions["requestRename"]) {
      editor = next;
    },
  };
}

const NO_THREAD_ACTION_ENTRIES: readonly PluginThreadActionEntry[] = [];

function useThreadEntries(
  threadId: string,
  options: PluginThreadActionsOptions | undefined,
  placement: PluginThreadActionPlacement,
): readonly PluginThreadActionEntry[] {
  const [reader] = useState(createThreadEntriesReader);
  useLayoutEffect(() => {
    reader.setEditor(options?.requestRename);
  });
  const thread = useThreadActionTarget(threadId);
  const entries = useSyncExternalStore(subscribe, () =>
    thread === null
      ? NO_THREAD_ACTION_ENTRIES
      : reader.read(thread, placement, options?.keys),
  );
  const surfaceVisible = useContext(ThreadActionSurfaceVisibleContext);
  useEffect(
    () => (surfaceVisible ? retainThreadId(threadId, placement) : undefined),
    [placement, surfaceVisible, threadId],
  );
  return entries;
}

export function useThreadActionEntries(
  thread: { id: string },
  options?: PluginThreadActionsOptions,
): readonly PluginThreadActionEntry[] {
  return useThreadEntries(thread.id, options, "menu");
}

export function useThreadHeaderActionEntries(thread: {
  id: string;
}): readonly PluginThreadActionEntry[] {
  return useThreadEntries(thread.id, undefined, "header");
}

export function useThreadBulkActionEntries(
  selection: readonly { id: string }[],
): readonly PluginThreadActionEntry[] {
  const registry = useSyncExternalStore(subscribe, getSnapshot);
  const surfaceVisible = useContext(ThreadActionSurfaceVisibleContext);
  const threadIds = useStableThreadIds(selection);
  const threads = useThreadActionTargets(threadIds);
  useEffect(() => {
    if (!surfaceVisible || threadIds.length === 0) return undefined;
    const releases = threadIds.map((threadId) =>
      retainThreadId(threadId, "menu"),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [surfaceVisible, threadIds]);
  return evaluateThreadActions(
    registry,
    { kind: "bulk", threads },
    selectThreadActionRecords(registry, "menu"),
  );
}

export function useDefaultRequestRename(): (threadId: string) => void {
  return useSyncExternalStore(subscribe, getSnapshot).requestRename;
}

export function useThreadActionRegistrationInfos(): readonly PluginThreadActionRegistrationInfo[] {
  const { records } = useSyncExternalStore(subscribe, getSnapshot);
  return records
    .filter((record) => hasPlacement(record, "menu"))
    .map((record) => ({
      key: record.key,
      pluginId: record.pluginId,
      title: record.registration.title,
      icon: record.registration.icon,
    }));
}
