/**
 * The box's MCP server's three tools (docs/protocol/2-calls.md, "Over MCP"): what they are, as
 * a client is told, and what `list_apis` and `describe_api` answer. Both are made from what
 * `GET /api/w/<ws>/apis` and the catalog route give (discovery.ts), with the same checks
 * (`callers.mayUse`), so that MCP and HTTP say the same. `call_operation` goes through the
 * router's own call (calls.ts); the transport is http/mcp.ts.
 */
import type { App } from "./apps.ts";
import { boxApiName } from "./box/api.ts";
import type { CallersShape, TokenCaller } from "./callers.ts";
import { apisFor, catalogFor, permissionOf } from "./discovery.ts";
import { Refused, unknownOperation } from "./errors.ts";

/** The tools' names. */
export const listTool = "list_apis";
export const describeTool = "describe_api";
export const callTool = "call_operation";

/** What a client is told at `initialize`: what this box is, and how the three tools go together. */
export const instructions = [
  "This is a bb box: a server that runs apps for one workspace. Each app may serve an API, and you call it as the person your token acts for.",
  `Three tools reach every API you may use, of every installed app: ${listTool} says what you may use and whether you hold each permission; ${describeTool} gives one API, or one operation of it, in full (input and output schemas, permission, refusals); ${callTool} calls an operation with its input and gives back its answer.`,
  `Begin with ${listTool}. Describe an operation before calling it the first time, then call it. A refusal comes back as a tool error naming the refusal, with a sentence saying why.`,
  `To write an app and deploy it to this box, call the operation ${boxApiName}/guide and follow the guide it gives.`,
].join(" ");

const apiField = {
  type: "string",
  description: `The API's name, as ${listTool} gives it (for example ${boxApiName}).`,
};
const operationField = {
  type: "string",
  description: `An operation of that API, as ${listTool} gives it (for example apps.list).`,
};

