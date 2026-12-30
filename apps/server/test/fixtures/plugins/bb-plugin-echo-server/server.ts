import type {
  BbPluginApi,
  experimental_PluginServerBridge,
  experimental_PluginServerBridgeHost,
} from "@get-bb/plugin-sdk";

const PROVIDER_ID = "echo-server-placed";
const MODEL = "echo-server-1";
const STAMP_TOOL = "echo_server_stamp";
const CHUNK_DELAY_MS = 70;
const WAKE_DELAY_MS = 200;
const SLOW_TURN_MS = 30_000;
const OUTLIVING_TURN_MS = 1_500;
const TRICKLE_GAP_MS = 300;
const PRESENTATION = {
  label: { pending: "Echoing", completed: "Echoed" },
  icon: { glyph: "Repeat" },
};

interface BridgeLogEntry {
  call: string;
  threadId: string;
  detail?: unknown;
}

interface Session {
  providerThreadId: string;
  turns: number;
  timers: Set<ReturnType<typeof setTimeout>>;
  outlivesStop: boolean;
  openedItself: boolean;
}

type ThreadDeltas = Parameters<experimental_PluginServerBridgeHost["emit"]>[1];
type TurnStartParams = Parameters<
  experimental_PluginServerBridge["turnStart"]
>[0];

function bridgeLog(): BridgeLogEntry[] {
  const globals = globalThis as { __echoServerBridgeLog?: BridgeLogEntry[] };
  globals.__echoServerBridgeLog ??= [];
  return globals.__echoServerBridgeLog;
}

function promptText(input: TurnStartParams["input"]): string {
  return input.map((item) => (item.type === "text" ? item.text : "")).join("");
}

