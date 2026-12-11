import { useCallback, useEffect, useId, useSyncExternalStore } from "react";
import {
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadInfoProps,
  experimental_Icon as Icon,
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useExperiment,
  useBbNavigate,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import {
  AnimatedDisclosureBody,
  SectionToggleButton,
} from "@bb/shared-ui/prompt-stack-disclosure";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type ThreadAccess = StandardSchemaV1InferOutput<
  Contract["access.thread"]["output"]
>;
type Entry = ThreadAccess["connections"][number];
type Management = ThreadAccess["management"];

const MANAGEMENT_CHOICES: readonly {
  value: Management;
  label: string;
  detail: string;
}[] = [
  {
    value: "off",
    label: "Off",
    detail: "Agents can't add, change or remove connections here.",
  },
  {
    value: "ask",
    label: "Ask first",
    detail:
      "Agents ask on a card before each change. That catches mistakes; it does not stop an agent that goes around its tools.",
  },
  {
    value: "allow",
    label: "Allow in this project",
    detail:
      "Agents add and remove this project's connections without a card. Keys, sign-ins and wider changes still ask.",
  },
];

function isManagement(value: string): value is Management {
  return MANAGEMENT_CHOICES.some((choice) => choice.value === value);
}
type Probe = StandardSchemaV1InferOutput<
  Contract["connections.test"]["output"]
>;
type Rpc = ReturnType<typeof useRpc<Contract>>;

const EXPERIMENT = "mcpGateway";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusWord(entry: Entry, probe: Probe | undefined): string | null {
  if (entry.credentialsRefused) return "Credentials refused";
  if (entry.needsSignIn) return "Needs sign-in";
  if (probe === undefined || probe.ok) return null;
  if (entry.machineNoToken) return "No token yet";
  return probe.reason === "needs_sign_in" ? "Needs sign-in" : "Can't reach";
}

function signInNote(waiting: readonly Entry[]) {
  if (waiting.length === 0) return null;
  const names = waiting.map((entry) => entry.name);
  const listed =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return (
    <p className="px-2 pt-1 text-xs text-muted-foreground">
      {listed} {names.length === 1 ? "needs" : "need"} a sign-in. Sign in from
      Manage, or when an agent asks.
    </p>
  );
}

export function chipLabel(count: number): string {
  if (count === 0) return "Connections off";
  return count === 1 ? "1 connection" : `${count} connections`;
}

type Place = "card" | "info";

interface Snapshot {
  access: ThreadAccess | null;
  probes: Readonly<Record<string, Probe>>;
  busy: string | null;
  error: string | null;
}

interface Store {
  snapshot: Snapshot;
  listeners: Set<() => void>;
  pending: Promise<void> | null;
  stale: boolean;
  probed: boolean;
}

const EMPTY: Snapshot = { access: null, probes: {}, busy: null, error: null };

const stores = new Map<string, Store>();

function storeFor(threadId: string): Store {
  const known = stores.get(threadId);
  if (known !== undefined) return known;
  const created: Store = {
    snapshot: EMPTY,
    listeners: new Set(),
    pending: null,
    stale: false,
    probed: false,
  };
  stores.set(threadId, created);
  return created;
}

function update(store: Store, patch: Partial<Snapshot>): void {
  store.snapshot = { ...store.snapshot, ...patch };
  for (const listener of store.listeners) listener();
}

function subscribe(threadId: string, listener: () => void): () => void {
  const store = storeFor(threadId);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size === 0 && stores.get(threadId) === store) {
      stores.delete(threadId);
    }
  };
}

function load(rpc: Rpc, threadId: string): void {
  const store = storeFor(threadId);
  if (store.pending !== null) {
    store.stale = true;
    return;
  }
  store.pending = rpc
    .call("access.thread", { threadId })
    .then(
      (access) => update(store, { access }),
      () => update(store, { access: null }),
    )
    .finally(() => {
      store.pending = null;
      if (!store.stale) return;
      store.stale = false;
      load(rpc, threadId);
    });
}

function ensureLoaded(rpc: Rpc, threadId: string): void {
  const store = storeFor(threadId);
  if (store.pending === null && store.snapshot.access === null) {
    load(rpc, threadId);
  }
}

function probe(rpc: Rpc, threadId: string, entries: readonly Entry[]): void {
  const store = storeFor(threadId);
  for (const entry of entries) {
    if (!entry.on || entry.command !== null) continue;
    rpc
      .call("connections.test", { connection: entry.id })
      .then((result) =>
        update(store, {
          probes: { ...store.snapshot.probes, [entry.id]: result },
        }),
      )
      .catch(() => undefined);
  }
}

interface ThreadConnectionsState {
  connections: readonly Entry[];
  count: number;
  probes: Readonly<Record<string, Probe>>;
  busy: string | null;
  error: string | null;
  management: Management;
  flip(entry: Entry, on: boolean): Promise<void>;
  setManagement(next: Management): Promise<void>;
}