/** The tools, as `tools/list` gives them: the same for every caller. */
export const tools = [
  {
    name: listTool,
    title: "List the APIs you may use",
    description: `Lists what you may use on this bb box: each API of the installed apps that you can reach, with its app and what it is for, and each of its operations with its name, whether it is a query (reads) or a mutation (changes something), and what it does. For each operation, holds says whether you have its permission; when you do not, refusal is the sentence a call would be refused with. Raw routes and topics are listed too, but they are reached over HTTP, not with these tools: a raw route is at its url, with your token as a bearer token. Takes no input. Call it first, and again later: the list changes as apps are installed and removed.`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: describeTool,
    title: "Describe an API or an operation",
    description: `Describes one API in full, or one operation of it: the JSON schema of its input and of its answer, the permission it needs and whether you hold it, and the refusals it can answer. Give api, and operation for just that operation. Use it before calling an operation the first time, to know the input it takes.`,
    inputSchema: {
      type: "object",
      properties: { api: apiField, operation: operationField },
      required: ["api"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: callTool,
    title: "Call an operation",
    description: `Calls an operation of an API on this bb box, as the person your token acts for, and gives back its answer. Give api and operation, as ${listTool} names them, and input: the JSON object that fits the operation's input schema (${describeTool} gives it; {} when it takes nothing; left out, it is {}), as an object, not as a string of JSON. A query only reads; a mutation changes something. When the call is refused, the result is an error whose text names the refusal (Forbidden, InvalidInput, UnknownOperation, ...) and says why in a sentence.`,
    inputSchema: {
      type: "object",
      properties: {
        api: apiField,
        operation: operationField,
        // Said to be an object, so that a model does not write the JSON out as a string: with
        // no type here, some do. A value of another kind is still sent on as it is.
        input: {
          type: "object",
          description:
            "The operation's input, fitting its input schema: an object, not a string of JSON. Left out, it is {}.",
        },
      },
      required: ["api", "operation"],
    },
  },
] as const;

/** What a tool answers: the value as structured content and as JSON text. */
export const answered = (value: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent:
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? value
      : { result: value },
});

/**
 * A refusal as a tool's answer: an error a model reads, never a protocol error. The structured
 * content is the HTTP answer's body (`{ error: { name, message, from } }`); the text names the
 * refusal and says why.
 */
export const refusedAnswer = (error: {
  readonly name: string;
  readonly message: string;
  readonly from: "platform" | "app";
  readonly details?: Record<string, unknown> | undefined;
}) => {
  const body = {
    error: {
      ...error.details,
      name: error.name,
      message: error.message,
      from: error.from,
    },
  };
  const more =
    error.details === undefined || Object.keys(error.details).length === 0
      ? ""
      : `\n${JSON.stringify(error.details)}`;
  return {
    content: [
      {
        type: "text",
        text: `${error.name}${error.from === "app" ? " (from the app)" : ""}: ${error.message}${more}`,
      },
    ],
    structuredContent: body,
    isError: true,
  };
};

const described = (item: { description?: string }) =>
  item.description === undefined ? {} : { description: item.description };

const reason = (item: { holds: boolean; refusal?: string }) => ({
  holds: item.holds,
  ...(item.refusal === undefined ? {} : { refusal: item.refusal }),
});

/**
 * What `list_apis` answers: `GET /api/w/<ws>/apis` for the same caller, made short. `origin` is
 * the box's public address, for the raw routes' and the event connection's addresses.
 */
export const listApis = (
  callers: CallersShape,
  caller: TokenCaller,
  callingApp: App,
  all: ReadonlyArray<App>,
  workspace: string,
  origin: string,
) => {
  const listed = apisFor(callers, caller, callingApp, all, workspace);
  return {
    workspace: listed.workspace,
    caller: listed.caller,
    apis: listed.apis.map((api) => ({
      name: api.name,
      app: api.app,
      appName: api.appName,
      ...described(api),
      operations: api.operations.map((op) => ({
        name: op.name,
        kind: op.kind,
        ...described(op),
        ...reason(op),
      })),
      ...(api.topics.length === 0
        ? {}
        : {
            topics: api.topics.map((topic) => ({
              name: topic.name,
              ...described(topic),
              keyed: topic.keyed,
              ...reason(topic),
            })),
          }),
      ...(api.raw.length === 0
        ? {}
        : {
            raw: api.raw.map((route) => ({
              prefix: route.prefix,
              ...described(route),
              ...reason(route),
              url: origin + route.path,
            })),
          }),
    })),
    overHttp: `Raw routes and topics are HTTP's, not tools: a tool cannot carry a body of bytes or a stream. Reach a raw route at its url, and follow a topic with the event connection (POST ${origin}/api/w/${workspace}/events, then POST ${origin}/api/w/${workspace}/subscribe with { "connection", "topic": "<api>/<topic>" }), each with the header Authorization: Bearer and your token.`,
  };
};

/** The refusals any call can answer, said once for every operation. */
const platformRefusals = [
  {
    name: "Unauthenticated",
    status: 401,
    when: "Your token has ended (revoked, its hour up, or its app or member gone).",
  },
  {
    name: "Forbidden",
    status: 403,
    when: "You may not use it: your app does not use this API, it is private, or you lack its permission. The sentence says which.",
  },
  {
    name: "UnknownOperation",
    status: 404,
    when: "No installed app serves it.",
  },
  {
    name: "InvalidInput",
    status: 400,
    when: "The input does not fit the input schema (the sentence names the first field that does not), or is too large.",
  },
  {
    name: "TooManyCalls",
    status: 429,
    when: "Your token already has 2,000 calls in flight.",
  },
  {
    name: "BackendUnavailable",
    status: 502,
    when: "The app's backend is not running, or did not answer.",
  },
  {
    name: "BackendFailed",
    status: 502,
    when: "The app's backend answered with something it does not declare.",
  },
  {
    name: "Unavailable",
    status: 503,
    when: "The platform is stopping.",
  },
];

/** What `app.bb.box`'s operations answer besides (docs/protocol/2-calls.md, "app.bb.box"). */
const boxRefusals: Record<
  string,
  ReadonlyArray<{ name: string; status: number; when: string }>
> = {
  "apps.makeLive": [
    {
      name: "NotFound",
      status: 404,
      when: "There is no such app or version.",
    },
    {
      name: "NotLive",
      status: 422,
      when: "Its backend did not answer its health check: the version before is live again, and the sentence has what it printed.",
    },
  ],
  "apps.remove": [
    { name: "NotFound", status: 404, when: "There is no such app installed." },
    {
      name: "Conflict",
      status: 409,
      when: "with does not name exactly the apps removed with it; removes lists them.",
    },
  ],
  "apps.installAgain": [
    {
      name: "NotFound",
      status: 404,
      when: "The app does not come with this bb box.",
    },
    {
      name: "NotLive",
      status: 422,
      when: "Its backend did not answer its health check.",
    },
    {
      name: "BuildFailed",
      status: 422,
      when: "Installed from its repository, its build failed or ran out of time: the sentence has the end of what it printed.",
    },
  ],
};

/** The refusals one operation can answer: the platform's, then the ones it declares. */
const refusalsOf = (
  server: App,
  name: string,
  errors: ReadonlyArray<string>,
) => [
  ...platformRefusals.map((refusal) => ({ ...refusal, from: "platform" })),
  ...(server.api?.name === boxApiName ? (boxRefusals[name] ?? []) : []).map(
    (refusal) => ({ ...refusal, from: "platform" }),
  ),
  ...errors.map((error) => ({
    name: error,
    status: 422,
    from: "app",
    when: "Declared by the app: its sentence says why.",
  })),
];

type Written = Record<string, unknown>;

/**
 * What `describe_api` answers: the API's catalog as the catalog route gives it to this caller
 * (`catalogFor`), with whether the caller holds each item and why not, and each operation's
 * refusals; or one operation of it. An operation the catalog leaves out (a private one) is
 * refused as a call would be.
 */
export const describeApi = (
  callers: CallersShape,
  caller: TokenCaller,
  server: App,
  operation: string | undefined,
  workspace: string,
  origin: string,
): Written | Refused => {
  const api = server.api!;
  const written = catalogFor(caller, server, api) as Written;
  const ops = (written["operations"] ?? {}) as Record<string, Written>;
  const permissions = (written["permissions"] ?? {}) as Record<string, Written>;
  const usable = (
    item: { visibility: string; permission: string },
    what: string,
  ) => {
    const { holds, refusal } = permissionOf(
      callers,
      caller,
      server,
      item,
      what,
    );
    return { holds, ...(refusal === undefined ? {} : { refusal }) };
  };
  const operationOf = (name: string) => {
    const op = api.operations[name]!;
    return {
      ...ops[name],
      ...usable(op, `${api.name}/${name}`),
      refusals: refusalsOf(server, name, op.errors),
    };
  };
  if (operation !== undefined) {
    const op = Object.hasOwn(api.operations, operation)
      ? api.operations[operation]
      : undefined;
    if (op === undefined) {
      return unknownOperation(`No app here serves ${api.name}/${operation}.`);
    }
    if (!Object.hasOwn(ops, operation)) {
      // Left out of the catalog for this caller: the refusal a call would get.
      const refused = callers.mayUse(
        caller,
        server,
        op,
        `${api.name}/${operation}`,
      );
      return refused instanceof Refused
        ? refused
        : unknownOperation(`No app here serves ${api.name}/${operation}.`);
    }
    const bundle = permissions[op.permission];
    return {
      api: api.name,
      app: server.id,
      appName: server.name,
      operation,
      ...operationOf(operation),
      permission: {
        name: op.permission,
        ...bundle,
        ...usable(op, `${api.name}/${operation}`),
      },
      ...(written["$defs"] === undefined ? {} : { $defs: written["$defs"] }),
    };
  }
  const topics = (written["topics"] ?? {}) as Record<string, Written>;
  const raw = (written["raw"] ?? []) as Array<Written & { prefix: string }>;
  return {
    ...written,
    app: server.id,
    appName: server.name,
    operations: Object.fromEntries(
      Object.keys(ops).map((name) => [name, operationOf(name)]),
    ),
    topics: Object.fromEntries(
      Object.entries(topics).map(([name, topic]) => [
        name,
        {
          ...topic,
          ...usable(api.topics[name]!, `${api.name}/${name}`),
        },
      ]),
    ),
    raw: raw.map((route) => {
      const declared = api.raw.find((item) => item.prefix === route.prefix)!;
      return {
        ...route,
        ...usable(declared, `${server.id}${route.prefix}`),
        url: `${origin}/api/w/${workspace}/raw/${server.id}${route.prefix}`,
      };
    }),
  };
};
