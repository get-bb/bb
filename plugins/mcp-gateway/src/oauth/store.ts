import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecretBox } from "../secrets.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const OAUTH_MIGRATIONS = [
  `CREATE TABLE oauth_clients (
    connection_id TEXT NOT NULL,
    issuer TEXT NOT NULL,
    source TEXT NOT NULL,
    sealed TEXT NOT NULL,
    set_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, issuer)
  ) STRICT`,
  `CREATE TABLE oauth_tokens (
    connection_id TEXT NOT NULL,
    issuer TEXT NOT NULL,
    sealed TEXT NOT NULL,
    scope TEXT,
    expires_at INTEGER,
    renews INTEGER NOT NULL,
    signed_in_at INTEGER NOT NULL,
    set_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, issuer)
  ) STRICT`,
  `CREATE TABLE oauth_pending (
    state_hash TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL,
    issuer TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    sealed TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT`,
];

export const MACHINE_MIGRATIONS = [
  `CREATE TABLE oauth_machine (
    connection_id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    issuer TEXT,
    sealed TEXT NOT NULL,
    set_at INTEGER NOT NULL
  ) STRICT`,
];

export const CHOICE_MIGRATIONS = [
  `CREATE TABLE oauth_choice (
    connection_id TEXT PRIMARY KEY,
    authorization_server TEXT NOT NULL,
    listed INTEGER NOT NULL,
    set_at INTEGER NOT NULL
  ) STRICT`,
];

export const IDP_MIGRATIONS = [
  `CREATE TABLE oauth_idp (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    issuer TEXT NOT NULL,
    client_id TEXT NOT NULL,
    sealed TEXT NOT NULL,
    session TEXT,
    subject TEXT,
    email TEXT,
    signed_in_at INTEGER,
    ended_at INTEGER,
    set_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE oauth_idp_pending (
    state_hash TEXT PRIMARY KEY,
    sealed TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE oauth_enterprise (
    connection_id TEXT PRIMARY KEY,
    use INTEGER NOT NULL,
    set_at INTEGER NOT NULL
  ) STRICT`,
];

export const idpMetadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  scopes_supported: z.array(z.string()).optional(),
  grant_types_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});
export type IdpMetadata = z.infer<typeof idpMetadataSchema>;

const idpConfigSchema = z.object({
  clientSecret: z.string().optional(),
  metadata: idpMetadataSchema,
});
export type IdpConfig = z.infer<typeof idpConfigSchema>;

const idpSessionSchema = z.object({
  refreshToken: z.string().optional(),
  idToken: z.string(),
  idTokenExpiresAt: z.number(),
});
export type IdpSession = z.infer<typeof idpSessionSchema>;

const idpPendingSchema = z.object({
  codeVerifier: z.string().min(1),
  nonce: z.string().min(1),
  redirectUri: z.string(),
  issuer: z.string(),
  clientId: z.string(),
});
export type IdpPending = z.infer<typeof idpPendingSchema>;

const idpRowSchema = z.object({
  issuer: z.string(),
  client_id: z.string(),
  sealed: z.string(),
  session: z.string().nullable(),
  subject: z.string().nullable(),
  email: z.string().nullable(),
  signed_in_at: z.number().nullable(),
  ended_at: z.number().nullable(),
  set_at: z.number(),
});

export interface IdpSummary {
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  signedIn: boolean;
  subject: string | null;
  email: string | null;
  signedInAt: number | null;
  endedAt: number | null;
  setAt: number;
}

export interface StoredIdp extends IdpSummary {
  config: IdpConfig;
  session: IdpSession | null;
}

export interface ServerChoiceRow {
  authorizationServer: string;
  listed: number;
  setAt: number;
}

const choiceRowSchema = z.object({
  connection_id: z.string(),
  authorization_server: z.string(),
  listed: z.number(),
  set_at: z.number(),
});

export const machineKindSchema = z.enum(["secret", "key"]);
export type MachineKind = z.infer<typeof machineKindSchema>;

export interface MachineSummary {
  clientId: string;
  kind: MachineKind;
  issuer: string | null;
  setAt: number;
}

