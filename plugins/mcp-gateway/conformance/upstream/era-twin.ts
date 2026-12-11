/**
 * Era twin of the vendored reference server, for conformance run C.
 *
 * Run C runs the 2026-07-28 suite through bb's gateway against an upstream
 * pinned to 2025-11-25, and the 2025-11-25 suite against an upstream pinned to
 * 2026-07-28. The reference server offers different fixtures on its two faces
 * (the input-required tools exist only on its 2026-07-28 face; logging,
 * resource subscriptions and the server-initiated elicitation and sampling
 * tools only on its 2025-11-25 face), so against the plain server run C would
 * mostly measure missing fixtures, not the gateway's era bridge.
 *
 * This file serves the plain server unchanged on /mcp and a twin on
 * /twin/mcp. The twin offers each face's fixtures also in the other era's
 * form, with the same names, the same questions and the same final results:
 *
 * - 2025-11-25 face (sessions): the input-required tools and prompt ask with
 *   server-initiated requests (elicitation/create, sampling/createMessage,
 *   roots/list) on the call's stream, then answer as the 2026-07-28 versions
 *   do. test_missing_capability asks for sampling. The list-change triggers
 *   send notifications/tools|prompts/list_changed on the session.
 * - 2026-07-28 face (stateless): test_elicitation, test_elicitation_sep1034_
 *   defaults, test_elicitation_sep1330_enums and test_sampling run the plain
 *   server's own handlers and turn each request they send into an
 *   InputRequiredResult (replayed with the answers on the retry);
 *   test_tool_with_logging logs only when the request carries
 *   io.modelcontextprotocol/logLevel; server/discover also declares logging and
 *   resources.subscribe, and subscriptions/listen honours
 *   resourceSubscriptions.
 *
 * Everything else on /twin/mcp is the plain server's.
 */

import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  CreateMessageRequestSchema,
  ElicitRequestSchema,
  ListRootsRequestSchema,
  LoggingMessageNotificationSchema,
  ProgressNotificationSchema,
  ResultSchema
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import plain, {
  createEventStore,
  createMcpServer,
  signMrtState,
  verifyMrtState
} from './everything-server.js';

const ELICIT_NAME = {
  method: 'elicitation/create',
  params: {
    message: 'What is your name?',
    requestedSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name']
    }
  }
} as const;

const CONFIRM = {
  method: 'elicitation/create',
  params: {
    message: 'Please confirm',
    requestedSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: ['ok']
    }
  }
} as const;

const anyResult = z.object({}).passthrough();

function textOf(answer: any, field: string): string {
  const value = answer?.content?.[field];
  return typeof value === 'string' ? value : '';
}

function text(value: string) {
  return { content: [{ type: 'text' as const, text: value }] };
}

// ===== 2025-11-25 face: the 2026-07-28 fixtures as server-initiated requests =====

