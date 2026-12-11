import { z } from "zod";
import { managementSchema } from "./thread-policy.js";
import { isOn, overrideSchema } from "./access.js";
import type { AccessStore, Override, Scope } from "./access.js";
import {
  ConnectionError,
  connectionSchema as storedConnectionSchema,
  connectionUpdateSchema,
  envValuesSchema,
  newCommandConnectionSchema,
  newConnectionSchema,
} from "./connections.js";
import type {
  Connection as StoredConnection,
  ConnectionOrigin,
  ConnectionStore,
  ResolvedConnection,
} from "./connections.js";
import type { Gateway, ProbeResult } from "./engine/gateway.js";
import type { UpstreamTarget } from "./engine/upstream.js";
import { secretValueSchema } from "./cards.js";
import { heldKindSchema } from "./tool-review.js";
import type { ReviewDecision, ReviewPick, ToolReview } from "./tool-review.js";
import type { OAuthManager } from "./oauth/manager.js";
import { launchDigest } from "./stdio/contract.js";
import type {
  LaunchReview,
  LaunchService,
  ReviewInput,
} from "./stdio/launch.js";
import {
  commandLine,
  absolutePathSchema,
  argumentSchema,
  commandNameSchema,
  envNameSchema,
  MAX_ARGS,
  MAX_ENV,
  normalizeSpec,
} from "./stdio/spec.js";

export const signInSummarySchema = z.strictObject({
  issuer: z.string(),
  scope: z.string().nullable(),
  expiresAt: z.number().nullable(),
  renews: z.boolean(),
  signedInAt: z.number(),
  needsMoreAccess: z.boolean(),
  organization: z.boolean(),
});
export const launchStateSchema = z.strictObject({
  digest: z.string(),
  approved: z.boolean(),
  approvedBy: z.string().nullable(),
  approvedAt: z.number().nullable(),
  missingValues: z.array(z.string()),
  running: z.number(),
  startedAt: z.number().nullable(),
  lastExit: z
    .strictObject({
      code: z.number().nullable(),
      signal: z.string().nullable(),
      error: z.string().nullable(),
      at: z.number(),
    })
    .nullable(),
  retryAt: z.number().nullable(),
});
export type LaunchStateView = z.infer<typeof launchStateSchema>;

export const connectionSchema = storedConnectionSchema.extend({
  launch: launchStateSchema.nullable(),
  signIn: signInSummarySchema.nullable(),
  needsSignIn: z.boolean(),
  signInEndedAt: z.number().nullable(),
  machine: z
    .strictObject({
      clientId: z.string(),
      kind: z.enum(["secret", "key"]),
      issuer: z.string().nullable(),
      setAt: z.number(),
      refusedAt: z.number().nullable(),
      hasToken: z.boolean(),
    })
    .nullable(),
  authorizationServer: z
    .strictObject({
      authorizationServer: z.string(),
      label: z.string(),
      listed: z.number(),
    })
    .nullable(),
  organization: z
    .strictObject({ use: z.boolean(), label: z.string() })
    .nullable(),
  projects: z.array(
    z.strictObject({ projectId: z.string(), enabled: z.boolean() }),
  ),
});
export type Connection = z.infer<typeof connectionSchema>;

export const probeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    era: z.enum(["modern", "legacy"]),
    protocolVersion: z.string(),
    serverName: z.string(),
    serverVersion: z.string(),
    toolCount: z.number(),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(["needs_sign_in", "needs_approval", "unreachable"]),
    error: z.string(),
  }),
]);
export type ConnectionProbe = z.infer<typeof probeResultSchema>;

export const toolSummarySchema = z.strictObject({
  name: z.string(),
  tool: z.string(),
  connection: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
});
export type ToolSummary = z.infer<typeof toolSummarySchema>;

const definitionSchema = z.record(z.string(), z.unknown());

export const toolChangeSchema = z.strictObject({
  connection: z.string(),
  tool: z.string(),
  kind: heldKindSchema,
  digest: z.string(),
  before: definitionSchema.nullable(),
  beforeSize: z.number().nullable(),
  after: definitionSchema.nullable(),
  size: z.number(),
  firstSeenAt: z.number(),
  keptHidden: z.boolean(),
  enabled: z.boolean(),
});
export type ToolChangeView = z.infer<typeof toolChangeSchema>;

