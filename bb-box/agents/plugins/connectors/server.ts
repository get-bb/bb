import {
  definePlugin,
  deny,
  doc,
  fail,
  OpError,
  threadHost,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import {
  defineTool,
  section,
  type ToolRegistration,
  Type,
} from "@bb-box/agents-plugin/agent";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import {
  type Json,
  MAX_SECRET_CHARS,
  type PendingRequest,
} from "@bb-box/agents-protocol";
import {
  BlockedAddressError,
  checkAddress,
  guardedFetch,
} from "@bb-box/agents-runtime";
import { readConfig } from "@bb-box/agents-server";
import {
  McpClient,
  type McpFetch,
  StreamableHttpTransport,
  type Tool as McpTool,
  toLlmContent,
} from "@earendil-works/pi-mcp";
import {
  adaptOAuthProvider,
  authorizeMcp,
  McpOAuthAuthorizationRequiredError,
  McpOAuthProvider,
  type McpOAuthState,
} from "@earendil-works/pi-mcp/oauth";
import { approvals } from "../approvals/contract.ts";
import {
  type Connector,
  type ConnectorAppDetail,
  type ConnectorOutcome,
  type ConnectorTool,
  connectors,
  MAX_APP_HTML_BYTES,
  MAX_APP_RESULT_CHARS,
  MAX_CONNECTORS,
  MAX_RESULT_CHARS,
  MAX_TOOLS_PER_CONNECTOR,
} from "./contract.ts";

const CLIENT = { name: "agents", version: "0.1.0" };
/** Where a service sends a person's browser back to after they sign in, under the app's origin. */
const CALLBACK_PATH = "/api/v1/connectors/callback";
/**
 * The same, where the server's links are served on routes of their own (`AGENTS_LINKS_URL`, bb
 * box's open routes): the route `/connectors`, which sends the person on into the app's page to
 * finish (`apps/agents/src/main.ts`).
 */
const LINKS_CALLBACK_PATH = "/connectors/callback";
/**
 * How long a thread trusts the list it read while it renders its prompt, which happens before
 * every model request. A message sent to the thread always reads it anew.
 */
const TOOLS_FRESH_MS = 2000;

/** The agent's tool for adding and managing connectors. */
const MANAGE_TOOL = "connectors";
/** How many of a connector's tools are named to the agent. */
const MAX_TOOLS_NAMED = 12;
/** The field of the form a person types a connector's access token into. */
const TOKEN_FIELD = "ACCESS_TOKEN";
/** The row a thread shows for how something the agent asked about a connector was answered. */
const ANSWERED_ROW = "connectors.answered";
/** Ids of asks that are no longer open, kept to say "already answered" and not "no such". */
const MAX_CLOSED = 50;
/**
 * Said when the agent of a thread someone other than the owner started is asked to change the
 * server's connectors, as that person would be on its page.
 */
export const OWNER_ONLY =
  "Only the owner of this workspace changes its connectors, and this thread was started by someone else. Nothing was changed, and nothing was asked of the person. Tell them to ask the owner to add or change it.";

/**
 * What the agent asked a person for about a connector, in a thread: to sign in to the service,
 * at an address the service gave, or the access token of one that is reached with a token.
 * Holds no secret: the sign-in address carries only the PKCE challenge and the state.
 */
type Ask = {
  kind: "sign_in" | "token";
  name: string;
  url: string;
  /** The connector that waits for the sign-in. A token's connector is added once it is given. */
  connectorId?: string;
  authorizationUrl?: string;
  createdAt: number;
};
const AsksDoc = doc<{ asks: Record<string, Ask>; closed: string[] }>(
  "connectors.asks",
  () => ({
    asks: {},
    closed: [],
  }),
);

type ConnectorRecord = Omit<Connector, "id">;
type ConnectorsState = { connectors: Record<string, ConnectorRecord> };

/** What connectors the server has and how they are doing. Holds nothing secret. */
const ConnectorsDoc = doc<ConnectorsState>("connectors.list", () => ({
  connectors: {},
}));

/**
 * Credentials and cached tool definitions. Kept in a table of the store actor's own
 * database, which no tool and no other actor can read: a document could be asked for.
 */
type Secrets = {
  /** Sent with every request, for a service that issued a fixed token. */
  headers?: Record<string, string>;
  oauth?: McpOAuthState;
  /** Where the service sends the user back after they sign in; fixed for a sign-in attempt. */
  redirectUrl?: string;
  /** An app registered with the service by hand, for one that does not let an app register itself. */
  client?: { id: string; secret?: string };
  /**
   * A sign-in under way: the value the service hands back with the person, and who started it.
   * Only that person may finish it, because the return from the service cannot say who is a
   * member of what.
   */
  pending?: { state: string; user: string | null; askedIn?: string };
  tools?: McpTool[];
};

/** Something wrong with what was asked, to be said to whoever asked. */
class ConnectorError extends Error {}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24) || "service";