function addLegacyTwins(mcpServer: McpServer) {
  const tool = (
    name: string,
    description: string,
    run: (ask: (request: any) => Promise<any>) => Promise<any>
  ) =>
    mcpServer.registerTool(
      name,
      { description, inputSchema: {} },
      async (_args, extra) =>
        run((request) => extra.sendRequest(request, anyResult as any))
    );

  tool(
    'test_input_required_result_elicitation',
    'Asks for a name with elicitation/create (twin of the input-required tool)',
    async (ask) => text('Hello, ' + textOf(await ask(ELICIT_NAME), 'name') + '!')
  );

  tool(
    'test_input_required_result_sampling',
    'Asks for a completion with sampling/createMessage (twin)',
    async (ask) => {
      const sample = await ask({
        method: 'sampling/createMessage',
        params: {
          messages: [
            {
              role: 'user',
              content: { type: 'text', text: 'What is the capital of France?' }
            }
          ],
          maxTokens: 100
        }
      });
      const content = sample?.content;
      return text(
        'Sampling result: ' +
          (typeof content?.text === 'string' ? content.text : 'no response')
      );
    }
  );

  tool(
    'test_input_required_result_list_roots',
    'Asks for the roots with roots/list (twin)',
    async (ask) => {
      const listed = await ask({ method: 'roots/list', params: {} });
      const roots = Array.isArray(listed?.roots) ? listed.roots : [];
      return text('Found ' + roots.length + ' root(s)');
    }
  );

  // The 2026-07-28 version keeps its progress in requestState; a session
  // server keeps it in the call itself, so the state check is the answer's.
  tool(
    'test_input_required_result_request_state',
    'Asks for a confirmation with elicitation/create (twin)',
    async (ask) => {
      const answer = await ask(CONFIRM);
      return answer?.content?.ok === true
        ? text('state-ok: requestState validated')
        : text('state-missing: no confirmation');
    }
  );

  // Sent together, as a session server may, so the bridge can gather them
  // into one InputRequiredResult.
  tool(
    'test_input_required_result_multiple_inputs',
    'Asks for a name, a greeting and the roots at once (twin)',
    async (ask) => {
      const [user, greeting, listed] = await Promise.all([
        ask(ELICIT_NAME),
        ask({
          method: 'sampling/createMessage',
          params: {
            messages: [
              {
                role: 'user',
                content: { type: 'text', text: 'Generate a greeting' }
              }
            ],
            maxTokens: 50
          }
        }),
        ask({ method: 'roots/list', params: {} })
      ]);
      const said = greeting?.content?.text;
      const roots = Array.isArray(listed?.roots) ? listed.roots : [];
      return text(
        'Name: ' +
          textOf(user, 'name') +
          '; Greeting: ' +
          (typeof said === 'string' ? said : 'Hello there!') +
          '; Roots: ' +
          roots.length
      );
    }
  );

  tool(
    'test_input_required_result_multi_round',
    'Asks two questions one after the other (twin)',
    async (ask) => {
      const name = textOf(
        await ask({
          method: 'elicitation/create',
          params: {
            message: 'Step 1: What is your name?',
            requestedSchema: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name']
            }
          }
        }),
        'name'
      );
      const color = textOf(
        await ask({
          method: 'elicitation/create',
          params: {
            message: 'Step 2: What is your favorite color?',
            requestedSchema: {
              type: 'object',
              properties: { color: { type: 'string' } },
              required: ['color']
            }
          }
        }),
        'color'
      );
      return text(
        'Multi-round complete for ' + (name || 'friend') + ' who likes ' + color
      );
    }
  );

  // The state a client could tamper with is the gateway's here, not this
  // server's; the twin only asks.
  tool(
    'test_input_required_result_tampered_state',
    'Asks for a confirmation with elicitation/create (twin)',
    async (ask) => {
      await ask(CONFIRM);
      return text('integrity-ok: state verified');
    }
  );

  // A 2025-11-25 server asks only for what the session's client declared, as
  // the 2026-07-28 fixture does for the request's capabilities (bb patch:
  // BB-59; it used to ask for both and keep what came back).
  tool(
    'test_input_required_result_capabilities',
    'Asks with what the client declared: elicitation, sampling (twin)',
    async (ask) => {
      const declared = mcpServer.server.getClientCapabilities() ?? {};
      const asks: [string, () => Promise<any>][] = [];
      if (declared.elicitation !== undefined) {
        asks.push([
          'elicit_input',
          () =>
            ask({
              method: 'elicitation/create',
              params: {
                message: 'Elicitation input',
                requestedSchema: {
                  type: 'object',
                  properties: { value: { type: 'string' } },
                  required: ['value']
                }
              }
            })
        ]);
      }
      if (declared.sampling !== undefined) {
        asks.push([
          'sample_input',
          () =>
            ask({
              method: 'sampling/createMessage',
              params: {
                messages: [
                  {
                    role: 'user',
                    content: { type: 'text', text: 'Sample request' }
                  }
                ],
                maxTokens: 50
              }
            })
        ]);
      }
      const asked = await Promise.allSettled(asks.map(([, run]) => run()));
      const received = asks
        .map(([key]) => key)
        .filter((_key, index) => asked[index]?.status === 'fulfilled');
      return received.length === 0
        ? text('No supported capabilities declared')
        : text('capabilities-ok: received ' + received.join(','));
    }
  );

  tool(
    'test_missing_capability',
    'Requires sampling: asks with sampling/createMessage (twin)',
    async (ask) => {
      await ask({
        method: 'sampling/createMessage',
        params: {
          messages: [{ role: 'user', content: { type: 'text', text: 'Hi' } }],
          maxTokens: 10
        }
      });
      return text('Success');
    }
  );

  mcpServer.registerTool(
    'test_streaming_elicitation',
    {
      description: 'Sends a progress notification, then answers (twin)',
      inputSchema: {}
    },
    async (_args, extra) => {
      const progressToken = extra._meta?.progressToken;
      if (progressToken !== undefined)
        await extra.sendNotification({
          method: 'notifications/progress',
          params: { progressToken, progress: 50, total: 100 }
        });
      return text('Streaming complete');
    }
  );

  mcpServer.registerTool(
    'test_logging_tool',
    { description: 'Logs one message, then answers (twin)', inputSchema: {} },
    async (_args, extra) => {
      await extra.sendNotification({
        method: 'notifications/message',
        params: { level: 'info', data: 'Diagnostic trace logging activated' }
      });
      return text('Logging evaluated');
    }
  );

  mcpServer.registerTool(
    'test_custom_header',
    {
      description: 'Echoes a parameter that is mirrored into a header (twin)',
      inputSchema: { region: z.string() }
    },
    async (args: { region: string }) => text('region: ' + args.region)
  );

  // The 2026-07-28 face tells every open listen stream. The twin tells only
  // the session the trigger was called on, the least a 2025-11-25 server may
  // do, so run C needs bb to hear a change on any of its sessions.
  tool(
    'test_trigger_tool_change',
    'Sends notifications/tools/list_changed on this session (twin)',
    async () => {
      mcpServer.sendToolListChanged();
      return text('Mutation triggered');
    }
  );

  tool(
    'test_trigger_prompt_change',
    'Sends notifications/prompts/list_changed on this session (twin)',
    async () => {
      mcpServer.sendPromptListChanged();
      return text('Mutation triggered');
    }
  );

  mcpServer.registerPrompt(
    'test_input_required_result_prompt',
    { description: 'Asks for context with elicitation/create (twin)' },
    async (extra) => {
      const answer = await extra.sendRequest(
        {
          method: 'elicitation/create',
          params: {
            message: 'What context should the prompt use?',
            requestedSchema: {
              type: 'object',
              properties: { context: { type: 'string' } },
              required: ['context']
            }
          }
        },
        anyResult as any
      );
      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text: 'Prompt with context: ' + textOf(answer, 'context')
            }
          }
        ]
      };
    }
  );

  mcpServer.registerResource(
    'stateless-static-text',
    'test://stateless-static-text',
    {
      description: 'A static text resource served on the draft path (twin)',
      mimeType: 'text/plain'
    },
    async () => ({
      contents: [
        {
          uri: 'test://stateless-static-text',
          mimeType: 'text/plain',
          text: 'Static text content from the stateless draft path.'
        }
      ]
    })
  );
}

