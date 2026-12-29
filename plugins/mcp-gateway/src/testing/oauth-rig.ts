import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { randomBytes } from "node:crypto";
import { createGateway } from "../engine/gateway.js";
import type { Gateway, GatewayOptions } from "../engine/gateway.js";
import type { UpstreamTarget } from "../engine/upstream.js";
import { createOAuthManager } from "../oauth/manager.js";
import type { OAuthConnection, OAuthManager } from "../oauth/manager.js";
import { createOrganization } from "../oauth/org.js";
import type { Organization } from "../oauth/org.js";
import { withSignIn } from "../oauth/plugin.js";
import {
  CHOICE_MIGRATIONS,
  IDP_MIGRATIONS,
  MACHINE_MIGRATIONS,
  OAUTH_MIGRATIONS,
  createOAuthStore,
} from "../oauth/store.js";
import type { OAuthStore } from "../oauth/store.js";
import { createSecretBox } from "../secrets.js";
import type { SecretBox } from "../secrets.js";
import { createFakeAuthServer, protectServer } from "./fake-auth-server.js";
import type {
  FakeAuthServer,
  FakeAuthServerOptions,
  ProtectedServer,
} from "./fake-auth-server.js";
import { createFakeIdp } from "./fake-idp.js";
import type { FakeIdp, FakeIdpOptions } from "./fake-idp.js";
import { createFakeServer } from "./fake-server.js";
import { ANONYMOUS } from "./harness.js";

export const REDIRECT_URI =
  "http://127.0.0.1:4000/api/v1/plugins/bb--mcp-gateway/http/oauth/callback";
export const CLIENT_DOCUMENT_URL =
  "https://bb.example/api/v1/plugins/bb--mcp-gateway/http/oauth/client.json";
export const IDP_ISSUER = "http://idp.localhost";
export const IDP_CLIENT = { id: "bb-at-idp", secret: "idp-client-secret-4321" };
export const AS_CLIENT = {
  id: "bb-at-notes",
  secret: "notes-client-secret-8765",
};

export interface SentRequest {
  method: string;
  url: string;
  authorization: string | null;
  body: string;
}

export interface OAuthRig {
  clock: { now: number };
  auth: FakeAuthServer;
  server: ProtectedServer;
  connection: OAuthConnection;
  target: UpstreamTarget;
  manager: OAuthManager;
  store: OAuthStore;
  box: SecretBox;
  database: Parameters<typeof createOAuthStore>[0];
  gateway: Gateway;
  events: { event: string; detail?: Record<string, unknown> }[];
  lapsed: string[];

  hosts: Record<string, typeof fetch>;

  outbound: string[];
  sent: SentRequest[];

  idp: FakeIdp;
  organization: Organization;
  organizationEnded: number[];
  setUpOrganization(secret?: boolean): Promise<void>;
  signInOrganization(): Promise<void>;
  useOwnClient(issuer?: string): void;

  begin(request?: {
    client?: { id: string; secret?: string };
    document?: boolean;
    authorizationServer?: string;
    chooseAgain?: boolean;
  }): Promise<URL>;

  visit(authorizationUrl: URL): Promise<URLSearchParams>;
  finish(query: URLSearchParams): Promise<OAuthConnection>;
  signIn(): Promise<void>;
  echo(text: string): Promise<string>;
  close(): Promise<void>;
}

