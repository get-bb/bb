import {
  WORKSPACE_CONNECTION_PAGE_PATHS,
  WORKSPACE_CONNECTION_SCOPES,
  WORKSPACE_CONNECTIONS_DISABLED_MESSAGE,
  workspaceConnectionScopeSchema,
  type WorkspaceConnection,
  type WorkspaceConnectionScope,
} from "@bb/server-contract";
import { Command } from "commander";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { outputJson } from "../command-result.js";
import { openUrlInBrowser } from "../open-url.js";
import { columnWidths, printBorderlessTable } from "../table.js";
import { collectOption } from "./helpers.js";

const SIGN_IN_POLL_MS = 1000;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SOCKET_WAIT_MS = 5_000;

interface JsonOptions {
  json?: boolean;
}

interface AddOptions extends JsonOptions {
  name?: string;
  scope: string[];
  device?: boolean;
  open?: boolean;
}

function parseScopes(values: string[]): WorkspaceConnectionScope[] {
  if (values.length === 0) return [...WORKSPACE_CONNECTION_SCOPES];
  return values.map((value) => {
    const parsed = workspaceConnectionScopeSchema.safeParse(value);
    if (!parsed.success) {
      throw new Error(
        `Unknown scope "${value}". Use ${WORKSPACE_CONNECTION_SCOPES.join(" or ")}.`,
      );
    }
    return parsed.data;
  });
}

async function requireWorkspaceConnections(serverUrl: string): Promise<void> {
  const config = await createCliBbSdk(serverUrl).system.config();
  if (!config.experiments.workspaceConnections) {
    throw new Error(WORKSPACE_CONNECTIONS_DISABLED_MESSAGE);
  }
}

async function waitForSocket(
  sdk: ReturnType<typeof createCliBbSdk>,
  connection: WorkspaceConnection,
): Promise<WorkspaceConnection> {
  const deadline = Date.now() + SOCKET_WAIT_MS;
  let current = connection;
  while (current.status === "connecting" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    current = await sdk.experimental_connections.get({ id: connection.id });
  }
  return current;
}

function describeStatus(connection: WorkspaceConnection): string {
  switch (connection.status) {
    case "connected":
      return "connected";
    case "connecting":
      return "connecting";
    case "offline":
      return connection.lastError === null
        ? "offline"
        : `offline (${connection.lastError})`;
    case "revoked":
      return `revoked (${connection.revokedReason ?? "no reason"})`;
    case "held":
      return `held (${connection.lastError ?? "data directory copied"})`;
  }
}

function printConnection(connection: WorkspaceConnection): void {
  console.log(`${connection.name} (${connection.id})`);
  console.log(`  URL: ${connection.url}`);
  console.log(`  Status: ${describeStatus(connection)}`);
  console.log(`  Scopes: ${connection.scopes.join(" ")}`);
  if (connection.remoteLabel !== null) {
    console.log(`  Workspace: ${connection.remoteLabel}`);
  }
  if (connection.remoteServerId !== null) {
    console.log(`  Server ID: ${connection.remoteServerId}`);
  }
}