// SEP-2164: the 2026-07-28 face puts the unknown URI in the error's data;
// so does the 2025-11-25 spec's own example (server/resources.mdx, "Error
// Handling": data: { uri }). The plain server's 2025-11-25 face leaves data
// out (the SDK's McpError does not set it); the twin adds it.
function withUriInReadErrors(mcpServer: McpServer) {
  const handlers = (mcpServer.server as any)._requestHandlers as Map<
    string,
    (request: any, extra: any) => Promise<any>
  >;
  const read = handlers.get('resources/read');
  if (read === undefined) return;
  handlers.set('resources/read', async (request, extra) => {
    try {
      return await read(request, extra);
    } catch (error: any) {
      if (error && typeof error === 'object' && error.data === undefined)
        error.data = { uri: request.params?.uri };
      throw error;
    }
  });
}

const legacyTransports = new Map<string, StreamableHTTPServerTransport>();

async function legacyFace(req: Request, res: Response) {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;
  const known = sessionId === undefined ? undefined : legacyTransports.get(sessionId);
  if (known !== undefined) {
    await known.handleRequest(req, res, req.body);
    return;
  }
  if (sessionId !== undefined) {
    res.status(404).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Session not found' },
      id: null
    });
    return;
  }
  const mcpServer = createMcpServer();
  addLegacyTwins(mcpServer);
  withUriInReadErrors(mcpServer);
  const transport: StreamableHTTPServerTransport =
    new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      eventStore: createEventStore(),
      retryInterval: 5000,
      onsessioninitialized: (id) => {
        legacyTransports.set(id, transport);
      }
    });
  transport.onclose = () => {
    const id = transport.sessionId;
    if (id !== undefined && legacyTransports.get(id) === transport) {
      legacyTransports.delete(id);
      void mcpServer.close();
    }
  };
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

// ===== 2026-07-28 face: the 2025-11-25 fixtures as input-required results =====

const ASKING_TOOLS = new Set([
  'test_elicitation',
  'test_elicitation_sep1034_defaults',
  'test_elicitation_sep1330_enums',
  'test_sampling'
]);