export function createOAuthRig(
  input: {
    auth?: Partial<FakeAuthServerOptions>;
    protect?: Parameters<typeof protectServer>[2];
    addresses?: Record<string, string>;
    gateway?: Partial<GatewayOptions>;
    idp?: Partial<FakeIdpOptions>;
    idJag?: "profile" | "grant" | false;
    clientDocument?: string | null;
  } = {},
): OAuthRig {
  const clock = { now: 1_800_000_000_000 };
  const now = (): number => clock.now;
  const upstream = createFakeServer({ mode: "modern", name: "notes" });
  const outbound: string[] = [];
  const sent: SentRequest[] = [];
  const hosts: Record<string, typeof fetch> = {};
  const route: typeof fetch = async (resource, init) => {
    const request = new Request(resource, init);
    outbound.push(`${request.method} ${request.url}`);
    sent.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.get("authorization"),
      body: request.body === null ? "" : await request.clone().text(),
    });
    const handler = hosts[new URL(request.url).origin];
    if (handler === undefined) throw new TypeError("fetch failed");
    return handler(request);
  };
  const idp = createFakeIdp({
    issuer: IDP_ISSUER,
    clients: [
      {
        clientId: IDP_CLIENT.id,
        clientSecret: IDP_CLIENT.secret,
        redirectUris: [REDIRECT_URI],
      },
    ],
    clientAt: { "http://auth.localhost": AS_CLIENT.id },
    now,
    ...input.idp,
  });
  const auth = createFakeAuthServer({
    issuer: "http://auth.localhost",
    resource: upstream.url,
    now,
    fetchClientDocument: route,
    ...(input.idJag === false
      ? {}
      : {
          idJag: {
            issuer: idp.issuer,
            publicKey: idp.publicKey,
            advertise: input.idJag ?? "profile",
          },
        }),
    ...input.auth,
    clients: [
      {
        clientId: AS_CLIENT.id,
        clientSecret: AS_CLIENT.secret,
        redirectUris: [REDIRECT_URI],
      },
      ...(input.auth?.clients ?? []),
    ],
  });
  const server = protectServer(upstream, auth, input.protect);
  hosts[new URL(upstream.url).origin] = server.fetch;
  hosts[new URL(auth.issuer).origin] = auth.fetch;
  hosts[new URL(idp.issuer).origin] = idp.fetch;
  hosts["https://bb.example"] = async () =>
    Response.json({
      client_id: CLIENT_DOCUMENT_URL,
      client_name: "bb",
      redirect_uris: [REDIRECT_URI],
    });

  const host = createFakePluginHost({ pluginId: "bb--mcp-gateway" });
  const database = host.bb.storage.database();
  host.bb.storage.migrate(database, [
    ...OAUTH_MIGRATIONS,
    ...MACHINE_MIGRATIONS,
    ...CHOICE_MIGRATIONS,
    ...IDP_MIGRATIONS,
  ]);
  const box = createSecretBox(randomBytes(32));
  const store = createOAuthStore(database, box, now);
  const events: OAuthRig["events"] = [];
  const log: Parameters<typeof createOAuthManager>[0]["log"] = (
    event,
    detail,
  ) => {
    events.push(detail === undefined ? { event } : { event, detail });
  };
  const resolve = async (hostname: string): Promise<string[]> => [
    input.addresses?.[hostname] ?? "127.0.0.1",
  ];
  const lapsed: string[] = [];
  const organizationEnded: number[] = [];
  const organization = createOrganization({
    store,
    log,
    fetch: route,
    now,
    resolve,
    onEnded: () => organizationEnded.push(now()),
  });
  const manager = createOAuthManager({
    store,
    log,
    fetch: route,
    now,
    resolve,
    organization,
    clientDocument: async () => input.clientDocument ?? null,
    onLapsed: (ended) => lapsed.push(ended.slug),
  });
  const connection: OAuthConnection = {
    id: "mcpc_notes",
    slug: "notes",
    name: "Notes",
    url: upstream.url,
  };
  const target = withSignIn(
    { ...connection, headers: {}, era: "auto" },
    manager,
  );
  const gateway = createGateway({
    connections: () => [target],
    box,
    version: "0.0.0-test",
    log,
    fetch: route,
    resolve,
    now,
    ...input.gateway,
  });

  const rig: OAuthRig = {
    clock,
    auth,
    server,
    connection,
    target,
    manager,
    store,
    box,
    database,
    gateway,
    events,
    lapsed,
    hosts,
    outbound,
    sent,
    idp,
    organization,
    organizationEnded,
    async setUpOrganization(secret = true) {
      await organization.configure({
        issuer: idp.issuer,
        clientId: IDP_CLIENT.id,
        ...(secret ? { clientSecret: IDP_CLIENT.secret } : {}),
      });
    },
    async signInOrganization() {
      if (!organization.configured()) await rig.setUpOrganization();
      const started = await organization.begin(REDIRECT_URI);
      const query = await rig.visit(new URL(started.authorizationUrl));
      const done = await organization.finish(query);
      if (done === null)
        throw new Error("the organization sign-in did not finish");
    },
    useOwnClient(issuer = auth.issuer) {
      store.saveClient(connection.id, issuer, "preregistered", {
        client_id: AS_CLIENT.id,
        client_secret: AS_CLIENT.secret,
      });
    },
    async begin(request = {}) {
      const started = await manager.begin(connection, {
        redirectUri: REDIRECT_URI,
        clientDocumentUrl:
          request.document === true ? CLIENT_DOCUMENT_URL : null,
        ...(request.client === undefined ? {} : { client: request.client }),
        ...(request.authorizationServer === undefined
          ? {}
          : { authorizationServer: request.authorizationServer }),
        ...(request.chooseAgain === true ? { chooseAgain: true } : {}),
      });
      return new URL(started.authorizationUrl);
    },
    async visit(authorizationUrl) {
      const response = await route(authorizationUrl, { redirect: "manual" });
      const location = response.headers.get("location");
      if (location === null) {
        throw new Error(
          `the authorization server did not send the browser back (HTTP ${response.status})`,
        );
      }
      if (!location.startsWith(`${REDIRECT_URI}?`))
        throw new Error(`the browser was sent to ${location}`);
      return new URL(location).searchParams;
    },
    finish: (query) =>
      manager.finish(query, (id) => (id === connection.id ? connection : null)),
    async signIn() {
      await rig.finish(await rig.visit(await rig.begin()));
      await gateway.forget(connection.id);
    },
    async echo(text) {
      const result = await gateway.callTool({
        name: "notes__echo",
        arguments: { text },
        principal: ANONYMOUS,
        signal: new AbortController().signal,
      });
      const [block] = result.content;
      return block?.type === "text" ? block.text : JSON.stringify(result);
    },
    async close() {
      await gateway.close();
      await upstream.close();
      await host.harness.lifecycle.dispose();
    },
  };
  return rig;
}