function useThreadConnections(
  threadId: string,
  options: { enabled: boolean; probe: boolean },
): ThreadConnectionsState | null {
  const rpc = useRpc<Contract>();
  const { enabled } = options;
  const snapshot = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        enabled ? subscribe(threadId, listener) : () => undefined,
      [enabled, threadId],
    ),
    () => (enabled ? (stores.get(threadId)?.snapshot ?? EMPTY) : EMPTY),
  );

  useEffect(() => {
    if (enabled) ensureLoaded(rpc, threadId);
  }, [enabled, rpc, threadId]);

  const shouldProbe = enabled && options.probe;
  const { access } = snapshot;
  useEffect(() => {
    if (!shouldProbe || access === null) return;
    const store = storeFor(threadId);
    if (store.probed) return;
    store.probed = true;
    probe(rpc, threadId, access.connections);
  }, [access, rpc, shouldProbe, threadId]);

  useRealtime("access", () => {
    if (enabled) load(rpc, threadId);
  });
  useRealtime("sign-in", () => {
    if (!enabled) return;
    load(rpc, threadId);
    if (shouldProbe && access !== null) {
      probe(rpc, threadId, access.connections);
    }
  });

  if (!enabled || access === null || access.threadId !== threadId) {
    return null;
  }

  const flip = async (entry: Entry, on: boolean): Promise<void> => {
    const store = storeFor(threadId);
    const current = store.snapshot.access;
    update(store, {
      busy: entry.id,
      error: null,
      access:
        current === null
          ? null
          : {
              ...current,
              connections: current.connections.map((candidate) =>
                candidate.id === entry.id
                  ? { ...candidate, on, override: on ? "on" : "off" }
                  : candidate,
              ),
            },
    });
    try {
      await rpc.call("access.setThread", {
        threadId,
        connection: entry.id,
        override: on ? "on" : "off",
      });
      if (on) probe(rpc, threadId, [{ ...entry, on }]);
    } catch (flipError) {
      update(store, { error: errorMessage(flipError) });
    } finally {
      update(store, { busy: null });
      load(rpc, threadId);
    }
  };

  const setManagement = async (next: Management): Promise<void> => {
    const store = storeFor(threadId);
    const current = store.snapshot.access;
    update(store, {
      busy: "management",
      error: null,
      access: current === null ? null : { ...current, management: next },
    });
    try {
      await rpc.call("access.setManagement", { threadId, management: next });
    } catch (failure) {
      update(store, { error: errorMessage(failure) });
    } finally {
      update(store, { busy: null });
      load(rpc, threadId);
    }
  };

  return {
    connections: access.connections,
    count: access.connections.filter((entry) => entry.on).length,
    probes: snapshot.probes,
    busy: snapshot.busy,
    error: snapshot.error,
    management: access.management,
    flip,
    setManagement,
  };
}

function ConnectionRow({
  place,
  entry,
  word,
  busy,
  onFlip,
}: {
  place: Place;
  entry: Entry;
  word: string | null;
  busy: boolean;
  onFlip(on: boolean): void;
}) {
  const name = (
    <span className={entry.on ? "text-foreground" : "text-muted-foreground"}>
      {entry.name}
    </span>
  );
  const title = `${entry.name}: ${entry.command ?? entry.url}`;
  const switchId = useId();
  const toggle = (
    <Switch
      id={switchId}
      size="sm"
      aria-label={`${entry.name} in this thread`}
      checked={entry.on}
      disabled={busy}
      onCheckedChange={onFlip}
    />
  );
  if (place === "card") {
    return (
      <ThreadContextCardRow
        leading={<Icon name="Plug02" aria-hidden />}
        label={name}
        title={title}
        trailing={
          <>
            {word === null ? null : <span>{word}</span>}
            {toggle}
          </>
        }
      />
    );
  }
  return (
    <li className="relative -mx-1 flex h-6 min-w-0 items-center gap-1.5 rounded px-1 transition-colors has-[:focus-visible]:bg-state-hover max-md:pointer-coarse:h-10">
      <label
        htmlFor={switchId}
        title={title}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 self-stretch"
      >
        <span className="flex size-3 shrink-0 items-center justify-center text-subtle-foreground [&_[data-icon-root]]:size-3">
          <Icon name="Plug02" aria-hidden />
        </span>
        <span className="min-w-0 flex-1 truncate text-xs leading-5">
          {name}
        </span>
        {word === null ? null : (
          <span className="shrink-0 text-2xs text-subtle-foreground">
            {word}
          </span>
        )}
      </label>
      {toggle}
    </li>
  );
}