const LEVELS = [
  'debug',
  'info',
  'notice',
  'warning',
  'error',
  'critical',
  'alert',
  'emergency'
];

type Captured = { method: string; params: unknown };

// Runs one of the plain server's tools in memory. The n-th request it sends
// is answered with answers[n]; the first one without an answer is captured
// and the run is dropped there.
async function replay(
  name: string,
  args: unknown,
  answers: unknown[]
): Promise<
  | { kind: 'asked'; request: Captured }
  | { kind: 'done'; result: unknown; notifications: any[] }
> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  await server.connect(serverT);
  const client = new Client(
    { name: 'era-twin-replay', version: '1.0.0' },
    { capabilities: { sampling: {}, elicitation: {}, roots: {} } }
  );
  const notifications: any[] = [];
  const collect = async (n: unknown) =>
    void notifications.push({ jsonrpc: '2.0', ...(n as object) });
  client.setNotificationHandler(ProgressNotificationSchema, collect);
  client.setNotificationHandler(LoggingMessageNotificationSchema, collect);
  let sent = 0;
  let onAsked: (request: Captured) => void = () => undefined;
  const asked = new Promise<Captured>((resolve) => {
    onAsked = resolve;
  });
  const answer = (method: string) => async (request: any) => {
    const index = sent++;
    if (index < answers.length) return answers[index] as any;
    onAsked({ method, params: request.params });
    return new Promise<never>(() => undefined);
  };
  client.setRequestHandler(ElicitRequestSchema, answer('elicitation/create'));
  client.setRequestHandler(
    CreateMessageRequestSchema,
    answer('sampling/createMessage')
  );
  client.setRequestHandler(ListRootsRequestSchema, answer('roots/list'));
  await client.connect(clientT);
  try {
    const call = client
      .request(
        { method: 'tools/call', params: { name, arguments: args } },
        ResultSchema as any
      )
      .then((result) => ({ kind: 'done' as const, result, notifications }));
    const request = asked.then((captured) => ({
      kind: 'asked' as const,
      request: captured
    }));
    return await Promise.race([call, request]);
  } finally {
    void client.close().catch(() => undefined);
    void server.close().catch(() => undefined);
  }
}

function sse(res: Response) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache'
  });
  return (message: unknown) =>
    res.write('event: message\ndata: ' + JSON.stringify(message) + '\n\n');
}

async function askingTool(
  res: Response,
  id: unknown,
  params: any
): Promise<void> {
  let answers: unknown[] = [];
  if (typeof params.requestState === 'string') {
    const state = verifyMrtState(params.requestState);
    if (state === null || state.kind !== 'era-twin' || state.tool !== params.name) {
      res.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'requestState integrity check failed' }
      });
      return;
    }
    answers = Array.isArray(state.answers) ? state.answers : [];
  }
  const key = 'input_' + (answers.length + 1);
  const given = params.inputResponses?.[key];
  if (given !== undefined) answers = [...answers, given];
  const outcome = await replay(params.name, params.arguments ?? {}, answers);
  if (outcome.kind === 'asked') {
    res.json({
      jsonrpc: '2.0',
      id,
      result: {
        resultType: 'input_required',
        inputRequests: {
          ['input_' + (answers.length + 1)]: outcome.request
        },
        requestState: signMrtState({
          kind: 'era-twin',
          tool: params.name,
          answers,
          nonce: randomUUID()
        })
      }
    });
    return;
  }
  res.json({
    jsonrpc: '2.0',
    id,
    result: { resultType: 'complete', ...(outcome.result as object) }
  });
}

async function loggingTool(
  res: Response,
  id: unknown,
  params: any,
  level: unknown
): Promise<void> {
  if (level !== undefined && !LEVELS.includes(String(level))) {
    res.json({
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: 'Invalid log level: ' + String(level) }
    });
    return;
  }
  const outcome = await replay(params.name, params.arguments ?? {}, []);
  const write = sse(res);
  if (outcome.kind === 'done') {
    if (level !== undefined) {
      const floor = LEVELS.indexOf(String(level));
      for (const n of outcome.notifications)
        if (
          n.method !== 'notifications/message' ||
          LEVELS.indexOf(n.params?.level) >= floor
        )
          write(n);
    } else {
      for (const n of outcome.notifications)
        if (n.method !== 'notifications/message') write(n);
    }
    write({
      jsonrpc: '2.0',
      id,
      result: { resultType: 'complete', ...(outcome.result as object) }
    });
  }
  res.end();
}

