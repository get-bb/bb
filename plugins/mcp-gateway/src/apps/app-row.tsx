import { useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useExperiment,
  useRpc,
  type PluginTimelineRendererProps,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { rpcContract } from "../server.js";
import {
  APPS_PROTOCOL_VERSION,
  appMessageText,
  createAppBridge,
} from "./bridge.js";
import {
  APP_FRAME_ALLOW,
  APP_FRAME_SANDBOX,
  appDocument,
  buildAppCsp,
} from "./csp.js";

type Contract = typeof rpcContract;
type AppView = NonNullable<
  StandardSchemaV1InferOutput<Contract["apps.get"]["output"]>["app"]
>;

const EXPERIMENT = "mcpGateway";
const GATEWAY_CALL_TOOL = "bb_mcp_call_tool";
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 720;
const START_HEIGHT = 200;
const ARGUMENTS_SHOWN = 2_000;

export function ownsGatewayTool(name: string): boolean {
  return name === GATEWAY_CALL_TOOL;
}

type Ask =
  | {
      kind: "tool";
      name: string;
      title: string | null;
      args: Record<string, unknown>;
    }
  | { kind: "link"; url: string }
  | { kind: "message"; text: string };

type PendingAsk = Ask & { resolve(allowed: boolean): void };

function clampHeight(height: number): number {
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height)));
}

function hostContext(app: AppView): Record<string, unknown> {
  const root = document.documentElement;
  const style = window.getComputedStyle(root);
  const token = (name: string): string => style.getPropertyValue(name).trim();
  const variables: Record<string, string> = {};
  const map: [string, string][] = [
    ["--color-background-primary", "--background"],
    ["--color-background-secondary", "--muted"],
    ["--color-text-primary", "--foreground"],
    ["--color-text-secondary", "--muted-foreground"],
    ["--color-border-primary", "--border"],
  ];
  for (const [name, source] of map) {
    const value = token(source);
    if (value !== "") variables[name] = value;
  }
  const font = window.getComputedStyle(document.body).fontFamily;
  if (font !== "") variables["--font-sans"] = font;
  return {
    theme: root.classList.contains("dark") ? "dark" : "light",
    styles: { variables },
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    containerDimensions: { maxHeight: MAX_HEIGHT },
    locale: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    platform: "web",
    toolInfo: {
      tool: {
        name: app.tool.name,
        ...(app.tool.title === null ? {} : { title: app.tool.title }),
        inputSchema: { type: "object" },
      },
    },
  };
}

function shownArguments(args: Record<string, unknown>): string {
  const text = JSON.stringify(args, null, 2);
  return text.length <= ARGUMENTS_SHOWN
    ? text
    : `${text.slice(0, ARGUMENTS_SHOWN)}\n…`;
}

function linkHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function AskStrip({
  ask,
  connection,
  answer,
}: {
  ask: PendingAsk;
  connection: string;
  answer(allowed: boolean): void;
}) {
  const heading =
    ask.kind === "tool"
      ? `The ${connection} app wants to run ${ask.title ?? ask.name}.`
      : ask.kind === "link"
        ? `The ${connection} app wants to open a link.`
        : `The ${connection} app wants to send this message to the thread.`;
  const allowLabel =
    ask.kind === "tool"
      ? "Allow once"
      : ask.kind === "link"
        ? "Open link"
        : "Send to thread";
  return (
    <div
      className="mt-2 space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm"
      role="group"
      aria-label="App request"
      data-mcp-app-ask={ask.kind}
    >
      <p className="font-medium">{heading}</p>
      {ask.kind === "tool" ? (
        <>
          <p className="text-xs text-muted-foreground">
            {ask.name} on {connection}. The tool is not marked read-only, so bb
            asks first.
          </p>
          <pre className="max-h-40 overflow-auto rounded bg-background p-2 font-mono text-xs">
            {shownArguments(ask.args)}
          </pre>
        </>
      ) : ask.kind === "link" ? (
        <>
          <p className="break-all font-mono text-xs">{ask.url}</p>
          {linkHost(ask.url).includes("xn--") ? (
            <p className="text-xs text-destructive">
              This address uses look-alike (Punycode) characters.
            </p>
          ) : null}
        </>
      ) : (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-background p-2 text-xs">
          {ask.text}
        </pre>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => answer(false)}
        >
          {ask.kind === "tool"
            ? "Deny"
            : ask.kind === "link"
              ? "Cancel"
              : "Discard"}
        </Button>
        <Button type="button" size="sm" onClick={() => answer(true)}>
          {allowLabel}
        </Button>
      </div>
    </div>
  );
}

function AppPanel({ app }: { app: AppView }) {
  const rpc = useRpc<Contract>();
  const holder = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(START_HEIGHT);
  const [asks, setAsks] = useState<PendingAsk[]>([]);
  const [closed, setClosed] = useState(false);
  const built = useMemo(
    () => buildAppCsp(app.ui.csp, [window.location.origin]),
    [app],
  );

  useEffect(() => {
    const place = holder.current;
    if (place === null) return;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", APP_FRAME_SANDBOX);
    frame.setAttribute("allow", APP_FRAME_ALLOW);
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("title", `${app.connection.name} app`);
    frame.setAttribute("data-mcp-app", app.appId);
    frame.className = "block h-full w-full border-0 bg-transparent";
    let loads = 0;
    let live = true;
    const waiting = new Set<PendingAsk>();
    const ask = (entry: Ask): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        const pending: PendingAsk = {
          ...entry,
          resolve: (allowed) => {
            waiting.delete(pending);
            resolve(allowed);
          },
        };
        waiting.add(pending);
        setAsks((list) => [...list, pending]);
      });
    const base = { appId: app.appId };
    const bridge = createAppBridge({
      send: (message) => {
        if (live) frame.contentWindow?.postMessage(message, "*");
      },
      host: {
        async callTool(name, args) {
          const first = await rpc.call("apps.callTool", {
            ...base,
            name,
            arguments: args,
            confirmed: false,
          });
          if (first.status === "done") return first.result;
          const allowed = await ask({
            kind: "tool",
            name,
            title: first.tool.title,
            args,
          });
          if (!allowed) return false;
          const second = await rpc.call("apps.callTool", {
            ...base,
            name,
            arguments: args,
            confirmed: true,
          });
          return second.status === "done" ? second.result : false;
        },
        async readResource(uri) {
          return (await rpc.call("apps.readResource", { ...base, uri })).result;
        },
        openLink: (url) => ask({ kind: "link", url }),
        async sendMessage(text) {
          const allowed = await ask({
            kind: "message",
            text: appMessageText(app.connection.name, text),
          });
          if (!allowed) return false;
          await rpc.call("apps.sendMessage", { ...base, text });
          return true;
        },
        log: () => undefined,
        resize: ({ height: reported }) => {
          if (reported !== undefined) setHeight(clampHeight(reported));
        },
      },
      initializeResult: {
        protocolVersion: APPS_PROTOCOL_VERSION,
        hostInfo: { name: "bb", version: "1.0.0" },
        hostCapabilities: {
          openLinks: {},
          serverTools: {},
          serverResources: {},
          logging: {},
          sandbox: { permissions: {}, csp: built.applied },
        },
        hostContext: hostContext(app),
      },
      toolInput: app.input,
      toolResult: app.result ?? null,
      cancelled: null,
    });
    const onMessage = (event: MessageEvent): void => {
      if (!live || event.source !== frame.contentWindow) return;
      bridge.receive(event.data);
    };
    const onLoad = (): void => {
      loads += 1;
      if (loads === 1) return;
      live = false;
      window.removeEventListener("message", onMessage);
      frame.remove();
      setClosed(true);
    };
    window.addEventListener("message", onMessage);
    frame.addEventListener("load", onLoad);
    frame.srcdoc = appDocument(app.html, built.policy);
    place.appendChild(frame);
    return () => {
      bridge.teardown("The row was closed");
      live = false;
      window.removeEventListener("message", onMessage);
      frame.removeEventListener("load", onLoad);
      frame.remove();
      for (const pending of [...waiting]) pending.resolve(false);
      setAsks([]);
    };
  }, [app, built, rpc]);

  const answer = (allowed: boolean): void => {
    const [first] = asks;
    if (first === undefined) return;
    if (allowed && first.kind === "link") {
      window.open(first.url, "_blank", "noopener,noreferrer");
    }
    setAsks((list) => list.slice(1));
    first.resolve(allowed);
  };

  const bordered = app.ui.prefersBorder !== false;
  return (
    <div className="mb-3" data-mcp-app-row="">
      <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon name="Plug02" className="size-3.5" aria-hidden />
        <span>
          App from {app.connection.name} · {app.tool.title ?? app.tool.name}
        </span>
      </div>
      {closed ? (
        <p className="rounded-md border border-border p-3 text-sm text-muted-foreground">
          The app tried to leave its page, so bb closed it.
        </p>
      ) : (
        <div
          ref={holder}
          className={
            bordered
              ? "overflow-hidden rounded-md border border-border bg-background"
              : "overflow-hidden"
          }
          style={{ height }}
        />
      )}
      {asks[0] === undefined ? null : (
        <AskStrip
          ask={asks[0]}
          connection={app.connection.name}
          answer={answer}
        />
      )}
    </div>
  );
}

export function McpAppRow(props: PluginTimelineRendererProps) {
  const { row, Original } = props;
  const enabled = experimental_useExperiment(EXPERIMENT);
  const rpc = useRpc<Contract>();
  const [app, setApp] = useState<AppView | null>(null);
  const callId: unknown = row.callId;
  const settled = row.status !== "pending";
  useEffect(() => {
    if (!enabled || !settled || typeof callId !== "string") return;
    let current = true;
    rpc.call("apps.get", { threadId: row.threadId, callId }).then(
      (answer) => {
        if (current) setApp(answer.app);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [enabled, settled, callId, row.threadId, rpc]);
  return (
    <>
      {app === null ? null : <AppPanel app={app} />}
      <Original />
    </>
  );
}