export const waitingToolsSchema = z.strictObject({
  connection: z.string(),
  name: z.string(),
  tools: z.array(z.string()),
});
export type WaitingTools = z.infer<typeof waitingToolsSchema>;

export const toolListSchema = z.strictObject({
  tools: z.array(toolSummarySchema),
  failed: z.array(
    z.strictObject({ connection: z.string(), error: z.string() }),
  ),
  changes: z.array(toolChangeSchema).optional(),
  waiting: z.array(waitingToolsSchema).optional(),
});

export const toolReviewSummarySchema = z.record(
  z.string(),
  z.strictObject({ reviewing: z.boolean(), pending: z.number() }),
);
export type ToolReviewSummary = z.infer<typeof toolReviewSummarySchema>;

export const reviewPickSchema = z.strictObject({
  tool: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
});
export const reviewToolsInputSchema = z.strictObject({
  connection: z.string(),
  decision: z.enum(["approve", "keep-hidden"]),
  tools: z.array(reviewPickSchema).max(500).nullable(),
});
export const setToolReviewInputSchema = z.strictObject({
  connection: z.string(),
  reviewing: z.boolean(),
});

export const addConnectionInputSchema = newConnectionSchema;
export const reviewCommandInputSchema = z.strictObject({
  hostId: z.string().min(1),
  command: commandNameSchema,
  args: z.array(argumentSchema).max(MAX_ARGS).default([]),
  cwd: absolutePathSchema.nullable().default(null),
  env: z.array(envNameSchema).max(MAX_ENV).default([]),
});
export const commandReviewSchema = z.strictObject({
  spec: storedConnectionSchema.shape.command.unwrap(),
  digest: z.string(),
  machine: z.string(),
  commandLine: z.string(),
  warnings: z.array(z.string()),
});
export const addCommandInputSchema = z.strictObject({
  connection: newCommandConnectionSchema,
  approveDigest: z.string().nullable().default(null),
});
export const approveLaunchInputSchema = z.strictObject({
  connection: z.string(),
  digest: z.string(),
});
export const setEnvValuesInputSchema = z.strictObject({
  connection: z.string(),
  values: envValuesSchema,
});
export const updateConnectionInputSchema = z.strictObject({
  connection: z.string(),
  update: connectionUpdateSchema,
});
export const connectionReferenceSchema = z.strictObject({
  connection: z.string(),
});

export const projectSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});
export type ProjectSummary = z.infer<typeof projectSchema>;

export const accessEntrySchema = z.strictObject({
  connection: z.string(),
  id: z.string(),
  name: z.string(),
  url: z.string(),
  command: z.string().nullable(),
  homeProjectId: z.string().nullable(),
  enabled: z.boolean(),
  override: overrideSchema,
  on: z.boolean(),
  signedIn: z.boolean(),
  needsSignIn: z.boolean(),
  credentialsRefused: z.boolean(),
  machineNoToken: z.boolean(),
});
export type AccessEntry = z.infer<typeof accessEntrySchema>;

export const projectAccessInputSchema = z.strictObject({
  projectId: z.string().min(1),
});
export const threadAccessInputSchema = z.strictObject({
  threadId: z.string().min(1),
});
export const setProjectAccessInputSchema = z.strictObject({
  projectId: z.string().min(1),
  connection: z.string(),
  override: overrideSchema,
});
export const setThreadAccessInputSchema = z.strictObject({
  threadId: z.string().min(1),
  connection: z.string(),
  override: overrideSchema,
});
export const setManagementInputSchema = z.strictObject({
  threadId: z.string().min(1),
  management: managementSchema,
});
export const askFirstSchema = z.strictObject({
  connection: z.boolean(),
  tools: z.array(z.string()),
});
export const setAskFirstInputSchema = z.strictObject({
  connection: z.string(),
  tool: z.string().min(1).nullable(),
  on: z.boolean(),
});
export const setToolInputSchema = z.strictObject({
  connection: z.string(),
  tool: z.string().min(1),
  enabled: z.boolean(),
});

export const setHeaderValuesInputSchema = z.strictObject({
  connection: z.string(),
  values: z.record(z.string(), secretValueSchema),
});

