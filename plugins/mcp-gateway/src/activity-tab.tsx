import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_threadDisplayTitle as threadDisplayTitle,
  experimental_useThread as useThread,
  experimental_useThreadTitleDisplayText as useThreadTitleDisplayText,
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import {
  SettingsList,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import {
  ACTIVITY_CHANNEL,
  agoLabel,
  durationLabel,
  isActivityFor,
  outcomeWord,
} from "./activity-text.js";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type ToolCall = StandardSchemaV1InferOutput<
  Contract["activity.calls"]["output"]
>["calls"][number];
type ServerLog = StandardSchemaV1InferOutput<
  Contract["activity.logs"]["output"]
>["messages"][number];

const CLOCK_MS = 30_000;
const WIDE = "@min-[34rem]/activity:";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function classes(...names: (string | false)[]): string {
  return names.filter((name) => name !== false).join(" ");
}

function wide(names: string): string {
  return names
    .split(" ")
    .map((name) => WIDE + name)
    .join(" ");
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type ActivityMethod = "activity.calls" | "activity.logs";
type ActivityOutput<M extends ActivityMethod> = StandardSchemaV1InferOutput<
  Contract[M]["output"]
>;

function useActivity<M extends ActivityMethod>(
  connectionId: string,
  method: M,
): { value: ActivityOutput<M> | null; error: string | null } {
  const rpc = useRpc<Contract>();
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    value: ActivityOutput<M> | null;
    error: string | null;
  } | null>(null);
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
  useEffect(() => {
    let active = true;
    rpc.call(method, { connection: connectionId }).then(
      (value) => {
        if (active) setState({ key: connectionId, value, error: null });
      },
      (loadError: unknown) => {
        if (active) {
          setState((current) => ({
            key: connectionId,
            value: current?.key === connectionId ? current.value : null,
            error: errorMessage(loadError),
          }));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [rpc, method, connectionId, revision]);
  return state?.key === connectionId
    ? { value: state.value, error: state.error }
    : { value: null, error: null };
}

function ThreadName({ threadId }: { threadId: string }) {
  const state = useThread(threadId);
  const navigate = useBbNavigate();
  const title = useThreadTitleDisplayText(
    state.status === "ready" ? threadDisplayTitle(state.thread) : "",
  );
  if (state.status === "notFound") {
    return <span className="truncate">Deleted thread</span>;
  }
  const label =
    state.status === "ready"
      ? title
      : state.status === "loading"
        ? "Loading…"
        : "Thread " + threadId.slice(0, 8);
  return (
    <a
      href={navigate.experimental_threadHref(threadId)}
      className="min-w-0 truncate text-foreground underline-offset-2 hover:underline"
      title={label}
    >
      {label}
    </a>
  );
}

function Caller({ threadId }: { threadId: string | null }) {
  return threadId === null ? (
    <span
      className="truncate"
      title="A client outside bb that uses a gateway token"
    >
      Outside bb
    </span>
  ) : (
    <ThreadName threadId={threadId} />
  );
}

function CallRow({ call, now }: { call: ToolCall; now: number }) {
  const word = outcomeWord(call.outcome);
  const duration = durationLabel(call.durationMs);
  return (
    <div
      role="listitem"
      className={classes(
        "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 py-2.5 first:pt-0 last:pb-0",
        wide(
          "grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,12rem)_7rem] items-center",
        ),
      )}
    >
      <span
        className={classes(
          "truncate font-mono text-sm text-foreground",
          wide("order-3"),
        )}
        title={call.tool}
      >
        {call.tool}
      </span>
      <span
        className={classes(
          "justify-self-end whitespace-nowrap text-xs tabular-nums",
          word === null ? "text-foreground" : "text-destructive",
          wide("order-4"),
        )}
        title={word === null ? undefined : word + " after " + duration}
      >
        {word ?? duration}
      </span>
      <span
        className={classes(
          "col-span-2 flex min-w-0 items-baseline gap-1.5 text-xs text-muted-foreground",
          wide("contents"),
        )}
      >
        <span
          className={classes("flex min-w-0 text-sm", wide("order-2 text-sm"))}
        >
          <Caller threadId={call.threadId} />
        </span>
        <span aria-hidden className={wide("hidden")}>
          ·
        </span>
        <span
          className={classes("shrink-0 whitespace-nowrap", wide("order-1"))}
          title={new Date(call.at).toLocaleString()}
        >
          {agoLabel(call.at, now)}
        </span>
      </span>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

export function ActivityTab({ connectionId }: { connectionId: string }) {
  const now = useNow();
  const { value, error } = useActivity(connectionId, "activity.calls");
  const calls = value?.calls ?? null;
  return (
    <div className="@container/activity flex flex-col gap-3">
      <SettingsList label="Activity">
        {calls === null ? (
          <SettingsListMessage tone={error === null ? "muted" : "error"}>
            {error ?? "Loading the calls…"}
          </SettingsListMessage>
        ) : calls.length === 0 ? (
          <SettingsListMessage>
            No calls yet. When an agent uses one of its tools, the call shows
            here.
          </SettingsListMessage>
        ) : (
          calls.map((call) => <CallRow key={call.id} call={call} now={now} />)
        )}
      </SettingsList>
      {calls !== null && error !== null ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Note>
        bb records that a call happened, not what was sent or returned. It keeps
        the last 500 calls for 30 days.
      </Note>
    </div>
  );
}

const LOUD = new Set(["warning", "error", "critical", "alert", "emergency"]);

function LogRow({ message, now }: { message: ServerLog; now: number }) {
  return (
    <div role="listitem" className="py-2.5 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-baseline gap-2 text-xs">
        <span
          className={classes(
            "shrink-0 font-medium",
            LOUD.has(message.level) ? "text-destructive" : "text-foreground",
          )}
        >
          {message.level}
        </span>
        {message.logger === null ? null : (
          <span
            className="min-w-0 truncate font-mono text-muted-foreground"
            title={message.logger}
          >
            {message.logger}
          </span>
        )}
        <span
          className="ml-auto shrink-0 whitespace-nowrap text-muted-foreground"
          title={new Date(message.at).toLocaleString()}
        >
          {agoLabel(message.at, now)}
        </span>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words font-mono text-xs text-foreground">
        {message.text}
      </p>
    </div>
  );
}

export function LogsTab({
  connectionId,
  children,
}: {
  connectionId: string;
  children?: ReactNode;
}) {
  const now = useNow();
  const { value, error } = useActivity(connectionId, "activity.logs");
  const messages = value?.messages ?? null;
  return (
    <div className="flex flex-col gap-3">
      <SettingsList label="Log messages">
        {messages === null ? (
          <SettingsListMessage tone={error === null ? "muted" : "error"}>
            {error ?? "Loading the log…"}
          </SettingsListMessage>
        ) : messages.length === 0 ? (
          <SettingsListMessage>
            No log messages yet. Many servers send them only when the agent's
            client asks for them.
          </SettingsListMessage>
        ) : (
          messages.map((message) => (
            <LogRow key={message.id} message={message} now={now} />
          ))
        )}
      </SettingsList>
      {messages !== null && error !== null ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Note>
        Log messages the server sent during calls, newest first. bb keeps the
        last 200 until it restarts, and hides tokens and header values.
      </Note>
      {children}
    </div>
  );
}