export function registerConnectionCommands(
  program: Command,
  getUrl: () => string,
): void {
  const connection = program
    .command("connection")
    .description(
      "Connect this bb to other bb workspaces you can sign in to, and manage connections in both directions",
    );

  connection
    .command("add <url>")
    .description(
      "Sign this bb in to another workspace and stay connected. Opens a browser to approve; --device prints a code to approve elsewhere",
    )
    .option(
      "--name <name>",
      "Name to use for the workspace in this bb (default: its host and port)",
    )
    .option(
      "--scope <scope>",
      `Scope to request (repeatable; default: ${WORKSPACE_CONNECTION_SCOPES.join(", ")})`,
      collectOption,
      [],
    )
    .option(
      "--device",
      "Use a code instead of a browser redirect (for headless workspaces)",
    )
    .option("--no-open", "Print the approval URL instead of opening a browser")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (url: string, opts: AddOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const started = await sdk.experimental_connections.startSignIn({
          url,
          name: opts.name ?? null,
          scopes: parseScopes(opts.scope),
          method: opts.device ? "device" : "browser",
        });
        const log = (line: string): void => {
          (opts.json ? console.error : console.log)(line);
        };
        if (started.method === "device") {
          log(`In a browser or the bb desktop app signed in to ${url}, open:`);
          log(`  ${started.verificationUriComplete}`);
          log(`and confirm the code ${started.userCode}.`);
        } else {
          log("Approve the connection in your browser:");
          log(`  ${started.authorizationUrl}`);
          if (opts.open !== false) {
            openUrlInBrowser(started.authorizationUrl);
          }
        }
        const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;
        while (Date.now() < deadline) {
          const state = await sdk.experimental_connections.signInState({
            flowId: started.flowId,
          });
          if (state.status === "connected") {
            const connection = await waitForSocket(sdk, state.connection);
            if (outputJson(opts, connection)) return;
            console.log(`Signed in to ${connection.url}`);
            printConnection(connection);
            return;
          }
          if (state.status === "failed") throw new Error(state.message);
          await new Promise((resolve) => setTimeout(resolve, SIGN_IN_POLL_MS));
        }
        throw new Error("Timed out waiting for approval");
      }),
    );

  connection
    .command("list")
    .description("List workspaces this bb is connected to")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonOptions) => {
        const { connections } =
          await createCliBbSdk(getUrl()).experimental_connections.list();
        if (outputJson(opts, { connections })) return;
        if (connections.length === 0) {
          console.log(
            "No connected workspaces. Add one with `bb connection add <url>`.",
          );
          return;
        }
        const rows = connections.map((entry) => [
          entry.name,
          entry.url,
          describeStatus(entry),
          entry.scopes.join(" "),
          entry.id,
        ]);
        printBorderlessTable(
          {
            head: ["Name", "URL", "Status", "Scopes", "ID"],
            colWidths: columnWidths(rows, [4, 3, 6, 6, 2]),
          },
          rows,
        );
      }),
    );

  connection
    .command("show <name-or-id>")
    .description("Show one connected workspace")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: JsonOptions) => {
        const entry = await createCliBbSdk(
          getUrl(),
        ).experimental_connections.get({ id });
        if (outputJson(opts, entry)) return;
        printConnection(entry);
      }),
    );

  connection
    .command("reconnect <name-or-id>")
    .description("Dial a disconnected workspace now instead of waiting")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: JsonOptions) => {
        const entry = await createCliBbSdk(
          getUrl(),
        ).experimental_connections.reconnect({ id });
        if (outputJson(opts, entry)) return;
        printConnection(entry);
      }),
    );

  connection
    .command("resume")
    .description(
      "Print the link that lets this bb dial its connections again after its data directory was copied or restored",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonOptions) => {
        await requireWorkspaceConnections(getUrl());
        const url = new URL(
          WORKSPACE_CONNECTION_PAGE_PATHS.resume,
          getUrl(),
        ).toString();
        if (outputJson(opts, { url })) return;
        console.log(
          `Open this link in a browser or the bb desktop app signed in to this bb, and resume only on the copy you keep using:\n  ${url}`,
        );
      }),
    );

  connection
    .command("remove <name-or-id>")
    .description(
      "Disconnect from a workspace and revoke this bb's sign-in there",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: JsonOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).experimental_connections.remove({ id });
        if (outputJson(opts, result)) return;
        console.log(
          result.remoteRevoked
            ? `Removed ${id} and revoked its sign-in on the other workspace`
            : `Removed ${id}. The other workspace could not be reached, so its sign-in stays listed there until its owner runs \`bb connection revoke\`.`,
        );
      }),
    );

  connection
    .command("incoming")
    .description("List other workspaces signed in to this bb")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonOptions) => {
        const { connections } =
          await createCliBbSdk(
            getUrl(),
          ).experimental_connections.listIncoming();
        if (outputJson(opts, { connections })) return;
        if (connections.length === 0) {
          console.log("No other workspace is signed in to this bb.");
          return;
        }
        const rows = connections.map((entry) => [
          entry.id,
          entry.remoteLabel ?? entry.label,
          entry.connected ? "connected" : "offline",
          entry.scopes.join(" "),
          new Date(entry.lastUsedAt).toLocaleString(),
        ]);
        printBorderlessTable(
          {
            head: ["ID", "Workspace", "Status", "Scopes", "Last used"],
            colWidths: columnWidths(rows, [2, 9, 6, 6, 9]),
          },
          rows,
        );
      }),
    );

  connection
    .command("revoke <id>")
    .description(
      "Revoke another workspace's sign-in to this bb and close its connection",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: JsonOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).experimental_connections.revokeIncoming({ id });
        if (outputJson(opts, result)) return;
        console.log(`Revoked ${id}`);
      }),
    );

  connection
    .command("approve <user-code>")
    .description(
      "Print the link that approves a workspace waiting to sign in to this bb with a device code",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (userCode: string, opts: JsonOptions) => {
        await requireWorkspaceConnections(getUrl());
        const url = new URL(WORKSPACE_CONNECTION_PAGE_PATHS.device, getUrl());
        url.searchParams.set("user_code", userCode);
        if (outputJson(opts, { url: url.toString() })) return;
        console.log(
          `Open this link in a browser or the bb desktop app signed in to this bb, check the workspace and scopes, then allow or deny it:\n  ${url.toString()}`,
        );
      }),
    );
}