export interface MachineCredentials extends MachineSummary {
  secret: string;
}

const machineRowSchema = z.object({
  connection_id: z.string(),
  client_id: z.string(),
  kind: machineKindSchema,
  issuer: z.string().nullable(),
  sealed: z.string(),
  set_at: z.number(),
});

export const clientSourceSchema = z.enum([
  "preregistered",
  "document",
  "registered",
]);
export type ClientSource = z.infer<typeof clientSourceSchema>;

export const clientSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().optional(),
  client_secret_expires_at: z.number().optional(),
  token_endpoint_auth_method: z.string().optional(),
  redirect_uri: z.string().optional(),
});
export type StoredClient = z.infer<typeof clientSchema>;

export const serverMetadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  response_types_supported: z.array(z.string()),
  registration_endpoint: z.string().optional(),
  revocation_endpoint: z.string().optional(),
  scopes_supported: z.array(z.string()).optional(),
  grant_types_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_signing_alg_values_supported: z
    .array(z.string())
    .optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  authorization_grant_profiles_supported: z.array(z.string()).optional(),
});
export type ServerMetadata = z.infer<typeof serverMetadataSchema>;

const grantSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.string(),
  refreshToken: z.string().optional(),
  serverUrl: z.string(),
  resource: z.string(),
  requestedScope: z.string().optional(),
  metadata: serverMetadataSchema,
});
export type Grant = z.infer<typeof grantSchema>;

const pendingSchema = z.object({
  codeVerifier: z.string().min(1),
  serverUrl: z.string(),
  resource: z.string(),
  requestedScope: z.string().optional(),
  metadata: serverMetadataSchema,
  client: clientSchema,
  clientSource: clientSourceSchema,
  authorizationServer: z.string().optional(),
  listed: z.number().optional(),
});
export type PendingSecrets = z.infer<typeof pendingSchema>;

const clientRowSchema = z.object({
  issuer: z.string(),
  source: clientSourceSchema,
  sealed: z.string(),
});

const tokenRowSchema = z.object({
  connection_id: z.string(),
  issuer: z.string(),
  sealed: z.string(),
  scope: z.string().nullable(),
  expires_at: z.number().nullable(),
  renews: z.number(),
  signed_in_at: z.number(),
  set_at: z.number(),
});

const pendingRowSchema = z.object({
  state_hash: z.string(),
  connection_id: z.string(),
  issuer: z.string(),
  redirect_uri: z.string(),
  sealed: z.string(),
  expires_at: z.number(),
});

export interface SignInSummary {
  issuer: string;
  scope: string | null;
  expiresAt: number | null;
  renews: boolean;
  signedInAt: number;
}

export interface StoredGrant extends SignInSummary {
  grant: Grant;
}

export interface PendingSignIn {
  connectionId: string;
  issuer: string;
  redirectUri: string;
  secrets: PendingSecrets;
}

export interface OAuthStore {
  client(
    connectionId: string,
    issuer: string,
  ): { source: ClientSource; client: StoredClient } | null;
  preregisteredIssuers(connectionId: string): string[];
  saveClient(
    connectionId: string,
    issuer: string,
    source: ClientSource,
    client: StoredClient,
  ): void;
  dropClient(connectionId: string, issuer: string): void;

  grant(connectionId: string): StoredGrant | null;
  summaries(): Map<string, SignInSummary>;
  saveGrant(
    connectionId: string,
    issuer: string,
    grant: Grant,
    facts: { scope: string | null; expiresAt: number | null; fresh: boolean },
  ): void;
  dropGrants(connectionId: string): void;

  savePending(state: string, pending: PendingSignIn, expiresAt: number): void;
  takePending(state: string): PendingSignIn | null;
  dropPending(connectionId: string): void;

  machine(connectionId: string): MachineCredentials | null;
  machineSummaries(): Map<string, MachineSummary>;
  saveMachine(
    connectionId: string,
    credentials: { clientId: string; kind: MachineKind; secret: string },
  ): void;
  bindMachine(connectionId: string, issuer: string): void;
  dropMachine(connectionId: string): void;

