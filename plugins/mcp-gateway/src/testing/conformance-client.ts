import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { createGateway } from "../engine/gateway.js";
import type { View } from "../engine/gateway.js";
import { ChooseServerError, SignInError } from "../oauth/errors.js";
import { createOAuthManager } from "../oauth/manager.js";
import type { OAuthConnection } from "../oauth/manager.js";
import { createOrganization } from "../oauth/org.js";
import { withSignIn } from "../oauth/plugin.js";
import {
  CHOICE_MIGRATIONS,
  IDP_MIGRATIONS,
  MACHINE_MIGRATIONS,
  OAUTH_MIGRATIONS,
  createOAuthStore,
} from "../oauth/store.js";
import { createSecretBox } from "../secrets.js";
import type { Principal } from "../tokens.js";
import { modernRequest } from "./harness.js";

const MODERN_VERSIONS = new Set(["2026-07-28", "DRAFT-2026-v1"]);
const REDIRECT_URI = "http://localhost:3000/callback";
const CLIENT_DOCUMENT_URL =
  "https://conformance-test.local/client-metadata.json";
const MAX_SIGN_INS = 3;

const contextSchema = z.looseObject({
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  private_key_pem: z.string().optional(),
  idp_issuer: z.string().optional(),
  idp_client_id: z.string().optional(),
  idp_id_token: z.string().optional(),
  toolCalls: z
    .array(
      z.object({
        name: z.string(),
        arguments: z.record(z.string(), z.unknown()),
      }),
    )
    .optional(),
});

const inputRequiredSchema = z.looseObject({
  resultType: z.literal("input_required"),
  inputRequests: z.record(z.string(), z.looseObject({ method: z.string() })),
  requestState: z.string().optional(),
});

function say(message: string): void {
  process.stderr.write(`[driver] ${message}\n`);
}