/** A provider-safe tool name, at most 64 characters, that says which connector a tool is from. */
export function connectorToolName(connector: string, tool: string): string {
  return `${slug(connector)}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(
    0,
    64,
  );
}

/** How a connector is doing, in a few words. */
function stateOf(connector: ConnectorRecord): string {
  if (!connector.enabled) return "turned off";
  if (connector.status === "needs_auth")
    return "waiting for someone to sign in";
  if (connector.status === "error")
    return `not connected: ${connector.error ?? "no answer"}`;
  return `connected, ${connector.tools.length} tool${connector.tools.length === 1 ? "" : "s"}`;
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A call that failed, as the operations answer it: the shape of an MCP tool result. */
const problem = (text: string) => ({
  isError: true,
  content: [{ type: "text" as const, text }],
});

/** What MCP Apps calls the page of an app: HTML, of this profile. */
const APP_SCHEME = "ui://";

const uiOf = (tool: McpTool): Record<string, unknown> => {
  const ui = tool._meta?.ui;
  return ui !== null && typeof ui === "object"
    ? (ui as Record<string, unknown>)
    : {};
};

/**
 * The MCP App a tool declares for its results: `_meta.ui.resourceUri`, or the flat
 * `_meta["ui/resourceUri"]` that earlier servers wrote. Only a `ui://` address is one.
 */
function appUriOf(tool: McpTool): string | undefined {
  const uri = uiOf(tool).resourceUri ?? tool._meta?.["ui/resourceUri"];
  return typeof uri === "string" && uri.startsWith(APP_SCHEME)
    ? uri
    : undefined;
}

/** Whether a tool's app may call it. A tool that says who it is for and leaves apps out is not. */
function appMayCall(tool: McpTool): boolean {
  const visibility = uiOf(tool).visibility;
  return !Array.isArray(visibility) || visibility.includes("app");
}

/** A tool's result, cut to what one call may put into a thread's context. */
function capped(content: unknown[]): unknown[] {
  let left = MAX_RESULT_CHARS;
  let cut = false;
  const kept: unknown[] = [];
  for (const block of content as {
    type?: string;
    text?: string;
    data?: string;
  }[]) {
    const size = (block.text ?? block.data ?? "").length;
    if (size <= left) {
      kept.push(block);
      left -= size;
    } else {
      cut = true;
      // Half an image is no image; text is worth having as far as it goes.
      if (block.type === "text" && left > 0)
        kept.push({ ...block, text: block.text!.slice(0, left) });
      left = 0;
    }
  }
  if (cut) {
    kept.push({
      type: "text",
      text: `[The result was longer than ${MAX_RESULT_CHARS} characters and was cut.]`,
    });
  }
  return kept;
}

/**
 * Connectors: remote MCP servers whose tools become the tools of every thread. Each is reached
 * over HTTP from the server's store, with a fixed token or with OAuth tokens someone granted;
 * neither is ever in a model's context, in a thread or on a machine. There is one set of
 * credentials per connector: whoever signed in is who it acts as, for everyone.
 */
export const connectorsPlugin = definePlugin({
  manifest: {
    id: "connectors",
    name: "Connectors",
    description:
      "Other services, reached as remote MCP servers, whose tools become the tools of every thread.",
  },
  contracts: [connectors],
  server(bb: TrustedServerApi) {
    const config = readConfig(bb.env);

    bb.add(timeline.row, {
      kind: ANSWERED_ROW,
      render(data) {
        const { name, ok } = data as { name: string; ok: boolean };
        return {
          title: ok ? `Connected ${name}` : `${name} not connected`,
          status: ok ? ("done" as const) : ("error" as const),
        };
      },
    });

    if (bb.realm === "app") {
      // The store checks the `state` the service carries back, and that whoever comes back is
      // who set out.
      bb.implement(connectors.callback, ({ code, state }) =>
        bb.call(connectors.authorize, { code, state }),
      );
      return;
    }

    const store = bb.store;
    const actor = bb.actor;
    if (bb.realm === "store" && store !== null && actor !== null) {
      const sql = actor.sql;
      const list = store.doc(ConnectorsDoc);
      const mcpFetch: McpFetch = guardedFetch(
        (input, init) => fetch(input, init),
        config.allowPrivateHosts,
      );
      // Connections are only kept to save a handshake per call. An actor that was unloaded
      // starts with none and opens them again from the stored credentials.
      const clients = new Map<string, Promise<McpClient>>();
      /** Where the service sends a person back to. */
      const redirectUrl = () =>
        config.linksUrl !== undefined
          ? `${config.linksUrl}${LINKS_CALLBACK_PATH}`
          : config.baseUrl === undefined
            ? undefined
            : new URL(CALLBACK_PATH, config.baseUrl).toString();

      let ready: Promise<void> | undefined;
      const prepare = () =>
        (ready ??= Promise.resolve(
          sql.exec(
            "CREATE TABLE IF NOT EXISTS connectors_secrets (id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT",
          ),
        ).then(() => undefined));

      const secretsOf = async (id: string): Promise<Secrets> => {
        await prepare();
        const row = await sql.get<{ value: string }>(
          "SELECT value FROM connectors_secrets WHERE id = ?",
          id,
        );
        return row === undefined ? {} : (JSON.parse(row.value) as Secrets);
      };

      const saveSecrets = async (
        id: string,
        change: (secrets: Secrets) => Secrets,
      ) => {
        const next = change(await secretsOf(id));
        await sql.run(
          "INSERT INTO connectors_secrets (id, value) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value",
          id,
          JSON.stringify(next),
        );
      };

      const oauth = (
        id: string,
        url: string,
        redirect: string,
        client: Secrets["client"],
        onRedirect: (url: URL) => void,
      ) =>
        new McpOAuthProvider({
          serverUrl: url,
          redirectUrl: redirect,
          clientMetadata: { client_name: "Agents" },
          ...(client === undefined
            ? {}
            : {
                clientId: client.id,
                ...(client.secret === undefined
                  ? {}
                  : { clientSecret: client.secret }),
              }),
          store: {
            load: async () => (await secretsOf(id)).oauth,
            save: (state) =>
              saveSecrets(id, (secrets) => ({ ...secrets, oauth: state })),
          },
          onRedirect,
        });

      /** Open a connection. Rejects with `McpOAuthAuthorizationRequiredError` when someone must sign in. */
      const open = async (
        id: string,
        url: string,
        onRedirect: (url: URL) => void = () => {},
      ): Promise<McpClient> => {
        const secrets = await secretsOf(id);
        const client = new McpClient(CLIENT);
        await client.connect(
          new StreamableHttpTransport({
            url,
            fetch: mcpFetch,
            headers: secrets.headers,
            // Only requests and their answers are needed; no stream is held open between calls.
            openGetStream: false,
            authProvider:
              secrets.headers === undefined && secrets.redirectUrl !== undefined
                ? adaptOAuthProvider(
                    oauth(
                      id,
                      url,
                      secrets.redirectUrl,
                      secrets.client,
                      onRedirect,
                    ),
                  )
                : undefined,
          }),
        );
        return client;
      };

      /** A connection for calling tools, shared between calls and reopened if it was lost. */
      const clientOf = (id: string, url: string): Promise<McpClient> => {
        let client = clients.get(id);
        if (client === undefined) {
          client = open(id, url);
          clients.set(id, client);
          client.then(
            (opened) => opened.onClose(() => clients.delete(id)),
            () => clients.delete(id),
          );
        }
        return client;
      };

      const drop = (id: string) => {
        const client = clients.get(id);
        clients.delete(id);
        void client?.then((opened) => opened.close()).catch(() => {});
      };

      bb.onDispose(() => {
        for (const id of [...clients.keys()]) drop(id);
      });

      const all = async (): Promise<Connector[]> =>
        Object.entries((await list.get()).connectors)
          .map(([id, record]) => ({
            id,
            ...record,
            tools: record.tools.map((tool) => ({ ...tool })),
          }))
          .sort((a, b) => a.addedAt - b.addedAt);

      const get = async (id: string): Promise<Connector> => {
        const found = (await all()).find((connector) => connector.id === id);
        if (found === undefined)
          throw new ConnectorError("There is no such connector.");
        return found;
      };

      const told = () => {
        bb.emit(connectors.changed, {});
        bb.changed(connectors.list);
      };

      /**
       * Connect, or reconnect, and refresh the tools. Says where to send the person if they must
       * sign in, and remembers that `user` is who was sent, and `askedIn`, the thread whose agent
       * asked, which is told when they have signed in.
       */
      const connect = async (
        id: string,
        user: string | null,
        askedIn?: string | null,
      ): Promise<ConnectorOutcome> => {
        const connector = await get(id);
        drop(id);
        const redirect = redirectUrl();
        await saveSecrets(id, ({ pending: _pending, ...secrets }) =>
          secrets.headers || redirect === undefined
            ? secrets
            : { ...secrets, redirectUrl: redirect },
        );
        let authorization: URL | undefined;
        let outcome: Pick<ConnectorRecord, "status" | "error">;
        let tools: McpTool[] = [];
        try {
          const client = await open(
            id,
            connector.url,
            (url) => void (authorization = url),
          );
          try {
            tools = (await client.listTools()).slice(
              0,
              MAX_TOOLS_PER_CONNECTOR,
            );
          } finally {
            await client.close().catch(() => {});
          }
          outcome = { status: "connected", error: null };
        } catch (error) {
          if (
            error instanceof McpOAuthAuthorizationRequiredError &&
            authorization !== undefined
          ) {
            outcome = { status: "needs_auth", error: null };
          } else {
            const secrets = await secretsOf(id);
            outcome = {
              status: "error",
              error:
                secrets.headers === undefined && redirect === undefined
                  ? `${reason(error)} (If the service has people sign in: that needs AGENTS_BASE_URL set to the app's address.)`
                  : reason(error),
            };
          }
        }
        let authorizationUrl: string | undefined;
        if (outcome.status === "needs_auth" && authorization !== undefined) {
          // The service hands `state` back untouched, so that the store can tell whose return
          // it is.
          const state = authorization.searchParams.get("state") ?? "";
          authorizationUrl = authorization.toString();
          await saveSecrets(id, (secrets) => ({
            ...secrets,
            pending: { state, user, ...(askedIn ? { askedIn } : {}) },
          }));
        }
        await saveSecrets(id, (secrets) => ({ ...secrets, tools }));
        const shown = tools.map((tool) => ({
          name: tool.name,
          description: (tool.description ?? tool.title ?? "").slice(0, 300),
        }));
        await list.update((state) => {
          if (!Object.hasOwn(state.connectors, id)) return;
          const record = state.connectors[id]!;
          record.status = outcome.status;
          record.error = outcome.error;
          record.tools = shown;
        });
        told();
        return {
          connector: await get(id),
          ...(authorizationUrl === undefined ? {} : { authorizationUrl }),
        };
      };

      /** The thread whose agent made a call, which is told how a sign-in it asked for went. */
      const askedIn = (caller: { door: string; thread: string | null }) =>
        caller.door === "agent" ? caller.thread : null;

      /** Run an operation, saying what was wrong with the request as a refusal of it. */
      const answer = async <T>(work: () => Promise<T>): Promise<T> => {
        try {
          return await work();
        } catch (error) {
          if (error instanceof ConnectorError)
            return fail("invalid", error.message);
          throw error;
        }
      };

      /**
       * The server's connectors are the owner's to change, as everyone's skills and memory are:
       * a member is refused. The agent acts as whoever started its thread, so it changes them
       * only in the owner's threads; a thread no person started (the host's own) is the
       * server's, and changes them. Connectors have no person's own scope.
       */
      const ownersOnly = async (caller: {
        role: string;
        door: string;
        user: string | null;
      }) => {
        if (caller.role !== "member") return;
        if (caller.door !== "agent")
          deny("Only the owner changes the server's connectors.");
        if (
          caller.user !== null &&
          (await bb.person(caller.user))?.role !== "owner"
        ) {
          deny(OWNER_ONLY);
        }
      };

      bb.implement(connectors.list, async () => ({ connectors: await all() }));

      bb.implement(connectors.add, (input, { caller }) =>
        answer(async () => {
          await ownersOnly(caller);
          const name = input.name.trim();
          if (!name || name.length > 60)
            throw new ConnectorError(
              "Give the connector a name of up to 60 characters.",
            );
          let url: URL;
          try {
            url = checkAddress(input.url.trim(), config.allowPrivateHosts);
          } catch (error) {
            throw new ConnectorError(
              error instanceof BlockedAddressError
                ? error.message
                : `"${input.url}" is not a URL.`,
            );
          }
          // Starts with a letter so that it is never mistaken for a number, as "12345678" or
          // "1e234567" would be by anything that parses a URL's query the way JSON is parsed.
          const id = `c${crypto.randomUUID().slice(0, 8)}`;
          const address = url.toString();
          const addedAt = bb.now();
          const refused = await list.update((state): string | undefined => {
            if (Object.hasOwn(state.connectors, id)) return undefined;
            if (Object.keys(state.connectors).length >= MAX_CONNECTORS)
              return `There are already ${MAX_CONNECTORS} connectors. Remove one first.`;
            if (
              Object.values(state.connectors).some(
                (other) => slug(other.name) === slug(name),
              )
            )
              return `There is already a connector called "${name}".`;
            state.connectors[id] = {
              name,
              url: address,
              enabled: true,
              status: "error",
              error: "Not connected yet.",
              tools: [],
              addedAt,
            };
            return undefined;
          });
          if (refused !== undefined) throw new ConnectorError(refused);
          const token = input.token?.trim();
          const clientId = input.clientId?.trim();
          const clientSecret = input.clientSecret?.trim();
          await saveSecrets(id, () =>
            token
              ? { headers: { authorization: `Bearer ${token}` } }
              : clientId
                ? {
                    client: {
                      id: clientId,
                      ...(clientSecret ? { secret: clientSecret } : {}),
                    },
                  }
                : {},
          );
          return connect(id, caller.user, askedIn(caller));
        }),
      );

      bb.implement(connectors.connect, ({ connectorId }, { caller }) =>
        answer(async () => {
          await ownersOnly(caller);
          return connect(connectorId, caller.user, askedIn(caller));
        }),
      );

      bb.implement(connectors.authorize, ({ code, state }, { caller }) =>
        answer(async () => {
          const waiting = new ConnectorError(
            "No connector is waiting for that sign-in.",
          );
          let found: { connector: Connector; secrets: Secrets } | undefined;
          for (const connector of await all()) {
            const secrets = await secretsOf(connector.id);
            if (state !== "" && secrets.pending?.state === state)
              found = { connector, secrets };
          }
          if (found === undefined || found.secrets.redirectUrl === undefined)
            throw waiting;
          const { connector, secrets } = found;
          // This call may have come through the app's callback, which checks nothing about who
          // is a member of what. Whoever started the sign-in was one, so it has to be them.
          if (caller.user === null || caller.user !== secrets.pending?.user)
            return deny(
              "Only the person who started this sign-in can finish it.",
            );
          try {
            await authorizeMcp(
              oauth(
                connector.id,
                connector.url,
                secrets.redirectUrl!,
                secrets.client,
                () => {},
              ),
              {
                serverUrl: connector.url,
                authorizationCode: code,
                fetch: mcpFetch,
              },
            );
          } catch (error) {
            throw new ConnectorError(
              `The sign-in could not be completed: ${reason(error)}`,
            );
          }
          const outcome = await connect(connector.id, caller.user);
          // The agent that asked for this sign-in is told, in its thread, how it went.
          const thread = secrets.pending?.askedIn;
          if (thread !== undefined) {
            await bb
              .call(connectors.signedIn, {
                threadId: thread,
                connector: outcome.connector,
              })
              .catch((error: unknown) =>
                bb.log.warn(
                  "The thread that asked for a sign-in could not be told",
                  {
                    reason: reason(error),
                  },
                ),
              );
          }
          return outcome;
        }),
      );

      bb.implement(
        connectors.setEnabled,
        ({ connectorId, enabled }, { caller }) =>
          answer(async () => {
            await ownersOnly(caller);
            const found = await list.update((state) => {
              if (!Object.hasOwn(state.connectors, connectorId)) return false;
              state.connectors[connectorId]!.enabled = enabled;
              return true;
            });
            if (!found) throw new ConnectorError("There is no such connector.");
            told();
            return get(connectorId);
          }),
      );

      bb.implement(connectors.remove, ({ connectorId }, { caller }) =>
        answer(async () => {
          await ownersOnly(caller);
          await get(connectorId);
          await list.update(
            (state) => void delete state.connectors[connectorId],
          );
          drop(connectorId);
          await prepare();
          await sql.run(
            "DELETE FROM connectors_secrets WHERE id = ?",
            connectorId,
          );
          told();
          return { removed: true };
        }),
      );

      bb.implement(connectors.tools, async () => {
        const every = await all();
        const tools: ConnectorTool[] = [];
        for (const connector of every) {
          if (!connector.enabled || connector.status !== "connected") continue;
          for (const tool of (await secretsOf(connector.id)).tools ?? []) {
            tools.push({
              connectorId: connector.id,
              connector: connector.name,
              name: connectorToolName(connector.name, tool.name),
              tool: tool.name,
              description: `[${connector.name}] ${tool.description ?? tool.title ?? tool.name}`,
              ...(appUriOf(tool) === undefined
                ? {}
                : { app: { uri: appUriOf(tool)! } }),
              // Providers need an object schema, and some reject one without `properties`.
              parameters: {
                ...tool.inputSchema,
                type: "object",
                properties:
                  (tool.inputSchema.properties as object | undefined) ?? {},
              },
            });
          }
        }
        return { tools, connectors: every };
      });

      /** Something asked of a connector's service, tried once more if the connection had gone stale. */
      const reach = async <T>(
        connector: Connector,
        work: (client: McpClient) => Promise<T>,
      ): Promise<T> => {
        const attempt = async () =>
          work(await clientOf(connector.id, connector.url));
        try {
          return await attempt();
        } catch (error) {
          if (error instanceof McpOAuthAuthorizationRequiredError) throw error;
          drop(connector.id);
          return attempt();
        }
      };

      const unreachable = (connector: Connector, error: unknown) =>
        error instanceof McpOAuthAuthorizationRequiredError
          ? `${connector.name} needs someone to sign in again. Ask the person to reconnect it under Connectors.`
          : `${connector.name} could not be reached: ${reason(error)}`;

      /** Call a connector's tool. What goes wrong is said in the result, as MCP says a failure. */
      const callTool = async (
        connectorId: string,
        tool: string,
        args: Record<string, unknown>,
        signal: AbortSignal | undefined,
      ) => {
        const connector = (await all()).find(
          (other) => other.id === connectorId,
        );
        if (connector === undefined)
          return problem("That connector has been removed.");
        if (!connector.enabled)
          return problem(
            `${connector.name} is turned off. Its tools are not yours for now.`,
          );
        try {
          const result = await reach(connector, (client) =>
            client.callTool(tool, args, { signal }),
          );
          // MCP reports a failing tool in its result, not as a protocol error.
          return {
            content: capped(toLlmContent(result)),
            isError: result.isError === true,
            ...(result.structuredContent === undefined
              ? {}
              : { structuredContent: result.structuredContent as unknown }),
          };
        } catch (error) {
          return problem(unreachable(connector, error));
        }
      };

      bb.implement(
        connectors.callTool,
        ({ connectorId, tool, arguments: args }, { signal }) =>
          callTool(connectorId, tool, args, signal),
      );

      bb.implement(connectors.appResource, ({ connectorId, uri }, { signal }) =>
        answer(async () => {
          // Any other address is a resource of the service that nobody asked to be shown.
          if (!uri.startsWith(APP_SCHEME))
            throw new ConnectorError(
              "Only a ui:// resource can be shown as an app.",
            );
          const connector = await get(connectorId);
          if (!connector.enabled)
            throw new ConnectorError(`${connector.name} is turned off.`);
          let contents;
          try {
            contents = (
              await reach(connector, (client) =>
                client.readResource(uri, { signal }),
              )
            ).contents;
          } catch (error) {
            throw new ConnectorError(unreachable(connector, error));
          }
          const page = contents.find((content) =>
            (content.mimeType ?? "").toLowerCase().startsWith("text/html"),
          );
          if (page === undefined)
            throw new ConnectorError(
              `${connector.name} has no HTML page at that address.`,
            );
          // Measured before a blob is decoded: base64 is four characters for every three bytes.
          const size =
            "text" in page
              ? new TextEncoder().encode(page.text).length
              : page.blob.length * 0.75;
          if (size > MAX_APP_HTML_BYTES)
            throw new ConnectorError(
              `That app is larger than ${MAX_APP_HTML_BYTES / 1024} KB and is not shown.`,
            );
          if ("text" in page) return { html: page.text };
          const bytes = Uint8Array.from(atob(page.blob), (char) =>
            char.charCodeAt(0),
          );
          return { html: new TextDecoder().decode(bytes) };
        }),
      );

      /**
       * Why the server's rules keep an app from making a call, if they do. The agent's
       * own calls are checked by the approvals plugin in the thread, where it can ask someone;
       * here there is nobody to ask, so only what is allowed outright goes through. The call is
       * known by the name the agent has for it, which is what a rule is set for.
       */
      const withheld = async (
        name: string,
        args: Record<string, unknown>,
      ): Promise<string | undefined> => {
        let rules: Record<string, string>;
        try {
          rules = (await bb.call(approvals.rules, {})).rules;
        } catch (error) {
          // A deployment without approvals has no rules, for the agent either.
          if (error instanceof OpError && error.code === "unimplemented")
            return undefined;
          return "This could not be checked against the server's rules, so it was not done.";
        }
        const abilities = bb
          .read(approvals.ability)
          .filter(
            (ability) =>
              ability.tools.includes(name) &&
              (ability.actions === undefined ||
                (typeof args.action === "string" &&
                  ability.actions.includes(args.action))),
          )
          .map((ability) => ability.id);
        const subjects = abilities.length > 0 ? abilities : [`tool:${name}`];
        if (typeof args.machine === "string" && args.machine.trim() !== "")
          subjects.push(`machine:${args.machine.trim()}`);
        // Only rules that are not "allow" are listed, the defaults that ask among them.
        const held = subjects.map((subject) => rules[subject] ?? "allow");
        if (held.includes("deny"))
          return `${name} has been switched off for this workspace.`;
        if (held.some((rule) => rule !== "allow"))
          return `${name} needs approval in this workspace, and an app cannot ask for it. Ask the agent to do it, or allow the tool in the workspace's Tools settings.`;
        return undefined;
      };

      bb.implement(
        connectors.appCallTool,
        ({ connectorId, tool, arguments: args }, { signal }) =>
          answer(async () => {
            const connector = await get(connectorId);
            // Only what the agent is offered: the tools listed when the connector last connected.
            const known = ((await secretsOf(connectorId)).tools ?? []).find(
              (other) => other.name === tool,
            );
            if (known === undefined)
              throw new ConnectorError(
                `${connector.name} has no tool called "${tool}".`,
              );
            if (!appMayCall(known))
              throw new ConnectorError(
                `"${tool}" is not a tool its app may call.`,
              );
            const refusal = await withheld(
              connectorToolName(connector.name, tool),
              args,
            );
            if (refusal !== undefined) return deny(refusal);
            return callTool(connectorId, tool, args, signal);
          }),
      );
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;

    type Offered = { tools: ConnectorTool[]; connectors: Connector[] };
    let read: { at: number; value: Offered; key: string } | undefined;

    const toolOf = (tool: ConnectorTool): ToolRegistration => ({
      name: tool.name,
      description: tool.description,
      parameters: Type.Unsafe(tool.parameters),
      execute: async (args) => {
        try {
          const input = (args ?? {}) as Record<string, unknown>;
          const result = await bb.call(connectors.callTool, {
            connectorId: tool.connectorId,
            tool: tool.tool,
            arguments: input,
          });
          const answered = {
            output: result.content as { type: "text"; text: string }[],
            isError: result.isError,
          };
          if (tool.app === undefined) return answered;
          // The tool has a page of its own for its results. The result says so, with what the
          // page is told when someone opens it; the page is not fetched until then.
          const app: ConnectorAppDetail = {
            connectorId: tool.connectorId,
            uri: tool.app.uri,
            tool: tool.tool,
            input,
            ...(JSON.stringify(result).length > MAX_APP_RESULT_CHARS
              ? {}
              : { result }),
          };
          // Arguments and results are JSON by the time they are here; their types do not say so.
          return { ...answered, details: { app: app as unknown as Json } };
        } catch (error) {
          return {
            isError: true,
            output: [
              {
                type: "text" as const,
                text: `${tool.connector} could not be reached: ${reason(error)}`,
              },
            ],
          };
        }
      },
    });

    const about = section("connectors", async () => {
      const { connectors: every } = await current();
      // Nothing is said where there are no connectors: the tool names itself among the
      // deferred ones.
      if (every.length === 0) return "";
      return `Connectors are other services whose tools are yours, named after the service. The \`${MANAGE_TOOL}\` tool adds, signs in to and removes them; people can also add them in Settings.\n${every
        .map((connector) => `- ${connector.name}: ${stateOf(connector)}`)
        .join("\n")}`;
    });

    const asks = thread.doc(AsksDoc);
    /** Whether this thread's agent may change the server's connectors: the owner's threads. */
    const mayChange = async () => {
      const starter = (await thread.info()).createdBy;
      return starter === null || (await bb.person(starter))?.role === "owner";
    };
    const reply = (text: string) => ({
      output: [{ type: "text" as const, text }],
    });
    const refuse = (text: string) => ({ ...reply(text), isError: true });

    /** Whether there is a person in the conversation to sign in or type a token. */
    const hasPerson = async () => {
      const info = await thread.info();
      return info.parentId === null && info.createdBy !== null;
    };

    /** Ask the person something about a connector. The same ask made again is the one there is. */
    const ask = async (
      wanted: Ask,
    ): Promise<{ id: string; fresh: boolean }> => {
      const newId = `k${crypto.randomUUID().slice(0, 8)}`;
      return asks.update((state) => {
        for (const [id, open] of Object.entries(state.asks)) {
          if (
            open.kind === wanted.kind &&
            slug(open.name) === slug(wanted.name)
          ) {
            // A new sign-in replaces the address of the old one: only the newest one works.
            state.asks[id] = { ...wanted, createdAt: open.createdAt };
            return { id, fresh: false };
          }
        }
        state.asks[newId] = wanted;
        return { id: newId, fresh: true };
      });
    };

    /** Take an ask off the list. Returns it, or undefined when it was not open. */
    const settle = (where: (id: string, open: Ask) => boolean) =>
      asks.update((state): (Ask & { id: string }) | undefined => {
        const found = Object.entries(state.asks).find(([id, open]) =>
          where(id, open),
        );
        if (found === undefined) return undefined;
        delete state.asks[found[0]];
        state.closed = [...(state.closed ?? []), found[0]].slice(-MAX_CLOSED);
        return { id: found[0], ...found[1] };
      });

    const pending = async (): Promise<PendingRequest[]> =>
      Object.entries((await asks.get()).asks)
        .map(([id, open]): PendingRequest => {
          const common = {
            id,
            plugin: "connectors",
            answer: connectors.answer.name,
            actions: [
              {
                id: "decline",
                label: open.kind === "sign_in" ? "Not now" : "Don't give it",
              },
            ],
            createdAt: open.createdAt,
          };
          if (open.kind === "sign_in") {
            return {
              ...common,
              kind: "sign_in",
              title: `Sign in to ${open.name}`,
              detail: `The agent added the connector "${open.name}" (${open.url}). Sign in to the service so that its tools can be used.`,
              link: {
                url: open.authorizationUrl!,
                label: `Sign in to ${open.name}`,
              },
            };
          }
          const data: Json = {
            fields: [
              {
                name: TOKEN_FIELD,
                description: `The access token of ${open.name}, for its MCP server at ${open.url}`,
              },
            ],
            purpose: `For the connector "${open.name}". It is kept with the workspace's connectors and is not shown to the agent or kept in the conversation.`,
            file: null,
            machine: null,
            keep: false,
          };
          return {
            ...common,
            kind: "secret",
            title: `The agent asks for the access token of ${open.name}`,
            detail: `It is kept with the workspace's connectors and is not shown to the agent or kept in the conversation.`,
            data,
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt);

    bb.add(threadHost.requests, {
      id: "connectors",
      list: pending,
      watch: async (listener) => (await asks.watch?.(listener)) ?? (() => {}),
    });

    /** Tell the agent how a connector it asked for got on, and give it a turn. */
    const tell = (key: string, name: string, text: string, ok: boolean) =>
      thread.report({
        kind: ANSWERED_ROW,
        data: { name, text, ok },
        note: text,
        key,
      });

    /** How a connector is doing, as the agent is told it once it was added or signed in to. */
    const outcomeOf = (connector: Connector) => {
      if (connector.status === "connected") {
        const names = connector.tools
          .slice(0, MAX_TOOLS_NAMED)
          .map((tool) => tool.name);
        const more = connector.tools.length - names.length;
        return `"${connector.name}" is connected, with ${connector.tools.length} tool${connector.tools.length === 1 ? "" : "s"}${names.length > 0 ? `: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}` : ""}. They are yours, named ${slug(connector.name)}__<tool>, from your next call.`;
      }
      if (connector.status === "needs_auth")
        return `"${connector.name}" still waits for someone to sign in to the service.`;
      return `"${connector.name}" could not connect: ${connector.error ?? "the service did not answer"}.`;
    };

    bb.implement(connectors.signedIn, async ({ connector }) => {
      const asked = await settle(
        (_, open) =>
          open.kind === "sign_in" && open.connectorId === connector.id,
      );
      if (asked !== undefined) {
        await current(true);
        await tell(
          asked.id,
          connector.name,
          `The person signed in to ${connector.name}. ${outcomeOf(connector)} Carry on with what you wanted it for.`,
          connector.status === "connected",
        );
      }
      return { ok: true as const };
    });

    bb.implement(
      connectors.answer,
      async ({ requestId, action, values }, { caller }) => {
        if (caller.door === "agent" || caller.user === null)
          deny("Only a person can answer what the agent asked.");
        const state = await asks.get();
        const open = Object.hasOwn(state.asks, requestId)
          ? state.asks[requestId]
          : undefined;
        if (open === undefined) {
          if ((state.closed ?? []).includes(requestId))
            fail("conflict", "That request is no longer open.");
          fail("not_found", "There is no such request in this thread.");
          throw new Error("unreachable");
        }
        const who =
          (await bb.person(caller.user!))?.name ?? "A person in this workspace";
        if (action === "decline") {
          if ((await settle((id) => id === requestId)) === undefined)
            fail("conflict", "That request is no longer open.");
          await tell(
            requestId,
            open.name,
            open.kind === "sign_in"
              ? `${who} chose not to sign in to ${open.name} for now. The connector stays added and is not connected. Do not ask again unless they bring it up; carry on without it.`
              : `${who} chose not to give the access token of ${open.name}. Nothing was added. Do not ask again: carry on without it, or say what cannot be done without it.`,
            false,
          );
          return { ok: true as const };
        }
        if (open.kind !== "token")
          fail("invalid", "A sign-in is finished on the service's own page.");
        const token =
          values !== undefined && Object.hasOwn(values, TOKEN_FIELD)
            ? values[TOKEN_FIELD]
            : undefined;
        if (typeof token !== "string" || token.trim() === "")
          fail("invalid", `Give a value for ${TOKEN_FIELD}.`);
        if (token!.length > MAX_SECRET_CHARS || /[\r\n\0]/.test(token!))
          fail(
            "invalid",
            `${TOKEN_FIELD} must be one line of at most ${MAX_SECRET_CHARS / 1024} KiB.`,
          );
        let outcome: ConnectorOutcome;
        try {
          outcome = await bb.call(connectors.add, {
            name: open.name,
            url: open.url,
            token: token!.trim(),
          });
        } catch (error) {
          // The store's refusals name a connector or an address, never the token.
          const text =
            error instanceof OpError
              ? error.message
              : "The connector could not be added.";
          return fail("invalid", text);
        }
        await settle((id) => id === requestId);
        await current(true);
        await tell(
          requestId,
          open.name,
          `${who} gave the access token of ${open.name}, and the connector was added. The token was not shown to you. ${outcomeOf(outcome.connector)}`,
          outcome.connector.status === "connected",
        );
        return { ok: true as const };
      },
    );

    // Take back what the thread asked for and was not given, when its work has been stopped.
    bb.on(threads.stop, async (input, next) => {
      const result = await next(input);
      await asks
        .update((state) => {
          const open = Object.keys(state.asks);
          for (const id of open) delete state.asks[id];
          state.closed = [...(state.closed ?? []), ...open].slice(-MAX_CLOSED);
        })
        .catch((error: unknown) =>
          bb.log.warn("Requests could not be withdrawn", { error }),
        );
      return result;
    });

    /** The server's connector of a name or id, from what it lists now. */
    const find = async (wanted: string): Promise<Connector | undefined> => {
      const every = (await bb.call(connectors.list, {})).connectors;
      return (
        every.find((one) => one.id === wanted) ??
        every.find((one) => one.name.toLowerCase() === wanted.toLowerCase()) ??
        every.find((one) => slug(one.name) === slug(wanted))
      );
    };

    /** What happened when a connector was added or connected again, for the agent. */
    const connected = async (outcome: ConnectorOutcome, again: boolean) => {
      const { connector, authorizationUrl } = outcome;
      await current(true);
      if (connector.status !== "needs_auth" || authorizationUrl === undefined)
        return connector.status === "error"
          ? refuse(outcomeOf(connector))
          : reply(outcomeOf(connector));
      if (!(await hasPerson()))
        return reply(
          `"${connector.name}" was ${again ? "tried again" : "added"}, and the service wants someone to sign in. There is no person in this conversation to do it: say in your answer that someone has to sign in to it under Settings, Connectors.`,
        );
      const { fresh } = await ask({
        kind: "sign_in",
        name: connector.name,
        url: connector.url,
        connectorId: connector.id,
        authorizationUrl,
        createdAt: bb.now(),
      });
      return reply(
        `"${connector.name}" was ${again ? "tried again" : "added"}, and the service wants the person to sign in. ${fresh ? "A Sign in button is in front of them" : "The Sign in button in front of them now opens a fresh sign-in"}, above their message box; you are told here once they have signed in. Say in a sentence that they need to sign in, then stop and wait. Do not paste the sign-in address into the chat.`,
      );
    };

    const manage = defineTool({
      name: MANAGE_TOOL,
      deferred: true,
      description:
        "Add and manage connectors: other services' remote MCP servers, whose tools become yours (named <connector>__<tool>) in every thread of this workspace. " +
        'action "list" shows each one, how it is doing and its tools. "add" needs `name` (what to call it) and `url` (the address of its MCP server, which the person or the service\'s documentation gives you, such as https://mcp.example.com/mcp). ' +
        "If the service has people sign in (OAuth), a Sign in button appears for the person above their message box, and you are told here once they have. If it is reached with a fixed access token or API key instead, pass `needs_token: true`: the person is asked to type it into a form and you never see it. Never ask for a token in the chat. " +
        '"reconnect" tries one again (and asks for a fresh sign-in if it needs one); "enable", "disable" and "remove" need `name`. ' +
        'Only the workspace\'s owner changes its connectors: in a thread someone else started, only "list" works, so ask the owner instead.',
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal("list"),
          Type.Literal("add"),
          Type.Literal("reconnect"),
          Type.Literal("enable"),
          Type.Literal("disable"),
          Type.Literal("remove"),
        ]),
        name: Type.Optional(
          Type.String({
            description: "The connector: its name, or for add what to call it",
          }),
        ),
        url: Type.Optional(
          Type.String({
            description: "For add: the address of its MCP server",
          }),
        ),
        needs_token: Type.Optional(
          Type.Boolean({
            description:
              "For add: the service is reached with an access token the person has, not a sign-in",
          }),
        ),
      }),
      execute: async (args) => {
        try {
          if (args.action === "list") {
            const every = (await bb.call(connectors.list, {})).connectors;
            if (every.length === 0)
              return reply("This workspace has no connectors.");
            return reply(
              every
                .map((one) => {
                  const names = one.tools
                    .slice(0, MAX_TOOLS_NAMED)
                    .map((tool) => tool.name);
                  const more = one.tools.length - names.length;
                  return `- ${one.name} (${one.url}): ${stateOf(one)}${names.length > 0 ? `. Tools: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}` : ""}`;
                })
                .join("\n"),
            );
          }
          // Asked before anything else, so that nothing is asked of the person that would be
          // refused when they answer.
          if (!(await mayChange())) return refuse(OWNER_ONLY);
          const wanted = (args.name ?? "").trim();
          if (wanted === "") return refuse(`"${args.action}" needs \`name\`.`);
          if (args.action === "add") {
            const url = (args.url ?? "").trim();
            if (url === "")
              return refuse(
                '"add" needs `url`, the address of its MCP server.',
              );
            const existing = await find(wanted);
            if (
              existing !== undefined &&
              existing.url === url &&
              args.needs_token !== true
            )
              return connected(
                await bb.call(connectors.connect, { connectorId: existing.id }),
                true,
              );
            if (existing !== undefined)
              return refuse(
                `There is already a connector called "${existing.name}" (${existing.url}). Pick another name, or remove that one first.`,
              );
            if (args.needs_token === true) {
              try {
                checkAddress(url, config.allowPrivateHosts);
              } catch (error) {
                return refuse(
                  error instanceof BlockedAddressError
                    ? error.message
                    : `"${url}" is not a URL.`,
                );
              }
              if (!(await hasPerson()))
                return refuse(
                  "Only a conversation with a person can ask for an access token: there has to be someone to type it. Say in your answer what you needed.",
                );
              const { fresh } = await ask({
                kind: "token",
                name: wanted,
                url,
                createdAt: bb.now(),
              });
              return reply(
                fresh
                  ? `Asked the person for the access token of "${wanted}". A form is in front of them; the connector is added once they fill it in, and you are told here. Do not wait for it or ask again, and do not ask them to paste the token into the chat.`
                  : `You have already asked for the access token of "${wanted}", and the person has not answered yet. Do not ask again.`,
              );
            }
            return connected(
              await bb.call(connectors.add, { name: wanted, url }),
              false,
            );
          }
          const connector = await find(wanted);
          if (connector === undefined)
            return refuse(
              `There is no connector called "${wanted}". action "list" shows them.`,
            );
          if (args.action === "reconnect")
            return connected(
              await bb.call(connectors.connect, { connectorId: connector.id }),
              true,
            );
          if (args.action === "remove") {
            await bb.call(connectors.remove, { connectorId: connector.id });
            await settle((_, open) => open.connectorId === connector.id);
            await current(true);
            return reply(
              `Removed "${connector.name}", and its credentials with it.`,
            );
          }
          const enabled = args.action === "enable";
          const changed = await bb.call(connectors.setEnabled, {
            connectorId: connector.id,
            enabled,
          });
          await current(true);
          return reply(`"${changed.name}" is ${stateOf(changed)}.`);
        } catch (error) {
          return refuse(reason(error));
        }
      },
    });

    /**
     * The server's connectors as this thread last read them. The tools offered to the agent
     * are replaced whenever what was read differs from what is offered.
     */
    const current = async (fresh = false): Promise<Offered> => {
      if (!fresh && read !== undefined && bb.now() - read.at < TOOLS_FRESH_MS)
        return read.value;
      let value: Offered;
      try {
        value = await bb.call(connectors.tools, {});
      } catch (error) {
        bb.log.warn("Connectors could not be read", { reason: reason(error) });
        // What was offered stands: a store that is slow to answer takes no tool away.
        return read?.value ?? { tools: [], connectors: [] };
      }
      const key = JSON.stringify(value.tools);
      const changed = key !== (read?.key ?? "[]");
      read = { at: bb.now(), value, key };
      if (changed)
        bb.agent.extend({
          sections: [about],
          tools: [manage, ...value.tools.map(toolOf)],
        });
      return value;
    };

    bb.agent.extend({ sections: [about], tools: [manage] });
    // The tools of a request are fixed before its prompt sections are rendered, so reading the
    // list there is one request late for a tool that has just appeared. Whatever gives the agent
    // a turn is a message sent to the thread: the list is brought up to date before it goes in.
    bb.on(threads.send, async (input, next) => {
      await current(true);
      return next(input);
    });
    // A thread that was loaded again offers its tools from the start.
    bb.onStart(() => void current());
  },
});
