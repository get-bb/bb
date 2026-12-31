import { Cli, Http, People, Server, type Client } from "@get-bb/plugin";
import {
  CliError,
  cliCommand,
  defineCli,
  definePlugin,
  type ServerContext,
} from "@get-bb/plugin/server";
import { Account, type AccountFetchInput } from "bb-plugin-bb-account/contract";
import { Mcp } from "./contract.js";
import { z } from "zod";
import { createCliRunner } from "./cli-runner.js";
import { createCommandIndexLoader } from "./command-index.js";
import { createBbMcpHttpHandler } from "./mcp-handler.js";

const MCP_SERVER_VERSION = "0.1.0";
const MCP_ROUTE_PATH = "/mcp";
const MCP_OAUTH_SCOPE = "bb";
const GRANTS_PATH = "/api/mcp/grants";
const GRANTS_REVOKE_PATH = "/api/mcp/grants/revoke";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const grantSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  clientName: z.string(),
  scope: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});

const grantsBodySchema = z.object({ grants: z.array(grantSchema) });
const revokeBodySchema = z.object({ revoked: z.boolean() });

type Grant = z.infer<typeof grantSchema>;

const provides = [Mcp] as const;
const inject = [Cli, Http, People, Server] as const;
const optional = [Account] as const;
type McpContext = ServerContext<
  typeof inject,
  typeof provides,
  typeof optional
>;

function localMcpUrl(ctx: McpContext): string {
  return `${ctx.server.loopbackBaseUrl}/api/v1/plugins/${ctx.pluginId}/http${MCP_ROUTE_PATH}`;
}

function notSignedIn(): CliError {
  return new CliError("This bb is not signed in to a bb account.", {
    code: "not_signed_in",
    hint: "Run `bb account login`, then try again. Remote MCP access goes through bb connect.",
  });
}

function formatGrant(grant: Grant): string {
  const lastUsed =
    grant.lastUsedAt === null
      ? "never used"
      : `last used ${new Date(grant.lastUsedAt).toISOString()}`;
  return `${grant.id}  ${grant.clientName}  connected ${new Date(grant.createdAt).toISOString()}  ${lastUsed}`;
}

export default definePlugin({ inject, optional, provides, apply });

function apply(ctx: McpContext): void {
  const runCli = createCliRunner({
    env: process.env,
    server: () => ({
      url: ctx.server.loopbackBaseUrl,
      dataDir: ctx.server.dataDir,
    }),
  });
  const handler = createBbMcpHttpHandler(
    { runCli, loadCommandIndex: createCommandIndexLoader(runCli) },
    MCP_SERVER_VERSION,
    (error) => ctx.log.warn(`MCP request failed: ${error.message}`),
  );
  ctx.effect(() => () => handler.close());

  for (const method of ["POST", "GET", "DELETE"]) {
    ctx.http.route(
      method,
      MCP_ROUTE_PATH,
      (context) => handler.fetch(context.req.raw),
      { auth: "local", oauthScope: MCP_OAUTH_SCOPE },
    );
  }

  let running: Client<typeof Account> | null = null;
  ctx.inject([Account], ({ bbAccount }) => {
    running = bbAccount;
    return () => {
      running = null;
    };
  });
  function account(): Client<typeof Account> {
    if (running !== null) return running;
    throw new CliError("The bb account plugin is not running.", {
      code: "account_unavailable",
      hint: "Turn it on under Settings, Plugins.",
    });
  }

  async function remoteMcpUrl(): Promise<string | null> {
    const status = await account().status();
    return status.account === null
      ? null
      : `${status.account.serverUrl.replace(/\/+$/u, "")}${MCP_ROUTE_PATH}`;
  }

  async function accountFetch<T>(
    request: Pick<AccountFetchInput, "method" | "path" | "body">,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const result = await account().fetch({ target: "api", ...request });
    if (result.status === 401) throw notSignedIn();
    if (result.status !== 200) {
      throw new CliError(`The bb account service answered ${result.status}.`, {
        code: "account_request_failed",
      });
    }
    return schema.parse(result.body);
  }

  function clients() {
    return accountFetch(
      { method: "GET", path: GRANTS_PATH, body: null },
      grantsBodySchema,
    );
  }

  ctx.provide(Mcp, {
    async connection(clientId) {
      await ctx.people.requireOwner();
      const remoteUrl = await remoteMcpUrl();
      if (!remoteUrl) return { remoteUrl, authorized: false };
      const { grants } = await clients();
      return {
        remoteUrl,
        authorized: grants.some(
          (g) =>
            g.clientId === clientId &&
            g.scope.split(" ").includes(MCP_OAUTH_SCOPE),
        ),
      };
    },
  });

  ctx.cli.register(
    defineCli({
      name: "mcp",
      summary: "Let ChatGPT, Claude and other MCP clients control this bb",
      description:
        "While this plugin is enabled, bb serves a Model Context Protocol endpoint. Remote apps sign in through your bb account and reach it at your bb connect address; apps on this machine can use the local address with this machine's local token.",
      commands: {
        status: cliCommand({
          summary: "Show the MCP addresses for this bb",
          options: { json: JSON_OPTION },
          async run(input) {
            const localUrl = localMcpUrl(ctx);
            let remoteUrl: string | null = null;
            let accountError: string | null = null;
            try {
              remoteUrl = await remoteMcpUrl();
            } catch (error) {
              accountError =
                error instanceof Error ? error.message : String(error);
            }
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ remoteUrl, localUrl, accountError }),
              };
            }
            return {
              exitCode: 0,
              stdout: [
                remoteUrl === null
                  ? `Remote: unavailable (${accountError ?? "sign in with `bb account login` and turn on bb connect"})`
                  : `Remote: ${remoteUrl}`,
                `Local:  ${localUrl}`,
                "Add the remote address as a custom connector in ChatGPT or Claude; you approve access on a bb account page.",
                "An app on this machine using the local address sends the header `Authorization: Bearer bbl_<contents of <bb data dir>/local-access-token>`.",
              ].join("\n"),
            };
          },
        }),
        clients: cliCommand({
          summary: "List the remote apps that can reach this bb over MCP",
          options: { json: JSON_OPTION },
          async run(input) {
            const { grants } = await clients();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(grants)
                : grants.length === 0
                  ? "No remote apps are connected."
                  : grants.map(formatGrant).join("\n"),
            };
          },
        }),
        revoke: cliCommand({
          summary: "Disconnect a remote app",
          positionals: [
            {
              name: "grant-id",
              description: "The id `bb mcp clients` prints",
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const grantId = input.positionals["grant-id"];
            const { revoked } = await accountFetch(
              { method: "POST", path: GRANTS_REVOKE_PATH, body: { grantId } },
              revokeBodySchema,
            );
            if (!revoked) {
              throw new CliError(`No connected app has id ${grantId}.`, {
                code: "unknown_grant",
                hint: "Run `bb mcp clients` for the ids.",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ revoked: true, grantId })
                : `Disconnected ${grantId}. The app loses access within about a minute.`,
            };
          },
        }),
      },
    }),
  );
}