export function keyHeaderValue(name: string, value: string): string {
  return name.toLowerCase() === "authorization" && !/\s/u.test(value)
    ? `Bearer ${value}`
    : value;
}

export function toTarget(connection: ResolvedConnection): UpstreamTarget {
  if (connection.command !== null) {
    throw new ConnectionError(
      "invalid",
      `${connection.name} runs a command; bb reaches it through its machine`,
    );
  }
  return {
    id: connection.id,
    slug: connection.slug,
    name: connection.name,
    url: connection.url,
    headers: connection.headers,
    era: connection.era,
  };
}

function toProbe(result: ProbeResult): ConnectionProbe {
  return result.ok
    ? {
        ok: true,
        era: result.era,
        protocolVersion: result.protocolVersion,
        serverName: result.server.title ?? result.server.name,
        serverVersion: result.server.version,
        toolCount: result.toolCount,
      }
    : {
        ok: false,
        reason: result.needsSignIn
          ? "needs_sign_in"
          : result.needsApproval
            ? "needs_approval"
            : "unreachable",
        error: result.error,
      };
}

export interface ConnectionAccess {
  target(connection: ResolvedConnection): UpstreamTarget;
  oauth: Pick<
    OAuthManager,
    | "forget"
    | "summaries"
    | "needsSignIn"
    | "machines"
    | "choices"
    | "organizationUse"
  >;
  organization?: { label(): string | null };
  switches: AccessStore;
  launch?: LaunchService;

  review?: ToolReview;

  changed(): void;
  removed?(connectionId: string): void;
}

export interface ApprovalSource {
  approvedBy: string;
}

export interface ConnectionService {
  list(): Connection[];

  visible(scope: Scope): Connection[];
  access(scope: Scope): AccessEntry[];
  setAccess(
    reference: string,
    target: { kind: "project" | "thread"; id: string },
    override: Override,
  ): Connection;
  setTool(reference: string, tool: string, enabled: boolean): Connection;

  get(reference: string): Connection;
  add(
    input: z.input<typeof newConnectionSchema>,
    origin?: ConnectionOrigin,
  ): Promise<{ connection: Connection; probe: ConnectionProbe }>;
  update(
    reference: string,
    update: z.infer<typeof connectionUpdateSchema>,
  ): Promise<Connection>;
  setHeaderValues(
    reference: string,
    values: Record<string, string>,
  ): Promise<Connection>;
  remove(reference: string): Promise<Connection>;
  reviewCommand(
    input: z.input<typeof reviewCommandInputSchema>,
  ): Promise<LaunchReview>;
  addCommand(
    input: z.input<typeof newCommandConnectionSchema>,
    approval: { digest: string; approvedBy: string } | null,
    origin?: ConnectionOrigin,
  ): Promise<{ connection: Connection; probe: ConnectionProbe | null }>;
  approveLaunch(
    reference: string,
    digest: string,
    approvedBy: string,
  ): Promise<{ connection: Connection; probe: ConnectionProbe }>;
  revokeLaunch(reference: string): Promise<Connection>;
  setEnvValues(
    reference: string,
    values: Record<string, string>,
  ): Promise<Connection>;
  logs(reference: string): string[];
  test(reference: string): Promise<ConnectionProbe>;
  tools(
    reference?: string,
    scope?: Scope | null,
  ): Promise<z.infer<typeof toolListSchema>>;
  toolChanges(reference: string): Promise<ToolChangeView[]>;
  reviewTools(
    reference: string,
    decision: ReviewDecision,
    picks: readonly ReviewPick[] | null,
    by: string,
  ): { connection: Connection; tools: string[] };
  reviewing(reference: string): boolean;
  setToolReview(reference: string, on: boolean, by: string): boolean;
  toolReview(): ToolReviewSummary;
}

function signInNeeds(
  needs: ReadonlyMap<string, number | null>,
  connectionId: string,
): { needsSignIn: boolean; signInEndedAt: number | null } {
  return {
    needsSignIn: needs.has(connectionId),
    signInEndedAt: needs.get(connectionId) ?? null,
  };
}