  choice(connectionId: string): ServerChoiceRow | null;
  choices(): Map<string, ServerChoiceRow>;
  saveChoice(
    connectionId: string,
    authorizationServer: string,
    listed: number,
  ): void;
  dropChoice(connectionId: string): void;

  idp(): StoredIdp | null;
  saveIdp(input: { issuer: string; clientId: string; config: IdpConfig }): void;
  saveIdpSession(
    session: IdpSession,
    facts: { subject?: string; email?: string | null; fresh: boolean },
  ): void;
  endIdpSession(): void;
  dropIdpSession(): void;
  dropIdp(): void;
  saveIdpPending(state: string, pending: IdpPending, expiresAt: number): void;
  takeIdpPending(state: string): IdpPending | null;

  enterprise(connectionId: string): boolean | null;
  enterprises(): Map<string, boolean>;
  saveEnterprise(connectionId: string, use: boolean): void;
  dropEnterprise(connectionId: string): void;

  forget(connectionId: string): void;
}

export function hashState(state: string): string {
  return createHash("sha256").update(state, "utf8").digest("base64url");
}

export function createOAuthStore(
  db: Database,
  box: SecretBox,
  now: () => number = Date.now,
): OAuthStore {
  const purpose = (kind: string, connectionId: string, issuer: string) =>
    `oauth-${kind}:${connectionId}:${issuer}`;
  const open = <T>(
    schema: z.ZodType<T>,
    sealed: string,
    aad: string,
  ): T | null => {
    const opened = box.open(sealed, aad);
    if (opened === null) return null;
    const parsed = schema.safeParse(JSON.parse(opened));
    return parsed.success ? parsed.data : null;
  };
  const toSummary = (row: z.infer<typeof tokenRowSchema>): SignInSummary => ({
    issuer: row.issuer,
    scope: row.scope,
    expiresAt: row.expires_at,
    renews: row.renews === 1,
    signedInAt: row.signed_in_at,
  });

  return {
    client(connectionId, issuer) {
      const raw: unknown = db
        .prepare(
          "SELECT issuer, source, sealed FROM oauth_clients WHERE connection_id = ? AND issuer = ?",
        )
        .get(connectionId, issuer);
      if (raw === undefined) return null;
      const row = clientRowSchema.parse(raw);
      const client = open(
        clientSchema,
        row.sealed,
        purpose("client", connectionId, issuer),
      );
      return client === null ? null : { source: row.source, client };
    },
    preregisteredIssuers: (connectionId) =>
      z
        .array(z.object({ issuer: z.string() }))
        .parse(
          db
            .prepare(
              "SELECT issuer FROM oauth_clients WHERE connection_id = ? AND source = 'preregistered'",
            )
            .all(connectionId),
        )
        .map((row) => row.issuer),
    saveClient(connectionId, issuer, source, client) {
      db.prepare(
        `INSERT INTO oauth_clients (connection_id, issuer, source, sealed, set_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (connection_id, issuer) DO UPDATE SET source = excluded.source, sealed = excluded.sealed, set_at = excluded.set_at`,
      ).run(
        connectionId,
        issuer,
        source,
        box.seal(
          JSON.stringify(clientSchema.parse(client)),
          purpose("client", connectionId, issuer),
        ),
        now(),
      );
    },
    dropClient(connectionId, issuer) {
      db.prepare(
        "DELETE FROM oauth_clients WHERE connection_id = ? AND issuer = ?",
      ).run(connectionId, issuer);
    },

    grant(connectionId) {
      const raw: unknown = db
        .prepare(
          "SELECT * FROM oauth_tokens WHERE connection_id = ? ORDER BY set_at DESC, issuer LIMIT 1",
        )
        .get(connectionId);
      if (raw === undefined) return null;
      const row = tokenRowSchema.parse(raw);
      const grant = open(
        grantSchema,
        row.sealed,
        purpose("tokens", connectionId, row.issuer),
      );
      return grant === null ? null : { ...toSummary(row), grant };
    },
    summaries() {
      const rows = z
        .array(tokenRowSchema)
        .parse(
          db
            .prepare("SELECT * FROM oauth_tokens ORDER BY set_at, issuer")
            .all(),
        );
      return new Map(rows.map((row) => [row.connection_id, toSummary(row)]));
    },
    saveGrant(connectionId, issuer, grant, facts) {
      const at = now();
      const sealed = box.seal(
        JSON.stringify(grantSchema.parse(grant)),
        purpose("tokens", connectionId, issuer),
      );
      db.transaction(() => {
        db.prepare(
          "DELETE FROM oauth_tokens WHERE connection_id = ? AND issuer <> ?",
        ).run(connectionId, issuer);
        db.prepare(
          `INSERT INTO oauth_tokens (connection_id, issuer, sealed, scope, expires_at, renews, signed_in_at, set_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (connection_id, issuer) DO UPDATE SET
             sealed = excluded.sealed, scope = excluded.scope, expires_at = excluded.expires_at,
             renews = excluded.renews, set_at = excluded.set_at,
             signed_in_at = CASE WHEN ? = 1 THEN excluded.signed_in_at ELSE oauth_tokens.signed_in_at END`,
        ).run(
          connectionId,
          issuer,
          sealed,
          facts.scope,
          facts.expiresAt,
          grant.refreshToken === undefined ? 0 : 1,
          at,
          at,
          facts.fresh ? 1 : 0,
        );
      })();
    },
    dropGrants(connectionId) {
      db.prepare("DELETE FROM oauth_tokens WHERE connection_id = ?").run(
        connectionId,
      );
    },

    savePending(state, pending, expiresAt) {
      const stateHash = hashState(state);
      db.transaction(() => {
        db.prepare(
          "DELETE FROM oauth_pending WHERE connection_id = ? OR expires_at <= ?",
        ).run(pending.connectionId, now());
        db.prepare(
          `INSERT INTO oauth_pending (state_hash, connection_id, issuer, redirect_uri, sealed, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          stateHash,
          pending.connectionId,
          pending.issuer,
          pending.redirectUri,
          box.seal(
            JSON.stringify(pendingSchema.parse(pending.secrets)),
            purpose(
              `pending:${stateHash}`,
              pending.connectionId,
              pending.issuer,
            ),
          ),
          expiresAt,
        );
      })();
    },
    takePending(state) {
      const stateHash = hashState(state);
      const raw: unknown = db
        .prepare("DELETE FROM oauth_pending WHERE state_hash = ? RETURNING *")
        .get(stateHash);
      if (raw === undefined) return null;
      const row = pendingRowSchema.parse(raw);
      if (row.expires_at <= now()) return null;
      const secrets = open(
        pendingSchema,
        row.sealed,
        purpose(`pending:${stateHash}`, row.connection_id, row.issuer),
      );
      return secrets === null
        ? null
        : {
            connectionId: row.connection_id,
            issuer: row.issuer,
            redirectUri: row.redirect_uri,
            secrets,
          };
    },
    dropPending(connectionId) {
      db.prepare("DELETE FROM oauth_pending WHERE connection_id = ?").run(
        connectionId,
      );
    },

    machine(connectionId) {
      const raw: unknown = db
        .prepare("SELECT * FROM oauth_machine WHERE connection_id = ?")
        .get(connectionId);
      if (raw === undefined) return null;
      const row = machineRowSchema.parse(raw);
      const secret = box.open(
        row.sealed,
        purpose(`machine-${row.kind}`, connectionId, row.client_id),
      );
      return secret === null
        ? null
        : {
            clientId: row.client_id,
            kind: row.kind,
            issuer: row.issuer,
            setAt: row.set_at,
            secret,
          };
    },
    machineSummaries() {
      const rows = z
        .array(machineRowSchema)
        .parse(db.prepare("SELECT * FROM oauth_machine").all());
      return new Map(
        rows.map((row) => [
          row.connection_id,
          {
            clientId: row.client_id,
            kind: row.kind,
            issuer: row.issuer,
            setAt: row.set_at,
          },
        ]),
      );
    },
    saveMachine(connectionId, credentials) {
      db.prepare(
        `INSERT INTO oauth_machine (connection_id, client_id, kind, issuer, sealed, set_at) VALUES (?, ?, ?, NULL, ?, ?)
         ON CONFLICT (connection_id) DO UPDATE SET client_id = excluded.client_id, kind = excluded.kind,
           issuer = NULL, sealed = excluded.sealed, set_at = excluded.set_at`,
      ).run(
        connectionId,
        credentials.clientId,
        credentials.kind,
        box.seal(
          credentials.secret,
          purpose(
            `machine-${credentials.kind}`,
            connectionId,
            credentials.clientId,
          ),
        ),
        now(),
      );
    },
    bindMachine(connectionId, issuer) {
      db.prepare(
        "UPDATE oauth_machine SET issuer = ? WHERE connection_id = ? AND issuer IS NULL",
      ).run(issuer, connectionId);
    },
    dropMachine(connectionId) {
      db.prepare("DELETE FROM oauth_machine WHERE connection_id = ?").run(
        connectionId,
      );
    },

    choice(connectionId) {
      const raw: unknown = db
        .prepare("SELECT * FROM oauth_choice WHERE connection_id = ?")
        .get(connectionId);
      if (raw === undefined) return null;
      const row = choiceRowSchema.parse(raw);
      return {
        authorizationServer: row.authorization_server,
        listed: row.listed,
        setAt: row.set_at,
      };
    },
    choices() {
      const rows = z
        .array(choiceRowSchema)
        .parse(db.prepare("SELECT * FROM oauth_choice").all());
      return new Map(
        rows.map((row) => [
          row.connection_id,
          {
            authorizationServer: row.authorization_server,
            listed: row.listed,
            setAt: row.set_at,
          },
        ]),
      );
    },
    saveChoice(connectionId, authorizationServer, listed) {
      db.prepare(
        `INSERT INTO oauth_choice (connection_id, authorization_server, listed, set_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (connection_id) DO UPDATE SET authorization_server = excluded.authorization_server,
           listed = excluded.listed, set_at = excluded.set_at`,
      ).run(connectionId, authorizationServer, listed, now());
    },
    dropChoice(connectionId) {
      db.prepare("DELETE FROM oauth_choice WHERE connection_id = ?").run(
        connectionId,
      );
    },

    idp() {
      const raw: unknown = db
        .prepare("SELECT * FROM oauth_idp WHERE id = 1")
        .get();
      if (raw === undefined) return null;
      const row = idpRowSchema.parse(raw);
      const config = open(
        idpConfigSchema,
        row.sealed,
        purpose("idp-config", row.issuer, row.client_id),
      );
      if (config === null) return null;
      const session =
        row.session === null
          ? null
          : open(
              idpSessionSchema,
              row.session,
              purpose("idp-session", row.issuer, row.client_id),
            );
      return {
        issuer: row.issuer,
        clientId: row.client_id,
        hasSecret: config.clientSecret !== undefined,
        signedIn: session !== null && row.ended_at === null,
        subject: row.subject,
        email: row.email,
        signedInAt: row.signed_in_at,
        endedAt: row.ended_at,
        setAt: row.set_at,
        config,
        session,
      };
    },
    saveIdp({ issuer, clientId, config }) {
      db.transaction(() => {
        db.prepare("DELETE FROM oauth_idp_pending").run();
        db.prepare(
          `INSERT INTO oauth_idp (id, issuer, client_id, sealed, session, subject, email, signed_in_at, ended_at, set_at)
           VALUES (1, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)
           ON CONFLICT (id) DO UPDATE SET issuer = excluded.issuer, client_id = excluded.client_id,
             sealed = excluded.sealed, session = NULL, subject = NULL, email = NULL,
             signed_in_at = NULL, ended_at = NULL, set_at = excluded.set_at`,
        ).run(
          issuer,
          clientId,
          box.seal(
            JSON.stringify(idpConfigSchema.parse(config)),
            purpose("idp-config", issuer, clientId),
          ),
          now(),
        );
      })();
    },
    saveIdpSession(session, facts) {
      const raw: unknown = db
        .prepare("SELECT issuer, client_id FROM oauth_idp WHERE id = 1")
        .get();
      if (raw === undefined) return;
      const row = z
        .object({ issuer: z.string(), client_id: z.string() })
        .parse(raw);
      const at = now();
      db.prepare(
        `UPDATE oauth_idp SET session = ?, ended_at = NULL,
           subject = COALESCE(?, subject), email = CASE WHEN ? = 1 THEN ? ELSE email END,
           signed_in_at = CASE WHEN ? = 1 THEN ? ELSE signed_in_at END WHERE id = 1`,
      ).run(
        box.seal(
          JSON.stringify(idpSessionSchema.parse(session)),
          purpose("idp-session", row.issuer, row.client_id),
        ),
        facts.subject ?? null,
        facts.email === undefined ? 0 : 1,
        facts.email ?? null,
        facts.fresh ? 1 : 0,
        at,
      );
    },
    endIdpSession() {
      db.prepare(
        "UPDATE oauth_idp SET session = NULL, ended_at = ? WHERE id = 1",
      ).run(now());
    },
    dropIdpSession() {
      db.transaction(() => {
        db.prepare("DELETE FROM oauth_idp_pending").run();
        db.prepare(
          "UPDATE oauth_idp SET session = NULL, subject = NULL, email = NULL, signed_in_at = NULL, ended_at = NULL WHERE id = 1",
        ).run();
      })();
    },
    dropIdp() {
      db.transaction(() => {
        db.prepare("DELETE FROM oauth_idp_pending").run();
        db.prepare("DELETE FROM oauth_idp").run();
      })();
    },
    saveIdpPending(state, pending, expiresAt) {
      const stateHash = hashState(state);
      db.transaction(() => {
        db.prepare("DELETE FROM oauth_idp_pending WHERE expires_at <= ?").run(
          now(),
        );
        db.prepare(
          "INSERT INTO oauth_idp_pending (state_hash, sealed, expires_at) VALUES (?, ?, ?)",
        ).run(
          stateHash,
          box.seal(
            JSON.stringify(idpPendingSchema.parse(pending)),
            `oauth-idp-pending:${stateHash}`,
          ),
          expiresAt,
        );
      })();
    },
    takeIdpPending(state) {
      const stateHash = hashState(state);
      const raw: unknown = db
        .prepare(
          "DELETE FROM oauth_idp_pending WHERE state_hash = ? RETURNING *",
        )
        .get(stateHash);
      if (raw === undefined) return null;
      const row = z
        .object({ sealed: z.string(), expires_at: z.number() })
        .parse(raw);
      if (row.expires_at <= now()) return null;
      return open(
        idpPendingSchema,
        row.sealed,
        `oauth-idp-pending:${stateHash}`,
      );
    },

    enterprise(connectionId) {
      const raw: unknown = db
        .prepare("SELECT use FROM oauth_enterprise WHERE connection_id = ?")
        .get(connectionId);
      return raw === undefined
        ? null
        : z.object({ use: z.number() }).parse(raw).use === 1;
    },
    enterprises() {
      const rows = z
        .array(z.object({ connection_id: z.string(), use: z.number() }))
        .parse(
          db.prepare("SELECT connection_id, use FROM oauth_enterprise").all(),
        );
      return new Map(rows.map((row) => [row.connection_id, row.use === 1]));
    },
    saveEnterprise(connectionId, use) {
      db.prepare(
        `INSERT INTO oauth_enterprise (connection_id, use, set_at) VALUES (?, ?, ?)
         ON CONFLICT (connection_id) DO UPDATE SET use = excluded.use, set_at = excluded.set_at`,
      ).run(connectionId, use ? 1 : 0, now());
    },
    dropEnterprise(connectionId) {
      db.prepare("DELETE FROM oauth_enterprise WHERE connection_id = ?").run(
        connectionId,
      );
    },

    forget(connectionId) {
      db.transaction(() => {
        for (const table of [
          "oauth_clients",
          "oauth_tokens",
          "oauth_pending",
          "oauth_machine",
          "oauth_choice",
          "oauth_enterprise",
        ]) {
          db.prepare(`DELETE FROM ${table} WHERE connection_id = ?`).run(
            connectionId,
          );
        }
      })();
    },
  };
}