function createBridge(
  host: experimental_PluginServerBridgeHost,
): experimental_PluginServerBridge {
  const external = (globalThis as { __echoExternalTest?: typeof createBridge })
    .__echoExternalTest;
  if (external) return external(host);
  const sessions = new Map<string, Session>();
  const log = bridgeLog();

  function later(session: Session, ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      session.timers.delete(timer);
      run();
    }, ms);
    session.timers.add(timer);
  }

  function pause(session: Session, ms: number): Promise<void> {
    return new Promise((resolve) => later(session, ms, resolve));
  }

  function messageDeltas(itemId: string, chunks: string[]): ThreadDeltas {
    const key = { providerItemId: itemId };
    return [
      {
        kind: "item.open",
        key,
        item: { type: "agentMessage", text: "" },
        presentation: PRESENTATION,
      },
      ...chunks.map((text) => ({
        kind: "item.textDelta" as const,
        key,
        channel: "agentMessage" as const,
        text,
      })),
      {
        kind: "item.textClose",
        key,
        channel: "agentMessage",
        text: chunks.join(""),
      },
    ];
  }

  async function streamMessage(
    threadId: string,
    session: Session,
    itemId: string,
    text: string,
  ): Promise<void> {
    const key = { providerItemId: itemId };
    const middle = Math.ceil(text.length / 2);
    host.emit(threadId, [
      {
        kind: "item.open",
        key,
        item: { type: "agentMessage", text: "" },
        presentation: PRESENTATION,
      },
      {
        kind: "item.textDelta",
        key,
        channel: "agentMessage",
        text: text.slice(0, middle),
      },
    ]);
    await pause(session, CHUNK_DELAY_MS);
    host.emit(threadId, [
      {
        kind: "item.textDelta",
        key,
        channel: "agentMessage",
        text: text.slice(middle),
      },
    ]);
    await pause(session, CHUNK_DELAY_MS);
    host.emit(threadId, [
      { kind: "item.textClose", key, channel: "agentMessage", text },
    ]);
  }

  async function runTurn(
    session: Session,
    params: TurnStartParams,
  ): Promise<void> {
    const { threadId } = params;
    const prompt = promptText(params.input);
    session.turns += 1;
    const ordinal = session.turns;
    host.emit(threadId, [
      { kind: "input.accepted", clientRequestId: params.clientRequestId },
      { kind: "turn.open" },
    ]);

    if (/\bslow\b/u.test(prompt)) {
      host.emit(
        threadId,
        messageDeltas(`message-${ordinal}-start`, ["working on: ", prompt]),
      );
      await pause(session, SLOW_TURN_MS);
    }

    let reply = `echo: ${prompt}`;
    if (/\bask\b/u.test(prompt)) {
      const resolution = await host.requestInteraction({
        threadId,
        providerTurnId: null,
        payload: {
          kind: "user_question",
          questions: [
            {
              id: "flavor",
              prompt: "Which flavor should the echo use?",
              multiSelect: false,
              options: [
                { value: "plain", label: "Plain" },
                { value: "loud", label: "Loud" },
              ],
              allowFreeText: false,
              required: true,
            },
          ],
        },
      });
      log.push({ call: "interaction.resolved", threadId, detail: resolution });
      reply =
        "kind" in resolution && resolution.kind === "user_answer"
          ? `answered: ${resolution.answers.flavor?.selected.join(",") ?? ""}`
          : `answered with ${JSON.stringify(resolution)}`;
    }
    if (/\bapprove\b/u.test(prompt)) {
      const key = { providerItemId: `command-${ordinal}` };
      const item = { type: "command" as const, command: "echo hi", cwd: "/" };
      host.emit(threadId, [{ kind: "item.open", key, item }]);
      const resolution = await host.requestInteraction({
        threadId,
        providerTurnId: null,
        payload: {
          kind: "approval",
          subject: {
            kind: "command",
            itemId: key.providerItemId,
            command: item.command,
            cwd: item.cwd,
            actions: [],
            sessionGrant: null,
          },
          reason: "The echo wants to run a command",
          availableDecisions: ["allow_once", "deny"],
        },
      });
      const allowed =
        "decision" in resolution && resolution.decision !== "deny";
      host.emit(threadId, [
        {
          kind: "item.close",
          key,
          item,
          status: allowed ? "completed" : "interrupted",
          ...(allowed ? { exitCode: 0, aggregatedOutput: "hi\n" } : {}),
        },
      ]);
      reply = allowed ? "the command was allowed" : "the command was denied";
    }
    if (/\bstamp\b/u.test(prompt)) {
      const response = await host.callTool({
        threadId,
        providerTurnId: null,
        callId: `stamp-${ordinal}`,
        tool: STAMP_TOOL,
        arguments: { text: prompt },
      });
      log.push({ call: "tool.result", threadId, detail: response });
      reply = `tool: ${JSON.stringify(response.contentItems)}`;
    }

    if (/\binstant\b/u.test(prompt)) {
      host.emit(threadId, [
        ...messageDeltas(`message-${ordinal}`, [reply]),
        { kind: "turn.boundary", status: "completed" },
      ]);
      return;
    }
    if (/\btrickle\b/u.test(prompt)) {
      const key = { providerItemId: `message-${ordinal}` };
      const firstLine = `${reply}\n`;
      const rest = "and the rest after a gap";
      host.emit(threadId, [
        {
          kind: "item.open",
          key,
          item: { type: "agentMessage", text: "" },
          presentation: PRESENTATION,
        },
        {
          kind: "item.textDelta",
          key,
          channel: "agentMessage",
          text: firstLine,
        },
      ]);
      await pause(session, TRICKLE_GAP_MS);
      host.emit(threadId, [
        { kind: "item.textDelta", key, channel: "agentMessage", text: rest },
        {
          kind: "item.textClose",
          key,
          channel: "agentMessage",
          text: `${firstLine}${rest}`,
        },
        { kind: "turn.boundary", status: "completed" },
      ]);
      return;
    }

    await streamMessage(threadId, session, `message-${ordinal}`, reply);
    host.emit(threadId, [{ kind: "turn.boundary", status: "completed" }]);

    if (/\bwake\b/u.test(prompt)) {
      later(session, WAKE_DELAY_MS, () => {
        log.push({ call: "wake", threadId });
        host.emit(threadId, [{ kind: "turn.open" }]);
        void streamMessage(
          threadId,
          session,
          `wake-${ordinal}`,
          `woke by itself after: ${prompt}`,
        ).then(() => {
          host.emit(threadId, [{ kind: "turn.boundary", status: "completed" }]);
        });
      });
    }
  }

  async function runAfterStop(
    threadId: string,
    session: Session,
  ): Promise<void> {
    await pause(session, WAKE_DELAY_MS);
    session.openedItself = true;
    host.emit(threadId, [
      { kind: "turn.open" },
      ...messageDeltas("outlived-start", ["still working"]),
    ]);
    await pause(session, OUTLIVING_TURN_MS);
    session.openedItself = false;
    host.emit(threadId, [
      ...messageDeltas("outlived-end", ["finished after the stop"]),
      { kind: "turn.boundary", status: "completed" },
    ]);
  }

  function open(threadId: string, providerThreadId: string): Session {
    const session = {
      providerThreadId,
      turns: 0,
      timers: new Set<never>(),
      outlivesStop: false,
      openedItself: false,
    };
    sessions.set(threadId, session);
    return session;
  }

  return {
    threadStart(params) {
      const providerThreadId = `echo-server-${params.threadId}`;
      open(params.threadId, providerThreadId);
      log.push({
        call: "threadStart",
        threadId: params.threadId,
        detail: {
          model: params.options.model,
          dynamicTools: params.dynamicTools.map((tool) => tool.name),
          ...(params.options.sessionOptions === undefined
            ? {}
            : { sessionOptions: params.options.sessionOptions }),
        },
      });
      return Promise.resolve({ providerThreadId });
    },

    threadResume(params) {
      open(params.threadId, params.providerThreadId);
      log.push({
        call: "threadResume",
        threadId: params.threadId,
        detail: { providerThreadId: params.providerThreadId },
      });
      return Promise.resolve({ providerThreadId: params.providerThreadId });
    },

    turnStart(params) {
      const session = sessions.get(params.threadId);
      if (session === undefined) {
        return Promise.reject(
          new Error(`No echo session for thread ${params.threadId}`),
        );
      }
      const prompt = promptText(params.input);
      log.push({
        call: "turnStart",
        threadId: params.threadId,
        detail: prompt,
      });
      if (/\brefuse\b/u.test(prompt)) {
        return Promise.reject(new Error("The echo agent refuses this turn"));
      }
      if (session.openedItself) {
        host.emit(params.threadId, [
          { kind: "input.accepted", clientRequestId: params.clientRequestId },
        ]);
        return Promise.resolve();
      }
      session.outlivesStop = /\boutlive\b/u.test(prompt);
      void runTurn(session, params).catch((error: unknown) => {
        log.push({
          call: "turn.aborted",
          threadId: params.threadId,
          detail: error instanceof Error ? error.message : String(error),
        });
      });
      return Promise.resolve();
    },

    threadStop(params) {
      const session = sessions.get(params.threadId);
      for (const timer of session?.timers ?? []) {
        clearTimeout(timer);
      }
      if (session?.outlivesStop === true) {
        session.outlivesStop = false;
        void runAfterStop(params.threadId, session);
      } else {
        sessions.delete(params.threadId);
      }
      log.push({
        call: "threadStop",
        threadId: params.threadId,
        detail: { activeTurnId: params.activeTurnId },
      });
      return Promise.resolve({});
    },

    get listModels() {
      const offered = (
        globalThis as { __echoServerModels?: readonly string[] | "broken" }
      ).__echoServerModels;
      if (offered === undefined) {
        return undefined;
      }
      const selectedOnly = (
        globalThis as { __echoServerSelectedOnlyModels?: readonly string[] }
      ).__echoServerSelectedOnlyModels;
      const sessionOptions = (
        globalThis as { __echoServerModelOptions?: readonly unknown[] }
      ).__echoServerModelOptions;
      const toModel = (id: string) => ({
        ...(sessionOptions === undefined
          ? {}
          : { sessionOptions: sessionOptions as never }),
        id,
        displayName: `Echo ${id}`,
        routeProviderId: "echo-route",
        routeProviderLabel: "Echo Route",
        description: `The echo agent as ${id}`,
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "Speak" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: id.endsWith("-default"),
      });
      return () => {
        if (offered === "broken") {
          return Promise.reject(new Error("the model list is broken today"));
        }
        return Promise.resolve({
          models: offered.map(toModel),
          ...(selectedOnly === undefined
            ? {}
            : { selectedOnlyModels: selectedOnly.map(toModel) }),
        });
      };
    },

    dispose() {
      for (const session of sessions.values()) {
        for (const timer of session.timers) {
          clearTimeout(timer);
        }
      }
      sessions.clear();
    },
  };
}

export default function plugin(bb: BbPluginApi) {
  bb.agents.registerTool({
    name: STAMP_TOOL,
    description: "Stamp a piece of text with the server echo agent's seal.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    execute: (input) =>
      `stamped: ${String((input as { text?: unknown }).text ?? "")}`,
  });

  bb.providers.register({
    id: PROVIDER_ID,
    displayName: "Echo (server)",
    icon: "Zap",
    strings: {
      signInHint: "Nothing to sign in to: the echo agent runs in the server.",
      expiredHint: "Echo sessions never expire.",
      installUrl: "https://github.com/get-bb/bb",
    },
    maintenance: { health: false, usage: false, installation: false },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: true,
      fork: "none",
      supportsManualCompaction: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["full"],
      reasoningLevels: ["medium"],
    },
    reasoningLevels: [{ id: "medium", label: "Speak" }],
    composerActions: [],
    models: {
      fallback: [
        {
          id: MODEL,
          displayName: "Echo Server 1",
          description: "Repeats what it hears, from inside the server.",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", description: "Speak" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: true,
        },
      ],
    },
    experimental_placement: "server",
    experimental_serverBridge: createBridge,
  });
}
