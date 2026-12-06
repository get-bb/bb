import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useExperiment,
  useBbNavigate,
  useComposer,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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
  const [open, setOpen] = useState(false);
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const load = useCallback((): void => {
    rpc
      .call("access.thread", { threadId })
      .then(setAccess)
      .catch(() => setAccess(null));
  }, [rpc, threadId]);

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

  useEffect(load, [load]);

  useRealtime("access", load);
  useRealtime("sign-in", () => {
    load();
    if (open && access !== null) probe(access.connections);
  });

  if (access === null || access.threadId !== threadId) return null;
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
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) probe(connections);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`MCP connections: ${count} on for this thread`}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-muted px-2 text-xs font-medium text-foreground outline-none hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-state-hover"
        >
          <Icon name="Plug02" className="size-3.5" aria-hidden />
          <span aria-hidden>{count}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        className="w-64 p-1.5"
        mobileTitle="MCP connections"
        autoFocusRef={listRef}
      >
        <ul
          ref={listRef}
          tabIndex={-1}
          aria-label="MCP connections in this thread"
          className="flex flex-col outline-none"
        >
          {connections.map((entry) => {
            const word = entry.on ? statusWord(probes[entry.id]) : null;
            return (
              <li
                key={entry.id}
                className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {entry.name}
                </span>
                {word === null ? null : (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {word}
                  </span>
                )}
                <Switch
                  aria-label={`${entry.name} in this thread`}
                  checked={entry.on}
                  disabled={busy === entry.id}
                  onCheckedChange={(on) => void flip(entry, on)}
                />
              </li>
            );
          })}
        </ul>
        {error === null ? null : (
          <p className="px-2 pt-1 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="mt-1 border-t border-border px-2 pt-2 pb-1 text-xs text-muted-foreground">
          For this thread only ·{" "}
          <button
            type="button"
            className="font-medium text-foreground underline underline-offset-2"
            onClick={() => {
              setOpen(false);
              navigate.experimental_toSettings();
            }}
          >
            Manage
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function ThreadConnectionsAction() {
  const composer = useComposer();
  const enabled = experimental_useExperiment(EXPERIMENT);
  const { scope } = composer;
  if (!enabled || scope.kind !== "thread") return null;
  return <ThreadConnections key={scope.threadId} threadId={scope.threadId} />;
}
