import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { ACTIVITY_CHANNEL, isActivityFor } from "./activity-text.js";
import type { rpcContract } from "./server.js";
import {
  EXPOSURE_CHOICES,
  EXPOSURE_NOTE,
  bytesLabel,
  countLabel,
  errorsOf,
  latencyLabel,
  listsLabel,
  outcomeBreakdown,
  shareLabel,
  signInLabel,
  threadsLabel,
} from "./usage-text.js";
import type { ExposureName } from "./usage-text.js";

type Contract = typeof rpcContract;
export type UsageReply = StandardSchemaV1InferOutput<
  Contract["usage.get"]["output"]
>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useUsage(connectionId: string): {
  reply: UsageReply | null;
  setExposure(exposure: ExposureName): Promise<void>;
  error: string | null;
} {
  const rpc = useRpc<Contract>();
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    reply: UsageReply | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connection = useRealtimeConnectionState();
  const wasConnected = useRef(connection === "connected");
  useRealtime(ACTIVITY_CHANNEL, (payload) => {
    if (isActivityFor(payload, connectionId)) {
      setRevision((current) => current + 1);
    }
  });
  useEffect(() => {
    if (connection === "connected" && !wasConnected.current) {
      setRevision((current) => current + 1);
    }
    wasConnected.current = connection === "connected";
  }, [connection]);
  const key = connectionId + ":" + String(revision);
  useEffect(() => {
    let active = true;
    rpc
      .call("usage.get", { connection: connectionId })
      .then((reply) => {
        if (active) setState({ key, reply });
      })
      .catch(() => {
        if (active) setState((current) => current ?? { key, reply: null });
      });
    return () => {
      active = false;
    };
  }, [rpc, connectionId, key]);
  return {
    reply: state?.reply ?? null,
    error,
    async setExposure(exposure) {
      setError(null);
      try {
        const answer = await rpc.call("usage.setExposure", {
          connection: connectionId,
          exposure,
        });
        setState((current) =>
          current === null || current.reply === null
            ? current
            : {
                ...current,
                reply: { ...current.reply, exposure: answer.exposure },
              },
        );
      } catch (setFailure) {
        setError(errorMessage(setFailure));
      }
    },
  };
}

function Row({
  label,
  children,
  detail,
}: {
  label: string;
  children: ReactNode;
  detail?: string | null;
}) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-start gap-3 border-b border-border py-3 text-sm last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">
        <p className="break-words text-foreground">{children}</p>
        {detail === undefined || detail === null || detail === "" ? null : (
          <p className="mt-0.5 break-words text-xs text-muted-foreground">
            {detail}
          </p>
        )}
      </div>
    </div>
  );
}

export function UsageSection({ reply }: { reply: UsageReply | null }) {
  if (reply === null) return null;
  const { usage } = reply;
  const errors = errorsOf(usage.outcomes);
  const lists = listsLabel(usage.lists);
  const signIn = signInLabel(usage.signInFailures);
  const threads = threadsLabel(usage.threads);
  return (
    <section aria-label="Usage" className="mt-4">
      <h4 className="text-xs font-medium text-muted-foreground">
        Usage · last {usage.days} days
      </h4>
      {usage.calls === 0 && lists === null && signIn === null ? (
        <p className="py-3 text-sm text-muted-foreground">
          No calls in the last {usage.days} days.
        </p>
      ) : (
        <div>
          <Row label="Calls" detail={outcomeBreakdown(usage.outcomes)}>
            {countLabel(usage.calls)}
            {usage.calls === 0
              ? null
              : " · " + shareLabel(errors, usage.calls) + " errors"}
          </Row>
          {usage.calls === 0 ? null : (
            <>
              <Row
                label="Response time"
                detail="Rounded up to the nearest step."
              >
                {latencyLabel(usage.p50Ms, usage.p95Ms)}
              </Row>
              <Row label="Data">
                {"Sent " +
                  bytesLabel(usage.requestBytes) +
                  " · received " +
                  bytesLabel(usage.resultBytes)}
              </Row>
            </>
          )}
          <Row label="Tools used" detail={threads}>
            {usage.lists.tools === null
              ? String(usage.toolsUsed)
              : String(usage.toolsUsed) +
                " of " +
                String(usage.lists.tools.count)}
          </Row>
          {lists === null ? null : <Row label="Lists">{lists}</Row>}
          {signIn === null ? null : <Row label="Sign-in">{signIn}</Row>}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Counted on this machine: names, counts, sizes and times, never what was
        sent or returned.
      </p>
    </section>
  );
}

export function ExposureRow({
  reply,
  error,
  onChange,
}: {
  reply: UsageReply | null;
  error: string | null;
  onChange(exposure: ExposureName): void;
}) {
  if (reply === null) return null;
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-start gap-3 border-b border-border py-3 text-sm">
      <label htmlFor="mcp-exposure" className="text-muted-foreground">
        Tools for agents
      </label>
      <div className="min-w-0 space-y-1.5">
        <select
          id="mcp-exposure"
          className="h-9 w-full max-w-xs rounded-md border border-input bg-background px-2 text-sm"
          value={reply.exposure}
          onChange={(event) => {
            const choice = EXPOSURE_CHOICES.find(
              (candidate) => candidate.value === event.target.value,
            );
            if (choice !== undefined) onChange(choice.value);
          }}
        >
          {EXPOSURE_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">{EXPOSURE_NOTE}</p>
        {error === null ? null : (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