function ConnectionList({
  place,
  state,
}: {
  place: Place;
  state: ThreadConnectionsState;
}) {
  const { connections, probes, busy, error, flip } = state;
  const waiting = connections.filter(
    (entry) =>
      entry.on && statusWord(entry, probes[entry.id]) === "Needs sign-in",
  );
  return (
    <>
      <InfoList
        items={connections}
        getKey={(entry) => entry.id}
        limit={5}
        renderItem={(entry) => (
          <ConnectionRow
            place={place}
            entry={entry}
            word={entry.on ? statusWord(entry, probes[entry.id]) : null}
            busy={busy === entry.id}
            onFlip={(on) => void flip(entry, on)}
          />
        )}
      />
      {signInNote(waiting)}
      {error === null ? null : (
        <p className="px-2 pt-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function ManagementChoice({
  threadId,
  state,
}: {
  threadId: string;
  state: ThreadConnectionsState;
}) {
  const { management, busy, setManagement } = state;
  const chosen = MANAGEMENT_CHOICES.find(
    (choice) => choice.value === management,
  );
  return (
    <div className="flex flex-col gap-1 px-2 pt-2">
      <div className="flex items-center justify-between gap-2">
        <span
          id={`mcp-management-${threadId}`}
          className="text-xs text-muted-foreground"
        >
          Agent changes
        </span>
        <Select
          value={management}
          disabled={busy === "management"}
          onValueChange={(next) => {
            if (isManagement(next)) void setManagement(next);
          }}
        >
          <SelectTrigger
            aria-labelledby={`mcp-management-${threadId}`}
            className="h-7 w-auto gap-1.5 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MANAGEMENT_CHOICES.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {chosen === undefined ? null : (
        <p className="text-2xs text-subtle-foreground">{chosen.detail}</p>
      )}
    </div>
  );
}

function ManageButton() {
  const navigate = useBbNavigate();
  return (
    <button
      type="button"
      className="inline-flex items-center rounded-sm px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:pointer-coarse:min-h-10 max-md:pointer-coarse:px-3"
      onClick={() => navigate.experimental_toSettings()}
    >
      Manage
    </button>
  );
}

function ThreadConnections({
  threadId,
  place,
}: {
  threadId: string;
  place: Place;
}) {
  const enabled = experimental_useExperiment(EXPERIMENT);
  const state = useThreadConnections(threadId, { enabled, probe: true });
  if (
    state === null ||
    (state.connections.length === 0 && state.management === "ask")
  ) {
    return null;
  }
  return (
    <InfoSection
      label="MCP connections"
      count={state.count}
      trailing={<ManageButton />}
    >
      <ConnectionList place={place} state={state} />
      <ManagementChoice threadId={threadId} state={state} />
    </InfoSection>
  );
}

export function ThreadConnectionsSection({
  threadId,
}: ExperimentalThreadContextCardProps) {
  return <ThreadConnections threadId={threadId} place="card" />;
}

export function ThreadConnectionsInfoSection({
  threadId,
}: ExperimentalThreadInfoProps) {
  return <ThreadConnections threadId={threadId} place="info" />;
}

export function useThreadConnectionsVisible({
  threadId,
}: ExperimentalThreadContextSegmentInput): boolean {
  const enabled = experimental_useExperiment(EXPERIMENT);
  const state = useThreadConnections(threadId, { enabled, probe: false });
  return state !== null && state.connections.length > 0;
}

const toggleId = (threadId: string): string =>
  `mcp-connections-toggle-${threadId}`;
const bodyId = (threadId: string): string => `mcp-connections-body-${threadId}`;

export function ThreadConnectionsChip({
  threadId,
  segments,
  isExpanded,
  onToggle,
  toggleRef,
}: ExperimentalThreadContextSegmentProps) {
  const enabled = experimental_useExperiment(EXPERIMENT);
  const state = useThreadConnections(threadId, { enabled, probe: false });
  if (state === null || state.connections.length === 0) return null;
  const label = chipLabel(state.count);
  return (
    <div className="contents max-md:pointer-coarse:[&>button]:min-h-10">
      <SectionToggleButton
        buttonRef={toggleRef}
        fillRow
        id={toggleId(threadId)}
        controlsId={bodyId(threadId)}
        icon={<Icon name="Plug02" className="size-3.5 shrink-0" aria-hidden />}
        label={label}
        compactLabel={String(state.count)}
        hideLabelInCompact={segments.length > 2}
        ariaLabel={`MCP connections: ${label}`}
        isExpanded={isExpanded}
        onToggle={onToggle}
      />
    </div>
  );
}

export function ThreadConnectionsDetails({
  threadId,
  isExpanded,
  onToggle,
  collapseRef,
}: ExperimentalThreadContextSegmentProps) {
  const enabled = experimental_useExperiment(EXPERIMENT);
  const state = useThreadConnections(threadId, {
    enabled,
    probe: isExpanded,
  });
  if (state === null || state.connections.length === 0) return null;
  return (
    <AnimatedDisclosureBody
      collapsedBorder="reserve"
      id={bodyId(threadId)}
      labelledBy={toggleId(threadId)}
      isExpanded={isExpanded}
      collapseLabel="Collapse MCP connections"
      collapseRef={collapseRef}
      onCollapse={onToggle}
    >
      <div className="px-1 pt-1">
        <ConnectionList place="info" state={state} />
        <div className="flex justify-end px-1 pt-1">
          <ManageButton />
        </div>
      </div>
    </AnimatedDisclosureBody>
  );
}