interface TwinListen {
  res: Response;
  subscriptionId: string;
  tools: boolean;
  prompts: boolean;
  resources: Set<string>;
}
const twinListens: TwinListen[] = [];

function listen(res: Response, id: unknown, params: any) {
  const asked = params.notifications ?? {};
  const resources: string[] = Array.isArray(asked.resourceSubscriptions)
    ? asked.resourceSubscriptions.filter((uri: unknown) => typeof uri === 'string')
    : [];
  const stream: TwinListen = {
    res,
    subscriptionId: String(id),
    tools: asked.toolsListChanged === true,
    prompts: asked.promptsListChanged === true,
    resources: new Set(resources)
  };
  const write = sse(res);
  write({
    jsonrpc: '2.0',
    method: 'notifications/subscriptions/acknowledged',
    params: {
      _meta: { 'io.modelcontextprotocol/subscriptionId': stream.subscriptionId },
      notifications: {
        ...(stream.tools ? { toolsListChanged: true } : {}),
        ...(stream.prompts ? { promptsListChanged: true } : {}),
        ...(resources.length > 0 ? { resourceSubscriptions: resources } : {})
      }
    }
  });
  twinListens.push(stream);
  res.on('close', () => {
    const index = twinListens.indexOf(stream);
    if (index !== -1) twinListens.splice(index, 1);
  });
}

function notifyTwinListens(
  wants: (stream: TwinListen) => boolean,
  method: string,
  params: Record<string, unknown> = {}
) {
  for (const stream of twinListens) {
    if (!wants(stream)) continue;
    stream.res.write(
      'event: message\ndata: ' +
        JSON.stringify({
          jsonrpc: '2.0',
          method,
          params: {
            ...params,
            _meta: { 'io.modelcontextprotocol/subscriptionId': stream.subscriptionId }
          }
        }) +
        '\n\n'
    );
  }
}

// Answers what the twin adds on the 2026-07-28 face; false hands the request
// to the plain server.
async function modernFace(req: Request, res: Response): Promise<boolean> {
  const body = req.body ?? {};
  const params = body.params ?? {};
  const meta = params._meta ?? {};
  const id = body.id ?? null;
  if (
    req.headers['mcp-protocol-version'] !== '2026-07-28' ||
    meta['io.modelcontextprotocol/protocolVersion'] !== '2026-07-28' ||
    meta['io.modelcontextprotocol/clientCapabilities'] === undefined
  )
    return false;
  switch (body.method) {
    case 'server/discover':
      res.json({
        jsonrpc: '2.0',
        id,
        result: {
          resultType: 'complete',
          supportedVersions: ['2026-07-28'],
          capabilities: {
            tools: { listChanged: true },
            prompts: { listChanged: true },
            resources: { subscribe: true },
            logging: {}
          },
          ttlMs: 0,
          cacheScope: 'private',
          _meta: {
            'io.modelcontextprotocol/serverInfo': {
              name: 'everything-stateless-server (era twin)',
              version: '1.0.0'
            }
          }
        }
      });
      return true;
    case 'subscriptions/listen':
      listen(res, id, params);
      return true;
    case 'tools/call':
      if (ASKING_TOOLS.has(params.name)) {
        await askingTool(res, id, params);
        return true;
      }
      if (params.name === 'test_tool_with_logging') {
        await loggingTool(res, id, params, meta['io.modelcontextprotocol/logLevel']);
        return true;
      }
      if (params.name === 'test_trigger_tool_change') {
        notifyTwinListens((s) => s.tools, 'notifications/tools/list_changed');
        res.json({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...text('Mutation triggered') } });
        return true;
      }
      if (params.name === 'test_trigger_prompt_change') {
        notifyTwinListens((s) => s.prompts, 'notifications/prompts/list_changed');
        res.json({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...text('Mutation triggered') } });
        return true;
      }
      return false;
    default:
      return false;
  }
}

const app = createMcpExpressApp();

app.all('/twin/mcp', async (req, res, next) => {
  try {
    const legacy =
      req.headers['mcp-session-id'] !== undefined ||
      (req.method === 'POST' && req.body?.method === 'initialize');
    if (legacy) {
      await legacyFace(req, res);
      return;
    }
    if (req.method === 'POST' && (await modernFace(req, res))) return;
    req.url = '/mcp';
    plain(req, res, next);
  } catch (error) {
    if (!res.headersSent)
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: String(error) },
        id: null
      });
  }
});

app.use(plain);

export default app;