export function createConnectionService(
  store: ConnectionStore,
  gateway: Gateway,
  access: ConnectionAccess,
): ConnectionService {
  const { switches } = access;
  const changesOf = (connection: {
    id: string;
    slug: string;
  }): ToolChangeView[] => {
    const off = switches.disabledTools([connection.id]).get(connection.id);
    return (access.review?.changes(connection.id) ?? []).map((change) => ({
      connection: connection.slug,
      ...change,
      enabled: off?.has(change.tool) !== true,
    }));
  };
  const launchOf = (connection: StoredConnection): Connection["launch"] => {
    if (connection.command === null) return null;
    const missingValues = (() => {
      const resolved = store.resolve(connection.id);
      const env = resolved?.env ?? {};
      return connection.command.env.filter((name) => !Object.hasOwn(env, name));
    })();
    const state = access.launch?.state(connection.id, connection.command);
    return {
      digest: state?.digest ?? launchDigest(connection.command),
      approved: state?.approved ?? false,
      approvedBy: state?.approvedBy ?? null,
      approvedAt: state?.approvedAt ?? null,
      missingValues,
      running: state?.running ?? 0,
      startedAt: state?.startedAt ?? null,
      lastExit: state?.lastExit ?? null,
      retryAt: state?.retryAt ?? null,
    };
  };
  const organizationOf = (
    connection: StoredConnection,
  ): Connection["organization"] => {
    const label = access.organization?.label() ?? null;
    return connection.command !== null || label === null
      ? null
      : { use: access.oauth.organizationUse(connection.id), label };
  };
  const view = (connection: StoredConnection): Connection => ({
    ...connection,
    organization: organizationOf(connection),
    launch: launchOf(connection),
    signIn: access.oauth.summaries().get(connection.id) ?? null,
    ...signInNeeds(access.oauth.needsSignIn(), connection.id),
    machine: access.oauth.machines().get(connection.id) ?? null,
    authorizationServer: access.oauth.choices().get(connection.id) ?? null,
    projects: switches.overrides(connection.id).projects,
  });
  const launchService = (): LaunchService => {
    if (access.launch === undefined) {
      throw new ConnectionError("invalid", "bb cannot run commands here");
    }
    return access.launch;
  };
  const commandOf = (connection: Connection) => {
    if (connection.command === null) {
      throw new ConnectionError(
        "invalid",
        `${connection.name} connects to an address; it runs no command`,
      );
    }
    return connection.command;
  };
  const get = (reference: string): Connection => {
    const connection = store.find(reference);
    if (connection === null) {
      throw new ConnectionError("not_found", `no connection "${reference}"`);
    }
    return view(connection);
  };
  const probe = async (id: string): Promise<ConnectionProbe> => {
    const resolved = store.resolve(id);
    if (resolved === null)
      throw new ConnectionError("not_found", `no connection "${id}"`);
    return toProbe(await gateway.probe(access.target(resolved)));
  };
  const list = (): Connection[] => {
    const signIns = access.oauth.summaries();
    const needs = access.oauth.needsSignIn();
    const machines = access.oauth.machines();
    const chosen = access.oauth.choices();
    return store.list().map((connection) => ({
      ...connection,
      organization: organizationOf(connection),
      launch: launchOf(connection),
      signIn: signIns.get(connection.id) ?? null,
      ...signInNeeds(needs, connection.id),
      machine: machines.get(connection.id) ?? null,
      authorizationServer: chosen.get(connection.id) ?? null,
      projects: switches.overrides(connection.id).projects,
    }));
  };
  return {
    list,
    visible(scope) {
      const on = switches.visible(scope);
      return list().filter((connection) => on.has(connection.id));
    },
    access(scope) {
      const rows = new Map(
        switches.rows(scope).map((row) => [row.connectionId, row]),
      );
      const signIns = access.oauth.summaries();
      const needs = access.oauth.needsSignIn();
      const machines = access.oauth.machines();
      const ordered = store
        .list()
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
            a.slug.localeCompare(b.slug),
        );
      return ordered.flatMap((connection) => {
        const row = rows.get(connection.id);
        if (row === undefined) return [];
        const override = scope.threadId === null ? row.project : row.thread;
        return [
          {
            connection: connection.slug,
            id: connection.id,
            name: connection.name,
            url: connection.url,
            command:
              connection.command === null
                ? null
                : commandLine(connection.command),
            homeProjectId: connection.homeProjectId,
            enabled: connection.enabled,
            override,
            on: isOn(row, scope),
            signedIn: signIns.has(connection.id),
            needsSignIn: needs.has(connection.id),
            credentialsRefused:
              (machines.get(connection.id)?.refusedAt ?? null) !== null,
            machineNoToken:
              machines.get(connection.id) !== undefined &&
              (machines.get(connection.id)?.refusedAt ?? null) === null &&
              machines.get(connection.id)?.hasToken !== true,
          },
        ];
      });
    },
    setAccess(reference, target, override) {
      const connection = get(reference);
      if (switches.set(connection.id, target, override)) access.changed();
      return get(connection.id);
    },
    setTool(reference, tool, enabled) {
      const connection = get(reference);
      if (switches.setTool(connection.id, tool, enabled)) access.changed();
      return get(connection.id);
    },
    get,
    async add(input, origin) {
      const connection = view(store.add(input, origin));
      access.changed();
      return { connection, probe: await probe(connection.id) };
    },
    async update(reference, update) {
      const before = get(reference);
      const connection = store.update(before.id, update);
      if (connection.url !== before.url) access.oauth.forget(connection.id);
      if (
        connection.url !== before.url ||
        JSON.stringify(connection.command) !== JSON.stringify(before.command)
      ) {
        access.review?.rebaseline(connection.id, "address");
      }
      await gateway.forget(connection.id);
      if (connection.command !== null) await access.launch?.stop(connection.id);
      access.changed();
      return view(connection);
    },
    async setHeaderValues(reference, values) {
      const before = get(reference);
      const resolved = store.resolve(before.id);
      if (resolved === null)
        throw new ConnectionError("not_found", `no connection "${reference}"`);
      const replaced = new Set(
        Object.keys(values).map((name) => name.toLowerCase()),
      );
      const headers = Object.fromEntries([
        ...Object.entries(resolved.headers).filter(
          ([name]) => !replaced.has(name.toLowerCase()),
        ),
        ...Object.entries(values).map(([name, value]) => [
          name,
          keyHeaderValue(name, value.trim()),
        ]),
      ]);
      const connection = store.update(before.id, { headers });
      await gateway.forget(connection.id);
      access.changed();
      return view(connection);
    },
    async remove(reference) {
      const connection = get(reference);
      store.remove(connection.id);
      switches.forget(connection.id);
      access.review?.forget(connection.id);
      access.oauth.forget(connection.id);
      access.removed?.(connection.id);
      await gateway.forget(connection.id);
      if (connection.command !== null)
        await access.launch?.revoke(connection.id);
      access.changed();
      return connection;
    },
    reviewCommand: (input) =>
      launchService().review(
        reviewCommandInputSchema.parse(input) satisfies ReviewInput,
      ),
    async addCommand(input, approval, origin) {
      const launch = launchService();
      if (approval !== null) {
        const proposed = normalizeSpec(
          newCommandConnectionSchema.parse(input).command,
        );
        if (launchDigest(proposed) !== approval.digest) {
          throw new ConnectionError(
            "conflict",
            "The command changed since it was shown for approval; look at it again and approve what it runs now",
          );
        }
      }
      const stored = store.addCommand(input, origin);
      const spec = commandOf(view(stored));
      if (approval !== null && approval.digest === launchDigest(spec)) {
        launch.approve(stored.id, {
          hostId: spec.hostId,
          digest: approval.digest,
          approvedBy: approval.approvedBy,
          approvedAt: Date.now(),
        });
      }
      access.changed();
      const connection = view(stored);
      return {
        connection,
        probe:
          connection.launch?.approved === true ? await probe(stored.id) : null,
      };
    },
    async approveLaunch(reference, digest, approvedBy) {
      const launch = launchService();
      const connection = get(reference);
      const spec = commandOf(connection);
      if (launchDigest(spec) !== digest) {
        throw new ConnectionError(
          "conflict",
          `${connection.name} changed since it was shown for approval; look at it again and approve what it runs now`,
        );
      }
      launch.approve(connection.id, {
        hostId: spec.hostId,
        digest,
        approvedBy,
        approvedAt: Date.now(),
      });
      await gateway.forget(connection.id);
      access.changed();
      const result = await probe(connection.id);
      return { connection: get(connection.id), probe: result };
    },
    async revokeLaunch(reference) {
      const connection = get(reference);
      commandOf(connection);
      await gateway.forget(connection.id);
      await launchService().revoke(connection.id);
      access.changed();
      return get(connection.id);
    },
    async setEnvValues(reference, values) {
      const before = get(reference);
      const spec = commandOf(before);
      const unknown = Object.keys(values).filter(
        (name) => !spec.env.includes(name),
      );
      if (unknown.length > 0) {
        throw new ConnectionError(
          "invalid",
          `${unknown.join(", ")} is not one of the environment variables ${before.name} was approved with`,
        );
      }
      const resolved = store.resolve(before.id);
      if (resolved === null)
        throw new ConnectionError("not_found", `no connection "${reference}"`);
      store.update(before.id, { env: { ...resolved.env, ...values } });
      await gateway.forget(before.id);
      await launchService().stop(before.id);
      access.changed();
      return get(before.id);
    },
    logs(reference) {
      const connection = get(reference);
      commandOf(connection);
      return launchService().logs(connection.id);
    },
    test: (reference) => probe(get(reference).id),
    async toolChanges(reference) {
      const connection = get(reference);
      await gateway.listTools(null, {
        includeDisabled: true,
        only: connection.id,
      });
      return changesOf(connection);
    },
    reviewTools(reference, decision, picks, by) {
      const connection = get(reference);
      const tools =
        access.review?.decide(connection.id, decision, picks, by) ?? [];
      if (tools.length > 0) access.changed();
      return { connection: get(connection.id), tools };
    },
    reviewing: (reference) =>
      access.review?.reviewing(get(reference).id) ?? false,
    setToolReview(reference, on, by) {
      const connection = get(reference);
      const changed =
        access.review?.setReviewing(connection.id, on, by) ?? false;
      if (changed) access.changed();
      return changed;
    },
    toolReview() {
      const { review } = access;
      if (review === undefined) return {};
      const ids = store.list().map((connection) => connection.id);
      const held = review.held(ids);
      const off = switches.disabledTools(ids);
      const summary: ToolReviewSummary = {};
      for (const id of ids) {
        const reviewing = review.reviewing(id);
        const tools = held.get(id);
        const pending =
          tools === undefined
            ? 0
            : review
                .changes(id)
                .filter(
                  (change) =>
                    !change.keptHidden &&
                    off.get(id)?.has(change.tool) !== true,
                ).length;
        if (!reviewing || pending > 0) summary[id] = { reviewing, pending };
      }
      return summary;
    },
    async tools(reference, scope = null) {
      const only = reference === undefined ? null : get(reference);
      const { tools, held, failed } = await gateway.listTools(scope, {
        includeDisabled: scope === null,
        includeAppOnly: scope === null,
        ...(only === null ? {} : { only: only.id }),
      });
      const waiting = new Map<string, WaitingTools>();
      for (const entry of held) {
        if (!entry.enabled) continue;
        if (only !== null && entry.connection.id !== only.id) continue;
        const group = waiting.get(entry.connection.id) ?? {
          connection: entry.connection.slug,
          name: entry.connection.name,
          tools: [],
        };
        group.tools.push(entry.tool);
        waiting.set(entry.connection.id, group);
      }
      return {
        ...(scope === null && only !== null
          ? { changes: changesOf(only) }
          : {}),
        ...(waiting.size === 0 ? {} : { waiting: [...waiting.values()] }),
        tools: tools
          .filter((entry) => only === null || entry.connection.id === only.id)
          .map((entry) => ({
            name: entry.name,
            tool: entry.tool.name,
            connection: entry.connection.slug,
            title: entry.tool.title ?? null,
            description: entry.tool.description ?? null,
            inputSchema: entry.tool.inputSchema,
            enabled: entry.enabled,
          })),
        failed: failed
          .filter((entry) => only === null || entry.slug === only.slug)
          .map((entry) => ({ connection: entry.slug, error: entry.error })),
      };
    },
  };
}
