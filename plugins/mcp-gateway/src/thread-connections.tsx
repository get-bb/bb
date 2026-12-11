import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
  experimental_Icon as Icon,
  experimental_InfoList as InfoList,
  experimental_InfoListRow as InfoListRow,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useExperiment,
  useBbNavigate,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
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

type Place = "card" | "info";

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

function useThreadConnections(threadId: string): ThreadConnectionsState | null {
  const rpc = useRpc<Contract>();
  const [access, setAccess] = useState<ThreadAccess | null>(null);
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const probed = useRef(false);

  const probe = useCallback(
    (entries: readonly Entry[]): void => {
      for (const entry of entries) {
        if (!entry.on || entry.command !== null) continue;
        rpc
          .call("connections.test", { connection: entry.id })
          .then((result) =>
            setProbes((known) => ({ ...known, [entry.id]: result })),
          )
          .catch(() => undefined);
      }
    },
    [rpc],
  );

  const load = useCallback((): void => {
    rpc
      .call("access.thread", { threadId })
      .then((next) => {
        setAccess(next);
        if (probed.current) return;
        probed.current = true;
        probe(next.connections);
      })
      .catch(() => setAccess(null));
  }, [probe, rpc, threadId]);

  useEffect(load, [load]);

  useRealtime("access", load);
  useRealtime("sign-in", () => {
    load();
    if (access !== null) probe(access.connections);
  });

  if (access === null || access.threadId !== threadId) return null;
  const { connections } = access;

  const flip = async (entry: Entry, on: boolean): Promise<void> => {
    setBusy(entry.id);
    setError(null);
    setAccess((known) =>
      known === null
        ? null
        : {
            ...known,
            connections: known.connections.map((candidate) =>
              candidate.id === entry.id
                ? { ...candidate, on, override: on ? "on" : "off" }
                : candidate,
            ),
          },
    );
    try {
      await rpc.call("access.setThread", {
        threadId,
        connection: entry.id,
        override: on ? "on" : "off",
      });
      if (on) probe([{ ...entry, on }]);
    } catch (flipError) {
      setError(errorMessage(flipError));
    } finally {
      setBusy(null);
      load();
    }
  };

  const setManagement = async (next: Management): Promise<void> => {
    setBusy("management");
    setError(null);
    setAccess((known) =>
      known === null ? null : { ...known, management: next },
    );
    try {
      await rpc.call("access.setManagement", { threadId, management: next });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(null);
      load();
    }
  };

  return {
    connections,
    count: connections.filter((entry) => entry.on).length,
    probes,
    busy,
    error,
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
  const toggle = (
    <Switch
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
    <InfoListRow
      leading={
        <span className="flex items-center text-subtle-foreground [&_[data-icon-root]]:size-3">
          <Icon name="Plug02" aria-hidden />
        </span>
      }
      name={name}
      title={title}
      trailing={
        <span className="relative z-10 flex shrink-0 items-center gap-1.5">
          {word === null ? null : (
            <span className="text-2xs text-subtle-foreground">{word}</span>
          )}
          {toggle}
        </span>
      }
    />
  );
}

function ThreadConnections({
  threadId,
  place,
}: {
  threadId: string;
  place: Place;
}) {
  const navigate = useBbNavigate();
  const state = useThreadConnections(threadId);
  if (
    state === null ||
    (state.connections.length === 0 && state.management === "ask")
  ) {
    return null;
  }
  const {
    connections,
    count,
    probes,
    busy,
    error,
    management,
    flip,
    setManagement,
  } = state;
  const chosen = MANAGEMENT_CHOICES.find(
    (choice) => choice.value === management,
  );
  const waiting = connections.filter(
    (entry) =>
      entry.on && statusWord(entry, probes[entry.id]) === "Needs sign-in",
  );

  return (
    <InfoSection
      label="MCP connections"
      count={count}
      trailing={
        <button
          type="button"
          className="rounded-sm px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => navigate.experimental_toSettings()}
        >
          Manage
        </button>
      }
    >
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
      {error === null ? null : (
        <p className="px-2 pt-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </InfoSection>
  );
}

function ExperimentGate({
  threadId,
  place,
}: {
  threadId: string;
  place: Place;
}) {
  const enabled = experimental_useExperiment(EXPERIMENT);
  if (!enabled) return null;
  return <ThreadConnections key={threadId} threadId={threadId} place={place} />;
}

export function ThreadConnectionsSection({
  threadId,
}: ExperimentalThreadContextCardProps) {
  return <ExperimentGate threadId={threadId} place="card" />;
}

export function ThreadConnectionsInfoSection({
  threadId,
}: ExperimentalThreadInfoProps) {
  return <ExperimentGate threadId={threadId} place="info" />;
}
