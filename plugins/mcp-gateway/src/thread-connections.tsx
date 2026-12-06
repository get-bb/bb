import { useCallback, useEffect, useRef, useState } from "react";
import type { ExperimentalThreadContextCardProps } from "@get-bb/plugin-sdk";
import {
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
import { Switch } from "@/components/ui/switch";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type ThreadAccess = StandardSchemaV1InferOutput<
  Contract["access.thread"]["output"]
>;
type Entry = ThreadAccess["connections"][number];
type Probe = StandardSchemaV1InferOutput<
  Contract["connections.test"]["output"]
>;

const EXPERIMENT = "mcpGateway";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusWord(probe: Probe | undefined): string | null {
  if (probe === undefined || probe.ok) return null;
  return probe.reason === "needs_sign_in" ? "Needs sign-in" : "Can't reach";
}

function ThreadConnections({ threadId }: { threadId: string }) {
  const rpc = useRpc<Contract>();
  const navigate = useBbNavigate();
  const [access, setAccess] = useState<ThreadAccess | null>(null);
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const probed = useRef(false);

  const probe = useCallback(
    (entries: readonly Entry[]): void => {
      for (const entry of entries) {
        if (!entry.on) continue;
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

  const loaded = access !== null && access.threadId === threadId;

  useRealtime("access", load);
  useRealtime("sign-in", () => {
    load();
    if (access !== null) probe(access.connections);
  });

  if (!loaded) return null;
  const { connections } = access;
  if (connections.length === 0) return null;
  const count = connections.filter((entry) => entry.on).length;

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
        renderItem={(entry) => {
          const word = entry.on ? statusWord(probes[entry.id]) : null;
          return (
            <ThreadContextCardRow
              leading={<Icon name="Plug02" aria-hidden />}
              label={
                <span
                  className={
                    entry.on ? "text-foreground" : "text-muted-foreground"
                  }
                >
                  {entry.name}
                </span>
              }
              title={`${entry.name}: ${entry.url}`}
              trailing={
                <>
                  {word === null ? null : <span>{word}</span>}
                  <Switch
                    size="sm"
                    aria-label={`${entry.name} in this thread`}
                    checked={entry.on}
                    disabled={busy === entry.id}
                    onCheckedChange={(on) => void flip(entry, on)}
                  />
                </>
              }
            />
          );
        }}
      />
      {error === null ? null : (
        <p className="px-2 pt-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </InfoSection>
  );
}

export function ThreadConnectionsSection({
  threadId,
}: ExperimentalThreadContextCardProps) {
  const enabled = experimental_useExperiment(EXPERIMENT);
  if (!enabled) return null;
  return <ThreadConnections key={threadId} threadId={threadId} />;
}