async function main(): Promise<void> {
  const scenario = process.env.MCP_CONFORMANCE_SCENARIO ?? "";
  const serverUrl = process.argv.at(-1) ?? "";
  if (scenario === "" || !URL.canParse(serverUrl)) {
    throw new Error(
      "usage: MCP_CONFORMANCE_SCENARIO=<scenario> conformance-client <server url>",
    );
  }
  const context = contextSchema.parse(
    JSON.parse(process.env.MCP_CONFORMANCE_CONTEXT ?? "{}"),
  );
  const era = MODERN_VERSIONS.has(
    process.env.MCP_CONFORMANCE_PROTOCOL_VERSION ?? "",
  )
    ? "modern"
    : "legacy";
  say(`${scenario} against ${serverUrl} as a ${era} caller`);

  const database = new Database(":memory:");
  for (const statement of [
    ...OAUTH_MIGRATIONS,
    ...MACHINE_MIGRATIONS,
    ...CHOICE_MIGRATIONS,
    ...IDP_MIGRATIONS,
  ])
    database.exec(statement);
  const box = createSecretBox(randomBytes(32));
  const log = (event: string, detail?: Record<string, unknown>): void =>
    say(detail === undefined ? event : `${event} ${JSON.stringify(detail)}`);
  const store = createOAuthStore(database, box);
  const organization = createOrganization({ store, log });
  const oauth = createOAuthManager({ store, log, organization });
  const connection: OAuthConnection = {
    id: "mcpc_conformance",
    slug: "conformance",
    name: "Conformance",
    url: serverUrl,
  };
  const target = withSignIn({ ...connection, headers: {}, era: "auto" }, oauth);
  const gateway = createGateway({
    connections: () => [target],
    box,
    version: "0.0.0-conformance",
    log,
  });
  const view: View = { kind: "connection", slug: connection.slug };
  const principal: Principal = {
    tokenId: "conformance",
    threadId: null,
    projectId: null,
    hostId: null,
  };

  const machine = scenario.startsWith("auth/client-credentials-");
  if (machine) {
    if (context.client_id === undefined)
      throw new Error("the scenario gave no client_id");
    oauth.setMachine(
      connection,
      context.private_key_pem === undefined
        ? { clientId: context.client_id, secret: context.client_secret ?? "" }
        : { clientId: context.client_id, privateKey: context.private_key_pem },
    );
  }

  const enterprise = scenario === "auth/enterprise-managed-authorization";
  if (enterprise) {
    const { idp_issuer, idp_client_id, idp_id_token, client_id } = context;
    if (
      idp_issuer === undefined ||
      idp_client_id === undefined ||
      idp_id_token === undefined ||
      client_id === undefined
    )
      throw new Error("the scenario gave no organization sign-in");
    await organization.configure({
      issuer: idp_issuer,
      clientId: idp_client_id,
    });
    const claims = z
      .object({
        sub: z.string(),
        exp: z.number(),
        email: z.string().optional(),
      })
      .parse(
        JSON.parse(
          Buffer.from(idp_id_token.split(".")[1] ?? "", "base64url").toString(
            "utf8",
          ),
        ),
      );
    store.saveIdpSession(
      { idToken: idp_id_token, idTokenExpiresAt: claims.exp * 1000 },
      { subject: claims.sub, email: claims.email ?? null, fresh: true },
    );
    say("the person signed in to the organization; bb has its ID token");
    const outcome = await oauth.signInThroughOrganization(connection, {
      client: {
        id: client_id,
        ...(context.client_secret === undefined
          ? {}
          : { secret: context.client_secret }),
      },
    });
    say(`sign-in through the organization: ${outcome}`);
  }

  let signIns = 0;
  const signIn = async (): Promise<void> => {
    if (machine) throw new Error("the server refused bb's client credentials");
    if (enterprise)
      throw new Error(
        "the server still asks for a sign-in after the organization's",
      );
    signIns += 1;
    if (signIns > MAX_SIGN_INS)
      throw new Error("the server kept asking for another sign-in");
    const begin = (authorizationServer?: string) =>
      oauth.begin(connection, {
        ...(authorizationServer === undefined ? {} : { authorizationServer }),
        redirectUri: REDIRECT_URI,
        clientDocumentUrl: CLIENT_DOCUMENT_URL,
        ...(context.client_id === undefined
          ? {}
          : {
              client: {
                id: context.client_id,
                ...(context.client_secret === undefined
                  ? {}
                  : { secret: context.client_secret }),
              },
            }),
      });
    const started = await begin().catch(async (error: unknown) => {
      if (!(error instanceof ChooseServerError)) throw error;
      const [first] = error.options;
      if (first === undefined) throw error;
      say(`asked to choose: ${error.message} The person picks ${first.url}.`);
      return begin(first.url);
    });
    const response = await fetch(started.authorizationUrl, {
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (location === null) {
      throw new Error(
        `the authorization server did not redirect (HTTP ${response.status})`,
      );
    }
    await oauth.finish(new URL(location).searchParams, () => connection);
    await gateway.forget(connection.id);
  };
  const wantsSignIn = async (): Promise<boolean> => {
    if (oauth.summaries().get(connection.id)?.needsMoreAccess === true)
      return true;
    const probe = await gateway.probe(target);
    say(`probe: ${JSON.stringify(probe)}`);
    return !probe.ok && probe.needsSignIn;
  };

  const withCaller = async <T>(
    run: (client: Client) => Promise<T>,
  ): Promise<T> => {
    const client = new Client(
      { name: "bb-conformance-caller", version: "1.0.0" },
      {
        capabilities: { elicitation: { form: { applyDefaults: true } } },
        versionNegotiation: {
          mode: era === "modern" ? { pin: "2026-07-28" } : "legacy",
        },
      },
    );
    client.setRequestHandler("elicitation/create", () => ({
      action: "accept",
      content: {},
    }));
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://gateway.test/mcp"), {
        fetch: (resource, init) =>
          gateway.handle(new Request(resource, init), view, principal),
      }),
    );
    try {
      return await run(client);
    } finally {
      await client.close().catch(() => undefined);
    }
  };

  const exercise = async (client: Client): Promise<boolean> => {
    const { tools } = await client.listTools();
    say(`tools: ${tools.map((tool) => tool.name).join(", ")}`);
    const call = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<boolean> => {
      const result = await client.callTool({ name, arguments: args });
      say(`${name}: ${JSON.stringify(result).slice(0, 300)}`);
      return result.isError !== true;
    };

    if (context.toolCalls !== undefined) {
      for (const planned of context.toolCalls) {
        await call(planned.name, planned.arguments).catch((error: unknown) =>
          say(`${planned.name} failed: ${String(error)}`),
        );
      }
      return true;
    }
    if (scenario.startsWith("auth/")) return call("test-tool", {});
    switch (scenario) {
      case "json-schema-ref-no-deref":
      case "request-metadata":
        return true;
      case "json-schema-2020-12-preservation": {
        const focal = tools.find(
          (tool) => tool.name === "json_schema_2020_12_tool",
        );
        return focal === undefined
          ? false
          : call("json_schema_echo", { schema: focal.inputSchema });
      }
      case "elicitation-sep1034-client-defaults":
        return call("test_client_elicitation_defaults", {});
      case "sse-retry":
        return call("test_reconnection", {});
      case "http-invalid-tool-headers": {
        for (const tool of tools) {
          await call(tool.name, { region: "us-west1" }).catch(
            (error: unknown) => say(`${tool.name} failed: ${String(error)}`),
          );
        }
        return true;
      }
      case "http-standard-headers": {
        const [tool] = tools;
        if (tool !== undefined) await call(tool.name, {});
        const capabilities = client.getServerCapabilities() ?? {};
        if (capabilities.resources !== undefined) {
          const { resources } = await client.listResources();
          const [resource] = resources;
          if (resource !== undefined)
            await client.readResource({ uri: resource.uri });
        }
        if (capabilities.prompts !== undefined) {
          const { prompts } = await client.listPrompts();
          const [prompt] = prompts;
          if (prompt !== undefined)
            await client.getPrompt({ name: prompt.name });
        }
        return true;
      }
      default: {
        const [tool] = tools;
        return tool === undefined ? true : call(tool.name, { a: 2, b: 3 });
      }
    }
  };

  const requestState = async (): Promise<void> => {
    const send = async (
      params: Record<string, unknown>,
    ): Promise<Record<string, unknown> | undefined> => {
      const reply = await modernRequest(gateway, {
        view,
        principal,
        method: "tools/call",
        params,
      });
      say(`${String(params.name)}: ${JSON.stringify(reply).slice(0, 300)}`);
      return reply.result;
    };
    const round = async (name: string, between?: string): Promise<void> => {
      const first = inputRequiredSchema.safeParse(
        await send({ name, arguments: {} }),
      );
      if (!first.success) return;
      if (between !== undefined) await send({ name: between, arguments: {} });
      const inputResponses = Object.fromEntries(
        Object.entries(first.data.inputRequests)
          .filter(([, request]) => request.method === "elicitation/create")
          .map(([key]) => [
            key,
            { action: "accept", content: { confirmed: true } },
          ]),
      );
      await send({
        name,
        arguments: {},
        inputResponses,
        ...(first.data.requestState === undefined
          ? {}
          : { requestState: first.data.requestState }),
      });
    };
    await round("test_mrtr_echo_state", "test_mrtr_unrelated");
    await round("test_mrtr_no_state");
    await send({ name: "test_mrtr_no_result_type", arguments: {} });
  };

  try {
    for (;;) {
      if (await wantsSignIn()) await signIn();
      if (scenario === "sep-2322-client-request-state") {
        await requestState();
        break;
      }
      const done = await withCaller(exercise).catch(async (error: unknown) => {
        if (await wantsSignIn()) return false;
        throw error;
      });
      if (done || !(await wantsSignIn())) break;
    }
  } finally {
    await gateway.close();
    database.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    say(
      error instanceof SignInError
        ? `sign-in refused (${error.code}): ${error.message}`
        : `failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    process.exit(1);
  },
);
