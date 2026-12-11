import { randomBytes } from "node:crypto";
import { experimental_normalizeHostPath as normalizeHostPath } from "@get-bb/plugin-sdk";
import type {
  PluginInteractionCancelReason,
  PluginInteractionDescription,
  PluginUi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ConnectionOverrides, Override } from "./access.js";
import {
  approvalResponseSchema,
  keyPlaceholder,
  secretResponseSchema,
  secretValueSchemaFor,
} from "./cards.js";
import type {
  ApprovalPayload,
  AudiencePicker,
  CardRow,
  ProjectsChoice,
  SecretDisplay,
  SecretPayload,
  ThreadsChoice,
} from "./cards.js";
import type {
  ClientCredentialsInput,
  ClientCredentialsResult,
} from "./oauth/sign-in.js";
import {
  ConnectionError,
  connectionUpdateSchema,
  headersSchema,
  newCommandConnectionSchema,
  newConnectionSchema,
} from "./connections.js";
import type { EraPreference } from "./connections.js";
import type { FoundServer, ImportService } from "./import/contract.js";
import { credentialWarnings, digestOf, maskAddress } from "./proposal.js";
import { launchDigest } from "./stdio/contract.js";
import { LaunchRefusedError } from "./stdio/launch.js";
import { commandLine, launchWarnings } from "./stdio/spec.js";
import type { LaunchSpec } from "./stdio/spec.js";
import { DEFAULT_MANAGEMENT, type Management } from "./thread-policy.js";
import { APPROVAL_RENDERER_ID, SECRET_RENDERER_ID } from "./renderer-ids.js";
import type { SignInPrompt } from "./sign-in-card.js";
import type {
  Connection,
  ConnectionProbe,
  ConnectionService,
} from "./service.js";
import { keyHeaderValue } from "./service.js";
import type { MachineSetupState } from "./settings-text.js";
import type { ReviewDecision } from "./tool-review.js";

export type { SignInPrompt };

export const secretSpecSchema = z.strictObject({
  kind: z.literal("header"),
  name: z.string().min(1).max(128),
  description: z.string().trim().min(1).max(200),
});
export type SecretSpec = z.infer<typeof secretSpecSchema>;

export type ClientCredentialsKind = "secret" | "private_key";

export interface ManageContext {
  threadId: string;
  projectId: string;
  signal: AbortSignal;
  via: "tool" | "cli";
}

export type ManageStatus =
  | "applied"
  | "unchanged"
  | "found"
  | "declined"
  | "refused";

export interface ManageOutcome {
  status: ManageStatus;
  message: string;
  details?: Record<string, unknown>;
}

export interface CommandRequest {
  machine?: string;
  command: string;
  args?: string[];
  cwd?: string | null;
  env?: string[];
}

export interface AddRequest {
  name: string;
  url?: string;
  command?: CommandRequest;
  slug?: string;
  secrets?: SecretSpec[];
  clientCredentials?: ClientCredentialsKind;
  home?: "project" | "global";
  threads?: "every" | "thread";
  enabled?: boolean;
  era?: EraPreference;
  reason?: string | null;
}

export interface ImportRequest {
  from?: string;
  machine?: string;
  projectPath?: string;
  names?: string[];
  all?: boolean;
  place?: { hostId: string; projectPath: string | null };
  home?: "project" | "global";
  threads?: "every" | "thread";
  enabled?: boolean;
  reason?: string | null;
}

export interface UpdateRequest {
  connection: string;
  reason?: string | null;
  command?: CommandRequest;
  name?: string;
  url?: string;
  era?: EraPreference;
  enabled?: boolean;
  homeProjectId?: string | null;
  secrets?: SecretSpec[];
  clientCredentials?: ClientCredentialsKind;
  clearHeaders?: boolean;
  thread?: { threadId: string; override: Override };
  project?: { projectId: string; override: Override };
  toolsOn?: string[];
  toolsOff?: string[];
  reviewToolChanges?: boolean;
}

export interface ReviewToolsRequest {
  connection: string;
  decision: ReviewDecision;
  tools: string[] | null;
  reason?: string | null;
}

export interface ManageDependencies {
  service: ConnectionService;
  ui: Pick<PluginUi, "requestInput">;
  overridesOf(connectionId: string): ConnectionOverrides;
  disabledTools(connectionId: string): ReadonlySet<string>;
  projectName(projectId: string): Promise<string | null>;
  threadPlace(
    threadId: string,
  ): Promise<{ hostId: string | null; projectPath: string | null }>;
  imports: ImportService | null;
  importMachines?: () => Promise<{ machines: { id: string; name: string }[] }>;
  signInPrompt: SignInPrompt | null;
  clientCredentials?: (
    input: ClientCredentialsInput,
  ) => Promise<ClientCredentialsResult>;
  machineName?: (hostId: string) => Promise<string | null>;
  management?(threadId: string): Management;
  approvalTimeoutMs?: number;
  secretTimeoutMs?: number;
}

export interface Manage {
  add(context: ManageContext, request: AddRequest): Promise<ManageOutcome>;
  importConnections(
    context: ManageContext,
    request: ImportRequest,
  ): Promise<ManageOutcome>;
  update(
    context: ManageContext,
    request: UpdateRequest,
  ): Promise<ManageOutcome>;
  remove(
    context: ManageContext,
    request: { connection: string; reason?: string | null },
  ): Promise<ManageOutcome>;
  signIn(
    context: ManageContext,
    request: { connection: string; reason?: string | null },
  ): Promise<ManageOutcome>;
  approveLaunch(
    context: ManageContext,
    request: { connection: string; reason?: string | null },
  ): Promise<ManageOutcome>;
  reviewTools(
    context: ManageContext,
    request: ReviewToolsRequest,
  ): Promise<ManageOutcome>;
  askLaunch(input: {
    threadId: string;
    connectionId: string;
    signal: AbortSignal;
  }): Promise<boolean | "asking">;
}

interface Snapshot {
  id: string;
  slug: string;
  name: string;
  url: string;
  era: EraPreference;
  headerNames: string[];
  homeProjectId: string | null;
  enabled: boolean;
}

interface ImportEntry {
  key: string;
  name: string;
  source: string;
  agent: string;
  path: string;
  transport: string;
  url: string | null;
  command: string | null;
  args: string[];
  cwd: string | null;
  envNames: string[];
  headerNames: string[];
  needsValues: string[];
}

interface UpdateChanges {
  name?: string;
  url?: string;
  era?: EraPreference;
  enabled?: true;
  homeProjectId?: string | null;
  secrets?: SecretSpec[];
  clientCredentials?: ClientCredentialsKind;
  clearHeaders?: true;
  thread?: { threadId: string; override: Override };
  project?: { projectId: string; override: Override };
  toolsOn?: string[];
  toolReview?: false;
}

type Proposal =
  | {
      kind: "add";
      requestedBy: string;
      name: string;
      slug: string | null;
      url: string;
      era: EraPreference;
      secrets: SecretSpec[];
      clientCredentials: ClientCredentialsKind | null;
      homeProjectId: string | null;
      enabled: boolean;
      threadId: string | null;
    }
  | {
      kind: "import";
      requestedBy: string;
      hostId: string;
      projectPath: string | null;
      entries: ImportEntry[];
      homeProjectId: string | null;
      enabled: boolean;
      threadId: string | null;
    }
  | {
      kind: "update";
      requestedBy: string;
      connection: Snapshot;
      changes: UpdateChanges;
    }
  | { kind: "remove"; requestedBy: string; connection: Snapshot }
  | {
      kind: "review-tools";
      requestedBy: string;
      connectionId: string;
      decision: ReviewDecision;
      picks: { tool: string; digest: string }[];
    }
  | {
      kind: "launch";
      requestedBy: string;
      connectionId: string;
      launchDigest: string;
    }
  | {
      kind: "add-command";
      requestedBy: string;
      name: string;
      slug: string | null;
      spec: LaunchSpec;
      launchDigest: string;
      homeProjectId: string | null;
      enabled: boolean;
      threadId: string | null;
    }
  | {
      kind: "update-command";
      requestedBy: string;
      connection: Snapshot;
      before: string;
      spec: LaunchSpec;
      launchDigest: string;
    };

interface Card {
  title: string;
  summary: string;
  rows: CardRow[];
  transcript: string[];
  warnings: string[];
  approveLabel: string;
  destructive: boolean;
  cardAddress?: string;
}

interface Reach {
  homeProjectId: string | null;
  enabled: boolean;
  threadId: string | null;
}

interface Audience<P> {
  picker: AudiencePicker;
  initial: P;
  chosen: Map<string, { label: string; reach: Reach; proposal: P }>;
}

type Approval =
  | { ok: true; digest: string; asked: boolean }
  | { ok: false; outcome: ManageOutcome };

interface OpenProposal {
  id: string;
  digest: string;
  signal: AbortSignal;
  superseded(): boolean;
  close(): void;
}

const APPROVAL_TIMEOUT_MS = 30 * 60_000;
const MANAGEMENT_OFF =
  "Changing MCP connections is off for this thread. Only switching things off works; the person can change this in the thread's MCP connections section.";
const WITHOUT_CARD =
  "Done without a card: this thread may add and remove this project's connections.";
const SECRET_TIMEOUT_MS = 15 * 60_000;
const LABEL_MAX = 80;
const REASON_MAX = 300;
const REVIEW_ROWS = 10;

function clamp(text: string, max = LABEL_MAX): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function row(
  label: string,
  value: string,
  options: { mono?: boolean; detail?: string | null } = {},
): CardRow {
  return {
    label,
    value,
    mono: options.mono ?? false,
    detail: options.detail ?? null,
  };
}

function snapshotOf(connection: Connection): Snapshot {
  return {
    id: connection.id,
    slug: connection.slug,
    name: connection.name,
    url: connection.url,
    era: connection.era,
    headerNames: [...connection.headerNames].sort(),
    homeProjectId: connection.homeProjectId,
    enabled: connection.enabled,
  };
}

function sortedSpecs(specs: readonly SecretSpec[]): SecretSpec[] {
  return [...specs].sort((a, b) =>
    a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1,
  );
}

function duplicateName(names: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) return name;
    seen.add(lower);
  }
  return null;
}

function firstIssue(error: z.ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) return "invalid input";
  const path = issue.path.join(".");
  return path === "" ? issue.message : `${path}: ${issue.message}`;
}

function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}

function refused(
  message: string,
  details?: Record<string, unknown>,
): ManageOutcome {
  return details === undefined
    ? { status: "refused", message }
    : { status: "refused", message, details };
}

function closedMessage(
  reason: PluginInteractionCancelReason,
  what: string,
): ManageOutcome {
  if (reason === "user") {
    return {
      status: "declined",
      message: `The person declined to ${what}. Nothing changed.`,
    };
  }
  if (reason === "timeout") {
    return {
      status: "declined",
      message: `Nobody answered the request to ${what} in time. Nothing changed.`,
    };
  }
  return {
    status: "declined",
    message: `The request to ${what} was closed (${reason}). Nothing changed.`,
  };
}

function scrubbed(
  outcome: ManageOutcome,
  secrets: readonly string[],
): ManageOutcome {
  const values = secrets.filter((value) => value.length >= 4);
  if (values.length === 0) return outcome;
  let text = JSON.stringify(outcome);
  for (const value of values) {
    text = text.split(JSON.stringify(value).slice(1, -1)).join("[hidden]");
  }
  const parsed: unknown = JSON.parse(text);
  return parsed as ManageOutcome;
}

function matchesSource(server: FoundServer, from: string): boolean {
  const wanted = from.toLowerCase().replace(/[^a-z0-9]/gu, "");
  if (wanted === "") return true;
  const source = server.source.replace(/[^a-z0-9]/gu, "");
  const agent = server.agent.toLowerCase().replace(/[^a-z0-9]/gu, "");
  return (
    source === wanted ||
    agent === wanted ||
    source.startsWith(wanted) ||
    agent.startsWith(wanted)
  );
}

function toEntry(server: FoundServer): ImportEntry {
  return {
    key: server.key,
    name: server.name,
    source: server.source,
    agent: server.agent,
    path: server.path,
    transport: server.transport,
    url: server.url,
    command: server.command,
    args: [...server.args],
    cwd: server.cwd,
    envNames: [...server.envNames].sort(),
    headerNames: [...server.headerNames].sort(),
    needsValues: [...server.needsValues].sort(),
  };
}

function entryLabel(entry: ImportEntry): string {
  return entry.command === null
    ? (entry.url ?? entry.transport)
    : commandLine({ command: entry.command, args: entry.args });
}

function sameDefinition(connection: Connection, entry: ImportEntry): boolean {
  if (entry.command === null || connection.command === null) {
    return entry.command === null && connection.url === entry.url;
  }
  const program = connection.command.command;
  const named =
    program === entry.command ||
    program.split(/[\\/]/u).pop() === entry.command.split(/[\\/]/u).pop();
  return (
    named &&
    JSON.stringify(connection.command.args) === JSON.stringify(entry.args) &&
    connection.command.cwd === entry.cwd &&
    JSON.stringify([...connection.command.env].sort()) ===
      JSON.stringify(entry.envNames)
  );
}

function listFound(server: FoundServer): Record<string, unknown> {
  return {
    name: server.name,
    key: server.key,
    from: server.agent,
    path: server.path,
    transport: server.transport,
    url: server.url,
    ...(server.command === null
      ? {}
      : {
          command: commandLine({ command: server.command, args: server.args }),
          cwd: server.cwd,
          env: server.envNames,
        }),
    headerNames: server.headerNames,
    needsValues: server.needsValues,
    importable: server.importable,
    ...(server.reason === null ? {} : { reason: server.reason }),
    ...(server.existing === null ? {} : { existing: server.existing }),
  };
}

export function createManage(deps: ManageDependencies): Manage {
  const { service, ui } = deps;
  const open = new Map<string, { id: string; controller: AbortController }>();
  const approvalTimeoutMs = deps.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS;
  const secretTimeoutMs = deps.secretTimeoutMs ?? SECRET_TIMEOUT_MS;

  const managementOf = (context: ManageContext): Management =>
    deps.management?.(context.threadId) ?? DEFAULT_MANAGEMENT;

  const requestedBy = (context: ManageContext): string =>
    `thread:${context.threadId}`;
  const askedBy = (context: ManageContext): string =>
    context.via === "tool"
      ? "The agent in this thread asks."
      : "A bb mcp-gateway command run in this thread asks.";

  const openProposal = (
    context: ManageContext,
    key: string,
    proposal: Proposal,
  ): OpenProposal => {
    const slot = `${context.threadId}:${key}`;
    open.get(slot)?.controller.abort();
    const id = `mprop_${randomBytes(9).toString("base64url")}`;
    const controller = new AbortController();
    open.set(slot, { id, controller });
    return {
      id,
      digest: digestOf(proposal),
      signal: AbortSignal.any([context.signal, controller.signal]),
      superseded: () => controller.signal.aborted,
      close() {
        if (open.get(slot)?.id === id) open.delete(slot);
      },
    };
  };

  const homeLabel = async (
    context: ManageContext,
    homeProjectId: string | null,
  ): Promise<{ value: string; detail: string }> => {
    if (homeProjectId === null) {
      return {
        value: "Every project",
        detail: "Every thread in every project can use it.",
      };
    }
    const name = (await deps.projectName(homeProjectId)) ?? homeProjectId;
    return homeProjectId === context.projectId
      ? {
          value: `This project (${name})`,
          detail: "Every thread in this project can use it.",
        }
      : {
          value: `Project ${name}`,
          detail: "Every thread in that project can use it.",
        };
  };

  const audienceFor = async <P>(
    context: ManageContext,
    initial: { projects: ProjectsChoice; threads: ThreadsChoice },
    build: (reach: Reach) => P,
  ): Promise<Audience<P>> => {
    const projectName =
      (await deps.projectName(context.projectId)) ?? context.projectId;
    const projects: AudiencePicker["projects"] = [
      {
        value: "all",
        label: "All projects",
        detail: "Every project, now and later.",
      },
      {
        value: "project",
        label: `This project (${projectName})`,
        detail: "Only threads in this project.",
      },
    ];
    const threads: AudiencePicker["threads"] = [
      {
        value: "every",
        label: "Every thread",
        detail: "Every thread there can use it.",
      },
      {
        value: "thread",
        label: "This thread only",
        detail: "Other threads get it only if it is switched on for them.",
      },
      ...(initial.threads === "none"
        ? [
            {
              value: "none" as const,
              label: "Nobody until switched on",
              detail: "Off until it is switched on for a project or thread.",
            },
          ]
        : []),
    ];
    const chosen: Audience<P>["chosen"] = new Map();
    const choices: AudiencePicker["choices"] = [];
    let start: P | null = null;
    for (const where of projects) {
      for (const who of threads) {
        const reach: Reach = {
          homeProjectId: where.value === "all" ? null : context.projectId,
          enabled: who.value === "every",
          threadId: who.value === "thread" ? context.threadId : null,
        };
        const proposal = build(reach);
        const digest = digestOf(proposal);
        chosen.set(digest, {
          label: `${where.label} · ${who.label}`,
          reach,
          proposal,
        });
        choices.push({ projects: where.value, threads: who.value, digest });
        if (where.value === initial.projects && who.value === initial.threads) {
          start = proposal;
        }
      }
    }
    if (start === null) throw new Error("the proposed audience is not offered");
    return { picker: { projects, threads, choices }, initial: start, chosen };
  };

  const initialAudience = (request: {
    home?: "project" | "global";
    threads?: "every" | "thread";
    enabled?: boolean;
  }): { projects: ProjectsChoice; threads: ThreadsChoice } => ({
    projects: request.home === "project" ? "project" : "all",
    threads:
      request.threads === "thread"
        ? "thread"
        : request.enabled === false
          ? "none"
          : "every",
  });

  const approve = async (
    context: ManageContext,
    proposal: OpenProposal,
    card: Card,
    reason: string | null,
    audience: Audience<unknown> | null = null,
    policy: { withoutCard?: boolean; evenWhenOff?: boolean } = {},
  ): Promise<Approval> => {
    const setting = managementOf(context);
    if (setting === "off" && policy.evenWhenOff !== true) {
      return { ok: false, outcome: refused(MANAGEMENT_OFF) };
    }
    if (setting === "allow" && policy.withoutCard === true) {
      return { ok: true, digest: proposal.digest, asked: false };
    }
    const labelOf = (digest: string): string | null =>
      audience?.chosen.get(digest)?.label ?? null;
    const payload: ApprovalPayload = {
      proposalId: proposal.id,
      digest: proposal.digest,
      audience: audience?.picker ?? null,
      title: card.title,
      rows: card.rows,
      warnings: card.warnings,
      requestedBy: askedBy(context),
      reason: reason === null ? null : clamp(reason, REASON_MAX),
      approveLabel: card.approveLabel,
      destructive: card.destructive,
      ...(card.cardAddress === undefined
        ? {}
        : { cardAddress: card.cardAddress }),
    };
    const result = await ui.requestInput(
      {
        threadId: context.threadId,
        rendererId: APPROVAL_RENDERER_ID,
        title: clamp(card.title),
        payload,
        timeoutMs: approvalTimeoutMs,
        presentation: {
          label: {
            pending: clamp(`Waiting for approval to ${card.summary}`),
            completed: clamp(`Answered: ${card.summary}`),
          },
        },
        describeSubmission: (value): PluginInteractionDescription => {
          const answer = approvalResponseSchema.safeParse(value);
          const approved = answer.success && answer.data.decision === "approve";
          const audienceLabel =
            answer.success && answer.data.decision === "approve"
              ? labelOf(answer.data.digest)
              : null;
          return {
            title: clamp(
              `${approved ? "Approved" : "Declined"}: ${card.summary}`,
            ),
            detail: [
              ...card.transcript,
              ...(audienceLabel === null ? [] : [`For: ${audienceLabel}`]),
            ]
              .map((line) => `- ${line}`)
              .join("\n"),
          };
        },
      },
      { signal: proposal.signal },
    );
    const no = (outcome: ManageOutcome): Approval => ({ ok: false, outcome });
    if (result.outcome === "cancelled") {
      if (proposal.superseded()) {
        return no(
          refused(
            `A newer request to ${card.summary} replaced this one. Nothing changed from this one.`,
          ),
        );
      }
      return no(closedMessage(result.reason, card.summary));
    }
    const answer = approvalResponseSchema.safeParse(result.value);
    if (!answer.success || answer.data.proposalId !== proposal.id) {
      return no(
        refused(
          `The answer to the request to ${card.summary} did not belong to it. Nothing changed.`,
        ),
      );
    }
    if (answer.data.decision === "decline") {
      return no(closedMessage("user", card.summary));
    }
    const { digest } = answer.data;
    const matches =
      audience === null ? digest === proposal.digest : labelOf(digest) !== null;
    if (!matches) {
      return no(
        refused(
          `The approval to ${card.summary} did not match what was proposed. Nothing changed; ask again.`,
        ),
      );
    }
    return { ok: true, digest, asked: true };
  };

  const askSecrets = async (
    context: ManageContext,
    proposal: OpenProposal,
    input: {
      connectionName: string;
      description: string;
      specs: (Pick<SecretSpec, "name" | "description"> & {
        display?: SecretDisplay;
        placeholder?: string;
      })[];
      digest: string;
      title?: string;
    },
  ): Promise<
    | { ok: true; values: Record<string, string>; hidden: string[] }
    | { ok: false; outcome: ManageOutcome }
  > => {
    const { specs } = input;
    const [first] = specs;
    const what = `enter ${specs.length === 1 ? "the key" : "the keys"} for ${input.connectionName}`;
    const payload: SecretPayload = {
      proposalId: proposal.id,
      digest: input.digest,
      title:
        input.title ??
        (specs.length === 1 && first !== undefined
          ? first.description
          : `Keys for ${input.connectionName}`),
      description: input.description,
      fields: specs.map((spec) => ({
        name: spec.name,
        description: specs.length === 1 ? null : spec.description,
        placeholder: spec.placeholder ?? keyPlaceholder(spec.name),
        ...(spec.display === undefined ? {} : { display: spec.display }),
      })),
      saveLabel: "Save",
    };
    const result = await ui.requestInput(
      {
        threadId: context.threadId,
        rendererId: SECRET_RENDERER_ID,
        title: clamp(payload.title),
        payload,
        timeoutMs: secretTimeoutMs,
        presentation: {
          label: {
            pending: clamp(`Waiting for the key for ${input.connectionName}`),
            completed: clamp(`Key for ${input.connectionName}`),
          },
        },
        describeSubmission: (): PluginInteractionDescription => ({
          title: clamp(
            `Entered ${specs.length === 1 ? "the key" : `${specs.length} keys`} for ${input.connectionName}`,
          ),
          detail: specs.map((spec) => `- ${spec.name}`).join("\n"),
        }),
      },
      { signal: proposal.signal },
    );
    if (result.outcome === "cancelled") {
      return {
        ok: false,
        outcome: proposal.superseded()
          ? refused(
              `A newer request replaced this one. Nothing changed from this one.`,
            )
          : closedMessage(result.reason, what),
      };
    }
    const answer = secretResponseSchema.safeParse(result.value);
    if (
      !answer.success ||
      answer.data.proposalId !== proposal.id ||
      answer.data.digest !== input.digest
    ) {
      return {
        ok: false,
        outcome: refused(
          `The keys entered for ${input.connectionName} did not belong to this request. Nothing was stored.`,
        ),
      };
    }
    const entered = answer.data.values;
    const wanted = specs.map((spec) => spec.name).sort();
    if (Object.keys(entered).sort().join("\n") !== wanted.join("\n")) {
      return {
        ok: false,
        outcome: refused(
          `The keys entered for ${input.connectionName} were not the ones asked for. Nothing was stored.`,
        ),
      };
    }
    const values: Record<string, string> = {};
    for (const spec of specs) {
      const value = secretValueSchemaFor(spec.display).safeParse(
        entered[spec.name],
      );
      if (!value.success) {
        return {
          ok: false,
          outcome: refused(
            `${spec.name} for ${input.connectionName}: ${value.error.issues[0]?.message ?? "enter a value"}. Nothing was stored.`,
          ),
        };
      }
      values[spec.name] = value.data;
    }
    return {
      ok: true,
      values,
      hidden: specs
        .filter((spec) => spec.display !== "plain")
        .flatMap((spec) => {
          const value = values[spec.name] ?? "";
          return spec.display === "area"
            ? [value, ...value.split(/\r?\n/u).map((line) => line.trim())]
            : [value, keyHeaderValue(spec.name, value)];
        }),
    };
  };

  const signInAsMachine = async (
    context: ManageContext,
    proposal: OpenProposal,
    input: {
      connectionId: string;
      connectionName: string;
      url: string;
      kind: ClientCredentialsKind;
      digest: string;
    },
  ): Promise<
    | {
        ok: true;
        state: MachineSetupState;
        error: string | null;
        hidden: string[];
      }
    | { ok: false; outcome: ManageOutcome }
  > => {
    const setCredentials = deps.clientCredentials;
    if (setCredentials === undefined) {
      return {
        ok: false,
        outcome: refused(
          "Machine sign-in is not available in this version of bb.",
        ),
      };
    }
    const proof = input.kind === "secret" ? "Client secret" : "Private key";
    const entered = await askSecrets(context, proposal, {
      connectionName: input.connectionName,
      title: `Client credentials for ${input.connectionName}`,
      description: `bb signs in to ${hostOf(input.url)} as itself with these, not as you. A machine sign-in acts for bb, not for a person: every agent that can use this connection (see Who can use it) acts with these credentials. The agent never sees them.`,
      specs: [
        {
          name: "Client ID",
          description:
            "The client ID the server's authorization service gave you for bb.",
          display: "plain",
        },
        input.kind === "secret"
          ? {
              name: proof,
              description: "The client's secret.",
              display: "masked",
            }
          : {
              name: proof,
              description:
                "An unencrypted PKCS#8 PEM for an EC (P-256, P-384, P-521) or RSA key.",
              display: "area",
              placeholder: "-----BEGIN PRIVATE KEY-----",
            },
      ],
      digest: input.digest,
    });
    if (!entered.ok) return entered;
    const clientId = entered.values["Client ID"] ?? "";
    const value = entered.values[proof] ?? "";
    try {
      const result = await setCredentials({
        connection: input.connectionId,
        clientId,
        ...(input.kind === "secret"
          ? { secret: value }
          : { privateKey: value }),
      });
      return {
        ok: true,
        state: result.state,
        error: result.error,
        hidden: entered.hidden,
      };
    } catch (error) {
      return {
        ok: false,
        outcome: scrubbed(
          refused(
            `bb did not store the client credentials for ${input.connectionName}: ${error instanceof Error ? error.message : String(error)}`,
          ),
          entered.hidden,
        ),
      };
    }
  };

  const machineNote = (
    name: string,
    result: { state: MachineSetupState; error: string | null },
  ): string => {
    switch (result.state) {
      case "signed_in":
        return ` bb signed in to ${name} as a machine.`;
      case "refused":
        return ` bb stored the client credentials, but ${name} did not accept them${result.error === null ? "" : `: ${result.error}`}. The person can enter new ones in Settings → MCP connections.`;
      case "no_token":
        return ` bb stored the client credentials, but ${result.error ?? "bb has no token yet. bb will try again on the next call."}`;
      case "failed":
        return ` bb stored the client credentials and got a token, but ${name} did not answer${result.error === null ? "" : `: ${result.error}`}.`;
    }
  };

  const machineRow = (kind: ClientCredentialsKind): CardRow =>
    row(
      "Sign-in",
      kind === "secret"
        ? "A client ID and secret (machine sign-in), which you enter next"
        : "A client ID and private key (machine sign-in), which you enter next",
      {
        detail:
          "A machine sign-in acts for bb, not for a person: every agent that can use this connection (see Who can use it) acts with these credentials.",
      },
    );

  const inScope = (
    context: ManageContext,
    reference: string,
  ): Connection | null => {
    const entry = service
      .access({ threadId: context.threadId, projectId: context.projectId })
      .find(
        (candidate) =>
          candidate.connection === reference || candidate.id === reference,
      );
    return entry === undefined ? null : service.get(entry.id);
  };
  const notFound = (reference: string): ManageOutcome =>
    refused(
      `No connection "${reference}" in this thread's project. bb_mcp_list_connections lists them.`,
    );

  const report = async (
    context: ManageContext,
    connection: Connection,
    probe: ConnectionProbe,
    lead: string,
  ): Promise<ManageOutcome> => {
    let current = probe;
    let signInAnswer: "signed_in" | "declined" | null = null;
    if (
      !current.ok &&
      current.reason === "needs_sign_in" &&
      deps.signInPrompt !== null
    ) {
      signInAnswer = await deps.signInPrompt.ask({
        threadId: context.threadId,
        connectionId: connection.id,
        reason: null,
        signal: context.signal,
      });
      if (signInAnswer === "signed_in")
        current = await service.test(connection.id);
    }
    let toolNames: string[] = [];
    if (current.ok) {
      try {
        toolNames = (
          await service.tools(connection.slug, {
            threadId: context.threadId,
            projectId: context.projectId,
          })
        ).tools.map((tool) => tool.name);
      } catch {
        toolNames = [];
      }
    }
    const state = current.ok ? "connected" : current.reason;
    const next = current.ok
      ? `It answers with ${toolNames.length} ${toolNames.length === 1 ? "tool" : "tools"} for this thread; call them with bb_mcp_call_tool.`
      : current.reason === "needs_approval"
        ? "Its command waits for the person's approval before bb runs it; bb_mcp_test_connection asks for it."
        : current.reason === "needs_sign_in"
          ? signInAnswer === "declined"
            ? "It needs a sign-in, which the person declined. They can sign in later under Settings → MCP connections."
            : "It needs a sign-in. Ask the person to sign in with bb_mcp_sign_in, or under Settings → MCP connections."
          : `bb could not reach it: ${current.error}`;
    return {
      status: "applied",
      message: `${lead} ${next}`,
      details: {
        connection: connection.slug,
        name: connection.name,
        ...(connection.command === null
          ? { url: connection.url }
          : { command: commandLine(connection.command) }),
        home:
          connection.homeProjectId === null
            ? "every project"
            : connection.homeProjectId === context.projectId
              ? "this project"
              : "another project",
        state,
        tools: toolNames,
        ...(current.ok ? {} : { error: current.error }),
      },
    };
  };

  const stateOf = (
    context: ManageContext,
    connection: Connection,
  ): Record<string, unknown> => {
    const entry = service
      .access({ threadId: context.threadId, projectId: context.projectId })
      .find((candidate) => candidate.id === connection.id);
    return {
      connection: connection.slug,
      name: connection.name,
      url: connection.url,
      onForThisThread: entry?.on ?? false,
      home:
        connection.homeProjectId === null
          ? "every project"
          : connection.homeProjectId === context.projectId
            ? "this project"
            : "another project",
      enabled: connection.enabled,
      disabledTools: [...deps.disabledTools(connection.id)].sort(),
    };
  };

  const machineNameOf = async (hostId: string): Promise<string> =>
    (await deps.machineName?.(hostId)) ?? hostId;

  const resolveMachine = async (
    context: ManageContext,
    reference: string | undefined,
  ): Promise<{ id: string; name: string } | ManageOutcome> => {
    if (reference === undefined || reference.trim() === "") {
      const place = await deps.threadPlace(context.threadId);
      if (place.hostId === null) {
        return refused(
          "This thread has no machine. Name the machine the command runs on.",
        );
      }
      return { id: place.hostId, name: await machineNameOf(place.hostId) };
    }
    const wanted = reference.trim();
    const listed = (await deps.importMachines?.())?.machines ?? [];
    const byId = listed.find((entry) => entry.id === wanted);
    const named = listed.filter(
      (entry) => entry.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (byId !== undefined) return { id: byId.id, name: byId.name };
    if (named.length > 1) {
      return refused(
        `More than one machine is named "${wanted}": name it by id.`,
      );
    }
    const [match] = named;
    if (match === undefined) {
      return refused(
        `No machine "${wanted}". The machines are: ${listed.map((entry) => entry.name).join(", ") || "none"}.`,
      );
    }
    return { id: match.id, name: match.name };
  };

  const reviewOf = async (context: ManageContext, command: CommandRequest) => {
    const machine = await resolveMachine(context, command.machine);
    if ("status" in machine) return machine;
    try {
      const review = await service.reviewCommand({
        hostId: machine.id,
        command: command.command,
        args: command.args ?? [],
        cwd: command.cwd ?? null,
        env: command.env ?? [],
      });
      return { ...review, machine: machine.name };
    } catch (error) {
      if (
        error instanceof LaunchRefusedError ||
        error instanceof ConnectionError
      ) {
        return refused(error.message);
      }
      if (error instanceof z.ZodError) return refused(firstIssue(error));
      throw error;
    }
  };

  const launchRows = (spec: LaunchSpec, machine: string): CardRow[] => [
    row("Machine", machine, {
      detail: "It runs there as bb's daemon does, with your permissions.",
    }),
    row("Command", commandLine(spec), {
      mono: true,
      detail:
        "Started directly, not through a shell; nothing in it is expanded.",
    }),
    row("Working directory", spec.cwd ?? "The home directory", {
      mono: spec.cwd !== null,
    }),
    row(
      "Environment",
      spec.env.length === 0 ? "Nothing of yours" : spec.env.join(", "),
      {
        mono: spec.env.length > 0,
        detail:
          spec.env.length === 0
            ? null
            : "Names only. You enter the values; they are never shown.",
      },
    ),
  ];

  const launchTranscript = (spec: LaunchSpec, machine: string): string[] => [
    `Machine: ${machine}`,
    `Command: ${commandLine(spec)}`,
    `Working directory: ${spec.cwd ?? "the home directory"}`,
    `Environment: ${spec.env.length === 0 ? "none" : spec.env.join(", ")}`,
  ];

  const launchCaution = (spec: LaunchSpec, machine: string): string[] => [
    `This runs a program on ${machine}. The approval covers exactly what is shown: any change, or another machine, asks again.`,
    ...launchWarnings(spec),
  ];

  const envDescription = (machine: string): string =>
    `Given to the command on ${machine} as environment variables; the agent never sees them.`;

  const askEnv = async (
    context: ManageContext,
    opened: OpenProposal,
    name: string,
    machine: string,
    names: readonly string[],
    digest: string,
  ) =>
    askSecrets(context, opened, {
      connectionName: name,
      description: envDescription(machine),
      specs: names.map((entry) => ({
        name: entry,
        description: `${entry} for ${name}`,
      })),
      digest,
    });

  const addCommand = async (
    context: ManageContext,
    request: AddRequest & { command: CommandRequest },
  ): Promise<ManageOutcome> => {
    const review = await reviewOf(context, request.command);
    if ("status" in review) return review;
    const parsed = newCommandConnectionSchema.safeParse({
      name: request.name,
      ...(request.slug === undefined ? {} : { slug: request.slug }),
      command: review.spec,
    });
    if (!parsed.success) return refused(firstIssue(parsed.error));
    if (
      request.slug !== undefined &&
      service.list().some((connection) => connection.slug === request.slug)
    ) {
      return refused(`The short name "${request.slug}" is taken.`);
    }
    const audience = await audienceFor(
      context,
      initialAudience(request),
      (reach) => ({
        kind: "add-command" as const,
        requestedBy: requestedBy(context),
        name: parsed.data.name,
        slug: request.slug ?? null,
        spec: review.spec,
        launchDigest: review.digest,
        ...reach,
      }),
    );
    const proposal = audience.initial;
    const card: Card = {
      title: `Add ${proposal.name} and run it on ${review.machine}?`,
      summary: `add ${proposal.name} and run it on ${review.machine}`,
      rows: [
        ...launchRows(review.spec, review.machine),
        ...(proposal.slug === null
          ? []
          : [
              row("Short name", proposal.slug, {
                mono: true,
                detail: `Its tools are named ${proposal.slug}__<tool>.`,
              }),
            ]),
      ],
      transcript: launchTranscript(review.spec, review.machine),
      warnings: launchCaution(review.spec, review.machine),
      approveLabel: "Approve and run",
      destructive: false,
    };
    const opened = openProposal(
      context,
      `add:${proposal.slug ?? proposal.name.toLowerCase()}`,
      proposal,
    );
    try {
      const approval = await approve(
        context,
        opened,
        card,
        request.reason ?? null,
        audience,
      );
      if (!approval.ok) return approval.outcome;
      const chosen = audience.chosen.get(approval.digest);
      if (chosen === undefined) {
        return refused(
          `The approval to ${card.summary} did not match what was proposed. Nothing changed; ask again.`,
        );
      }
      const approved = chosen.proposal;
      let env: Record<string, string> = {};
      let hidden: string[] = [];
      if (approved.spec.env.length > 0) {
        const entered = await askEnv(
          context,
          opened,
          approved.name,
          review.machine,
          approved.spec.env,
          approval.digest,
        );
        if (!entered.ok) return entered.outcome;
        env = entered.values;
        hidden = Object.values(entered.values);
      }
      const { connection, probe } = await service.addCommand(
        {
          name: approved.name,
          ...(approved.slug === null ? {} : { slug: approved.slug }),
          command: approved.spec,
          env,
          homeProjectId: approved.homeProjectId,
          enabled: approved.enabled,
        },
        {
          digest: approved.launchDigest,
          approvedBy: `user:thread:${context.threadId}`,
        },
        { createdBy: approved.requestedBy, importedFrom: null },
      );
      if (approved.threadId !== null) {
        service.setAccess(
          connection.id,
          { kind: "thread", id: approved.threadId },
          "on",
        );
      }
      const outcome = await report(
        context,
        connection,
        probe ?? (await service.test(connection.id)),
        `Added ${connection.name} as ${connection.slug}, run on ${review.machine}. For: ${chosen.label}.`,
      );
      return scrubbed(
        { ...outcome, details: { ...outcome.details, for: chosen.label } },
        hidden,
      );
    } finally {
      opened.close();
    }
  };

  const updateCommand = async (
    context: ManageContext,
    request: UpdateRequest & { command: CommandRequest },
  ): Promise<ManageOutcome> => {
    const connection = inScope(context, request.connection);
    if (connection === null) return notFound(request.connection);
    if (connection.command === null) {
      return refused(
        `${connection.name} connects to an address and runs no command.`,
      );
    }
    const others = Object.entries(request).filter(
      ([key, value]) =>
        value !== undefined &&
        !["connection", "reason", "command"].includes(key),
    );
    if (others.length > 0) {
      return refused(
        "Change the command on its own; make the other changes in a second request.",
      );
    }
    const current = connection.command;
    const review = await reviewOf(context, {
      ...request.command,
      machine: request.command.machine ?? current.hostId,
    });
    if ("status" in review) return review;
    if (review.digest === launchDigest(current)) {
      return {
        status: "unchanged",
        message: `${connection.name} already runs exactly that.`,
        details: { connection: connection.slug },
      };
    }
    const proposal: Proposal = {
      kind: "update-command",
      requestedBy: requestedBy(context),
      connection: snapshotOf(connection),
      before: launchDigest(current),
      spec: review.spec,
      launchDigest: review.digest,
    };
    const card: Card = {
      title: `Change what ${connection.name} runs?`,
      summary: `change what ${connection.name} runs`,
      rows: [
        ...launchRows(review.spec, review.machine),
        row("Now", commandLine(current), {
          mono: true,
          detail: "What it runs until you approve the change.",
        }),
      ],
      transcript: launchTranscript(review.spec, review.machine),
      warnings: launchCaution(review.spec, review.machine),
      approveLabel: "Approve and run",
      destructive: false,
    };
    const opened = openProposal(context, `change:${connection.id}`, proposal);
    try {
      const approval = await approve(
        context,
        opened,
        card,
        request.reason ?? null,
      );
      if (!approval.ok) return approval.outcome;
      const latest = service.get(connection.id);
      if (
        latest.command === null ||
        launchDigest(latest.command) !== proposal.before
      ) {
        return refused(
          `${connection.name} changed while the card was open. Nothing changed; ask again.`,
        );
      }
      const added = review.spec.env.filter(
        (name) => !current.env.includes(name),
      );
      let hidden: string[] = [];
      if (added.length > 0) {
        const entered = await askEnv(
          context,
          opened,
          connection.name,
          review.machine,
          added,
          approval.digest,
        );
        if (!entered.ok) return entered.outcome;
        await service.update(connection.id, { command: review.spec });
        await service.setEnvValues(connection.id, entered.values);
        hidden = Object.values(entered.values);
      } else {
        await service.update(connection.id, { command: review.spec });
      }
      const { connection: changed, probe } = await service.approveLaunch(
        connection.id,
        review.digest,
        `user:thread:${context.threadId}`,
      );
      return scrubbed(
        await report(
          context,
          changed,
          probe,
          `${connection.name} now runs ${commandLine(review.spec)} on ${review.machine}.`,
        ),
        hidden,
      );
    } finally {
      opened.close();
    }
  };

  const launchAsks = new Map<string, Promise<ManageOutcome>>();

  const approveLaunch = (
    context: ManageContext,
    connectionId: string,
    reason: string | null,
  ): Promise<ManageOutcome> => {
    const slot = `${context.threadId}:${connectionId}`;
    const pending = launchAsks.get(slot);
    if (pending !== undefined) return pending;
    const asked = (async (): Promise<ManageOutcome> => {
      const connection = service.get(connectionId);
      const spec = connection.command;
      if (spec === null) {
        return refused(`${connection.name} runs no command.`);
      }
      if (connection.launch?.approved === true) {
        return {
          status: "unchanged",
          message: `${connection.name} is already approved to run.`,
          details: { connection: connection.slug },
        };
      }
      const digest = launchDigest(spec);
      const machine = await machineNameOf(spec.hostId);
      const proposal: Proposal = {
        kind: "launch",
        requestedBy: requestedBy(context),
        connectionId,
        launchDigest: digest,
      };
      const card: Card = {
        title: `Run ${connection.name} on ${machine}?`,
        summary: `run ${connection.name} on ${machine}`,
        rows: launchRows(spec, machine),
        transcript: launchTranscript(spec, machine),
        warnings: launchCaution(spec, machine),
        approveLabel: "Approve and run",
        destructive: false,
      };
      const opened = openProposal(context, `launch:${connectionId}`, proposal);
      try {
        const approval = await approve(context, opened, card, reason, null, {
          evenWhenOff: true,
        });
        if (!approval.ok) return approval.outcome;
        const latest = service.get(connectionId);
        if (
          latest.command === null ||
          launchDigest(latest.command) !== digest
        ) {
          return refused(
            `${connection.name} changed while the card was open, so bb did not start it. Ask again.`,
          );
        }
        const missing = latest.launch?.missingValues ?? [];
        let hidden: string[] = [];
        if (missing.length > 0) {
          const entered = await askEnv(
            context,
            opened,
            connection.name,
            machine,
            missing,
            approval.digest,
          );
          if (!entered.ok) return entered.outcome;
          await service.setEnvValues(connectionId, entered.values);
          hidden = Object.values(entered.values);
        }
        const { connection: started, probe } = await service.approveLaunch(
          connectionId,
          digest,
          `user:thread:${context.threadId}`,
        );
        return scrubbed(
          await report(
            context,
            started,
            probe,
            `Approved: ${connection.name} runs on ${machine}.`,
          ),
          hidden,
        );
      } finally {
        opened.close();
      }
    })();
    launchAsks.set(slot, asked);
    void asked
      .finally(() => {
        if (launchAsks.get(slot) === asked) launchAsks.delete(slot);
      })
      .catch(() => undefined);
    return asked;
  };

  return {
    async approveLaunch(context, request) {
      const connection = inScope(context, request.connection);
      if (connection === null) return notFound(request.connection);
      return approveLaunch(context, connection.id, request.reason ?? null);
    },
    async askLaunch({ threadId, connectionId, signal }) {
      if (launchAsks.has(`${threadId}:${connectionId}`)) return "asking";
      const outcome = await approveLaunch(
        { threadId, projectId: "", signal, via: "tool" },
        connectionId,
        null,
      );
      return outcome.status === "applied" || outcome.status === "unchanged";
    },
    async add(context, request) {
      if (request.command !== undefined) {
        if (
          request.url !== undefined ||
          (request.secrets ?? []).length > 0 ||
          request.clientCredentials !== undefined
        ) {
          return refused(
            "A connection either runs a command or connects to an address; give one of them. A command takes environment variables, not headers or client credentials.",
          );
        }
        return addCommand(context, { ...request, command: request.command });
      }
      if (request.url === undefined) {
        return refused(
          "Give the server's address, or the command that runs it.",
        );
      }
      const secrets = sortedSpecs(request.secrets ?? []);
      const duplicate = duplicateName(secrets.map((spec) => spec.name));
      if (duplicate !== null) {
        return refused(`The header "${duplicate}" is declared twice.`);
      }
      const parsed = newConnectionSchema.safeParse({
        name: request.name,
        url: request.url,
        ...(request.slug === undefined ? {} : { slug: request.slug }),
        headers: Object.fromEntries(secrets.map((spec) => [spec.name, "x"])),
        era: request.era ?? "auto",
      });
      if (!parsed.success) return refused(firstIssue(parsed.error));
      if (
        request.slug !== undefined &&
        service.list().some((connection) => connection.slug === request.slug)
      ) {
        return refused(`The short name "${request.slug}" is taken.`);
      }
      const audience = await audienceFor(
        context,
        initialAudience(request),
        (reach) => ({
          kind: "add" as const,
          requestedBy: requestedBy(context),
          name: parsed.data.name,
          slug: request.slug ?? null,
          url: parsed.data.url,
          era: parsed.data.era,
          secrets,
          clientCredentials: request.clientCredentials ?? null,
          ...reach,
        }),
      );
      const proposal = audience.initial;
      const signIn =
        proposal.clientCredentials !== null
          ? machineRow(proposal.clientCredentials)
          : secrets.length === 0
            ? row("Sign-in", "None, or a sign-in if the server asks for one", {
                detail: "If it asks, you sign in next.",
              })
            : row(
                "Sign-in",
                secrets.length === 1
                  ? "An API key, which you enter next"
                  : `${secrets.length} keys, which you enter next`,
                {
                  detail: `Sent as the ${secrets.map((spec) => spec.name).join(", ")} ${secrets.length === 1 ? "header" : "headers"}.`,
                },
              );
      const card: Card = {
        title: `Add ${proposal.name}?`,
        summary: `add ${proposal.name}`,
        rows: [
          row("Address", proposal.url, { mono: true }),
          signIn,
          ...(proposal.slug === null
            ? []
            : [
                row("Short name", proposal.slug, {
                  mono: true,
                  detail: `Its tools are named ${proposal.slug}__<tool>.`,
                }),
              ]),
          ...(proposal.era === "auto" ? [] : [row("Protocol", proposal.era)]),
        ],
        transcript: [
          `Address: ${maskAddress(proposal.url)}`,
          `Sign-in: ${signIn.value}`,
        ],
        warnings: credentialWarnings(proposal.url),
        approveLabel: "Add",
        destructive: false,
        cardAddress: proposal.url,
      };
      const opened = openProposal(
        context,
        `add:${proposal.slug ?? proposal.name.toLowerCase()}`,
        proposal,
      );
      try {
        const approval = await approve(
          context,
          opened,
          card,
          request.reason ?? null,
          audience,
          { withoutCard: proposal.homeProjectId === context.projectId },
        );
        if (!approval.ok) return approval.outcome;
        const chosen = audience.chosen.get(approval.digest);
        if (chosen === undefined) {
          return refused(
            `The approval to ${card.summary} did not match what was proposed. Nothing changed; ask again.`,
          );
        }
        const approved = chosen.proposal;
        let headers: Record<string, string> = {};
        let hidden: string[] = [];
        if (approved.secrets.length > 0) {
          const entered = await askSecrets(context, opened, {
            connectionName: approved.name,
            description: `It goes to ${hostOf(approved.url)} only; the agent never sees it.`,
            specs: approved.secrets,
            digest: approval.digest,
          });
          if (!entered.ok) return entered.outcome;
          headers = Object.fromEntries(
            Object.entries(entered.values).map(([name, value]) => [
              name,
              keyHeaderValue(name, value),
            ]),
          );
          hidden = entered.hidden;
        }
        const { connection, probe } = await service.add(
          {
            name: approved.name,
            url: approved.url,
            ...(approved.slug === null ? {} : { slug: approved.slug }),
            era: approved.era,
            headers,
            homeProjectId: approved.homeProjectId,
            enabled: approved.enabled,
          },
          { createdBy: approved.requestedBy, importedFrom: null },
        );
        if (approved.threadId !== null) {
          service.setAccess(
            connection.id,
            { kind: "thread", id: approved.threadId },
            "on",
          );
        }
        let note = "";
        let reported = { connection, probe };
        if (approved.clientCredentials !== null) {
          const machine = await signInAsMachine(context, opened, {
            connectionId: connection.id,
            connectionName: connection.name,
            url: connection.url,
            kind: approved.clientCredentials,
            digest: approval.digest,
          });
          if (!machine.ok) {
            return {
              ...machine.outcome,
              message: `Added ${connection.name} as ${connection.slug}, without a sign-in. ${machine.outcome.message}`,
            };
          }
          hidden = [...hidden, ...machine.hidden];
          note = machineNote(connection.name, machine);
          reported = {
            connection: service.get(connection.id),
            probe: await service.test(connection.id),
          };
        }
        const outcome = await report(
          context,
          reported.connection,
          reported.probe,
          `Added ${connection.name} as ${connection.slug}. For: ${chosen.label}.${note}${approval.asked ? "" : ` ${WITHOUT_CARD}`}`,
        );
        return scrubbed(
          {
            ...outcome,
            details: { ...outcome.details, for: chosen.label },
          },
          hidden,
        );
      } finally {
        opened.close();
      }
    },

    async importConnections(context, request) {
      if (deps.imports === null) {
        return refused("Importing is not available in this version of bb.");
      }
      const imports = deps.imports;
      const threadPlace =
        request.place ?? (await deps.threadPlace(context.threadId));
      const available = request.machine ? await deps.importMachines?.() : null;
      const machine = available?.machines.find(
        (entry) =>
          entry.id === request.machine || entry.name === request.machine,
      );
      if (request.machine && !machine)
        return refused(`Unknown machine: ${request.machine}.`);
      if (
        request.projectPath &&
        normalizeHostPath(request.projectPath) === null
      )
        return refused(
          "projectPath must be an absolute path on the selected machine.",
        );
      const place = {
        hostId: machine?.id ?? threadPlace.hostId,
        projectPath:
          request.projectPath ?? (machine ? null : threadPlace.projectPath),
      };
      if (place.hostId === null) {
        return refused(
          "This thread has no machine to look for MCP servers on; pass machine (and optionally projectPath).",
        );
      }
      const scanInput = {
        hostId: place.hostId,
        projectPath: place.projectPath,
      };
      const scan = await imports.scan(scanInput);
      const candidates = scan.found.filter(
        (server) =>
          request.from === undefined || matchesSource(server, request.from),
      );
      const names =
        request.all === true
          ? candidates
              .filter((server) => server.importable && server.existing === null)
              .map((server) => server.key)
          : (request.names ?? []);
      if (request.all === true && names.length === 0) {
        return refused(`Nothing on ${scan.hostName} can be imported.`);
      }
      if (names.length === 0) {
        return {
          status: "found",
          message:
            candidates.length === 0
              ? `No MCP servers found on ${scan.hostName}.`
              : `Found ${candidates.length} MCP ${candidates.length === 1 ? "server" : "servers"} on ${scan.hostName}. Import some by calling again with names; the person approves first.`,
          details: {
            machine: scan.hostName,
            projectPath: scan.projectPath,
            servers: candidates.map(listFound),
            ...(scan.unreadable.length === 0
              ? {}
              : { unreadable: scan.unreadable }),
          },
        };
      }
      const chosen: FoundServer[] = [];
      for (const name of names) {
        const matches = candidates.filter(
          (server) => server.key === name || server.name === name,
        );
        if (matches.length === 0) {
          return refused(
            `Nothing called "${name}" was found on ${scan.hostName}. Call without names to see what was found.`,
          );
        }
        if (matches.length > 1) {
          return refused(
            `"${name}" was found more than once: name one by its key (${matches.map((server) => server.key).join(", ")}) or pass from.`,
          );
        }
        const [server] = matches;
        if (server === undefined) continue;
        if (!server.importable) {
          return refused(
            `"${server.name}" cannot be imported: ${server.reason ?? "bb does not support it yet"}.`,
          );
        }
        if (server.existing !== null) {
          return refused(
            `"${server.name}" is already connected as ${server.existing}.`,
          );
        }
        if (!chosen.some((entry) => entry.key === server.key))
          chosen.push(server);
      }
      const entries = chosen
        .map(toEntry)
        .sort((a, b) => (a.key < b.key ? -1 : 1));
      const hostId = place.hostId;
      const audience = await audienceFor(
        context,
        initialAudience(request),
        (reach) => ({
          kind: "import" as const,
          requestedBy: requestedBy(context),
          hostId,
          projectPath: place.projectPath,
          entries,
          ...reach,
        }),
      );
      const first = entries[0];
      const label =
        entries.length === 1 && first !== undefined
          ? first.name
          : `${entries.length} connections`;
      const card: Card = {
        title: `Import ${label}?`,
        summary: `import ${label}`,
        rows: [
          ...entries.map((entry) =>
            row(entry.name, entryLabel(entry), {
              mono: entry.url !== null || entry.command !== null,
              detail: [
                `From ${entry.agent}, ${entry.path}`,
                ...(entry.command === null
                  ? []
                  : [
                      `Runs on ${scan.hostName}${entry.cwd === null ? "" : ` in ${entry.cwd}`} only after you approve the command on its first use`,
                    ]),
                ...(entry.needsValues.length === 0
                  ? []
                  : [`You enter next: ${entry.needsValues.join(", ")}`]),
              ].join(". "),
            }),
          ),
          row("Machine", scan.hostName, {
            detail:
              scan.projectPath === null
                ? "Only the definitions are copied: no keys, and nothing runs."
                : `Project ${scan.projectPath}. Only the definitions are copied: no keys, and nothing runs.`,
          }),
        ],
        transcript: [
          `Machine: ${scan.hostName}`,
          ...entries.map(
            (entry) =>
              `${entry.name}: ${entry.url === null ? entryLabel(entry) : maskAddress(entry.url)}`,
          ),
        ],
        warnings: entries.flatMap((entry) =>
          entry.url === null
            ? entry.command === null
              ? []
              : launchWarnings({
                  command: entry.command,
                  args: entry.args,
                }).map((warning) => `${entry.name}: ${warning}`)
            : credentialWarnings(entry.url).map(
                (warning) => `${entry.name}: ${warning}`,
              ),
        ),
        approveLabel: "Import",
        destructive: false,
      };
      const opened = openProposal(context, "import", audience.initial);
      try {
        const approval = await approve(
          context,
          opened,
          card,
          request.reason ?? null,
          audience,
        );
        if (!approval.ok) return approval.outcome;
        const chosen = audience.chosen.get(approval.digest);
        if (chosen === undefined) {
          return refused(
            `The approval to ${card.summary} did not match what was proposed. Nothing changed; ask again.`,
          );
        }
        const proposal = chosen.proposal;
        const rescan = await imports.scan(scanInput);
        const now = entries.map((entry) =>
          rescan.found.find((server) => server.key === entry.key),
        );
        if (
          now.some(
            (server, index) =>
              server === undefined ||
              digestOf(toEntry(server)) !== digestOf(entries[index]),
          )
        ) {
          return refused(
            `What was found on ${scan.hostName} changed after the person was asked. Nothing was imported; ask again.`,
          );
        }
        const applied = await imports.apply(
          {
            hostId: proposal.hostId,
            projectPath: proposal.projectPath,
            keys: entries.map((entry) => entry.key),
            homeProjectId: proposal.homeProjectId,
            enabled: proposal.enabled,
          },
          { createdBy: proposal.requestedBy },
        );
        const matched = applied.added.map((added) => ({
          added,
          entry: entries.find((entry) =>
            added.connection.importedFrom !== null
              ? added.connection.importedFrom.path === entry.path &&
                added.connection.importedFrom.name === entry.name
              : added.connection.url === entry.url,
          ),
        }));
        if (
          matched.some(
            ({ added, entry }) =>
              entry === undefined || !sameDefinition(added.connection, entry),
          )
        ) {
          for (const { added } of matched) {
            await service.remove(added.connection.id).catch(() => undefined);
          }
          return refused(
            "What bb imported did not match what the person approved, so it was removed again. Ask again.",
          );
        }
        if (proposal.threadId !== null) {
          for (const { added } of matched) {
            service.setAccess(
              added.connection.id,
              { kind: "thread", id: proposal.threadId },
              "on",
            );
          }
        }
        const results: Record<string, unknown>[] = [];
        const hidden: string[] = [];
        for (const { added } of matched) {
          let connection = added.connection;
          let missing: string[] = [];
          if (added.needsValues.length > 0) {
            const entered = await askSecrets(context, opened, {
              connectionName: connection.name,
              description:
                connection.command === null
                  ? `It goes to ${hostOf(connection.url)} only; the agent never sees it.`
                  : envDescription(
                      await machineNameOf(connection.command.hostId),
                    ),
              specs: added.needsValues.map((name) => ({
                kind: "header" as const,
                name,
                description: `${name} for ${connection.name}`,
              })),
              digest: approval.digest,
            });
            if (entered.ok) {
              hidden.push(...entered.hidden);
              connection =
                connection.command === null
                  ? await service.setHeaderValues(connection.id, entered.values)
                  : await service.setEnvValues(connection.id, entered.values);
            } else {
              missing = added.needsValues;
            }
          }
          const probe = await service.test(connection.id);
          results.push({
            connection: connection.slug,
            name: connection.name,
            url: connection.url,
            state: probe.ok ? "connected" : probe.reason,
            ...(connection.command === null
              ? {}
              : { command: commandLine(connection.command) }),
            ...(missing.length === 0 ? {} : { missingValues: missing }),
          });
        }
        return scrubbed(
          {
            status: "applied",
            message: `Imported ${results.length} ${results.length === 1 ? "connection" : "connections"}. For: ${chosen.label}.`,
            details: {
              for: chosen.label,
              imported: results,
              ...(applied.skipped.length === 0
                ? {}
                : { skipped: applied.skipped }),
            },
          },
          hidden,
        );
      } finally {
        opened.close();
      }
    },

    async update(context, request) {
      if (request.command !== undefined) {
        return updateCommand(context, { ...request, command: request.command });
      }
      const connection = inScope(context, request.connection);
      if (connection === null) return notFound(request.connection);
      const id = connection.id;
      const narrowed: string[] = [];
      if (request.thread?.override === "off") {
        service.setAccess(
          id,
          { kind: "thread", id: request.thread.threadId },
          "off",
        );
        narrowed.push(
          request.thread.threadId === context.threadId
            ? "switched off for this thread"
            : `switched off for thread ${request.thread.threadId}`,
        );
      }
      if (request.project?.override === "off") {
        service.setAccess(
          id,
          { kind: "project", id: request.project.projectId },
          "off",
        );
        narrowed.push(
          request.project.projectId === context.projectId
            ? "switched off for this project"
            : `switched off for project ${request.project.projectId}`,
        );
      }
      if (request.enabled === false && connection.enabled) {
        await service.update(id, { enabled: false });
        narrowed.push("switched off by default");
      }
      for (const tool of request.toolsOff ?? []) {
        service.setTool(id, tool, false);
        narrowed.push(`${tool} switched off`);
      }
      if (
        request.reviewToolChanges === true &&
        service.setToolReview(id, true, requestedBy(context))
      ) {
        narrowed.push("tool changes reviewed again");
      }

      const overrides = deps.overridesOf(id);
      const disabled = deps.disabledTools(id);
      const changes: UpdateChanges = {};
      if (
        request.name !== undefined &&
        request.name.trim() !== connection.name
      ) {
        changes.name = request.name.trim();
      }
      if (request.url !== undefined && request.url !== connection.url) {
        changes.url = request.url;
      }
      if (request.era !== undefined && request.era !== connection.era) {
        changes.era = request.era;
      }
      if (request.enabled === true && !connection.enabled)
        changes.enabled = true;
      if (
        request.homeProjectId !== undefined &&
        request.homeProjectId !== connection.homeProjectId
      ) {
        changes.homeProjectId = request.homeProjectId;
      }
      const secrets = sortedSpecs(request.secrets ?? []);
      if (secrets.length > 0) changes.secrets = secrets;
      if (request.clientCredentials !== undefined) {
        if (connection.command !== null) {
          return refused(
            `${connection.name} runs a command; client credentials are for remote servers.`,
          );
        }
        changes.clientCredentials = request.clientCredentials;
      }
      if (
        request.clearHeaders === true &&
        secrets.length === 0 &&
        connection.headerNames.length > 0
      ) {
        changes.clearHeaders = true;
      }
      if (request.thread !== undefined && request.thread.override !== "off") {
        const target = request.thread;
        const current = overrides.threads.find(
          (entry) => entry.threadId === target.threadId,
        );
        const now: Override =
          current === undefined ? null : current.enabled ? "on" : "off";
        if (now !== target.override) changes.thread = target;
      }
      if (request.project !== undefined && request.project.override !== "off") {
        const target = request.project;
        const current = overrides.projects.find(
          (entry) => entry.projectId === target.projectId,
        );
        const now: Override =
          current === undefined ? null : current.enabled ? "on" : "off";
        if (now !== target.override) changes.project = target;
      }
      const toolsOn = [...new Set(request.toolsOn ?? [])]
        .filter((tool) => disabled.has(tool))
        .sort();
      if (toolsOn.length > 0) changes.toolsOn = toolsOn;
      if (request.reviewToolChanges === false && service.reviewing(id)) {
        changes.toolReview = false;
      }

      const after = service.get(id);
      if (Object.keys(changes).length === 0) {
        return {
          status: narrowed.length === 0 ? "unchanged" : "applied",
          message:
            narrowed.length === 0
              ? `Nothing to change on ${after.name}.`
              : `${after.name}: ${narrowed.join(", ")}.`,
          details: stateOf(context, after),
        };
      }

      const duplicate = duplicateName(secrets.map((spec) => spec.name));
      if (duplicate !== null) {
        return refused(`The header "${duplicate}" is declared twice.`);
      }
      const check = connectionUpdateSchema.safeParse({
        ...(changes.name === undefined ? {} : { name: changes.name }),
        ...(changes.url === undefined ? {} : { url: changes.url }),
        ...(changes.homeProjectId === undefined
          ? {}
          : { homeProjectId: changes.homeProjectId }),
      });
      if (!check.success) return refused(firstIssue(check.error));
      const headerCheck = headersSchema.safeParse(
        Object.fromEntries(secrets.map((spec) => [spec.name, "x"])),
      );
      if (!headerCheck.success) return refused(firstIssue(headerCheck.error));
      for (const tool of changes.toolsOn ?? []) {
        if (tool.length === 0) return refused("A tool name is empty.");
      }

      const proposal: Proposal = {
        kind: "update",
        requestedBy: requestedBy(context),
        connection: snapshotOf(after),
        changes,
      };
      const rows: CardRow[] = [];
      const transcript: string[] = [];
      if (changes.name !== undefined) {
        rows.push(row("Name", `${after.name} → ${changes.name}`));
        transcript.push(`Name: ${after.name} → ${changes.name}`);
      }
      if (changes.url !== undefined) {
        rows.push(
          row("Address", changes.url, {
            mono: true,
            detail: `Now ${after.url}. Its sign-in is forgotten.`,
          }),
        );
        transcript.push(`Address: ${maskAddress(changes.url)}`);
      } else {
        rows.push(row("Address", after.url, { mono: true }));
      }
      if (changes.era !== undefined) {
        rows.push(row("Protocol", changes.era));
        transcript.push(`Protocol: ${changes.era}`);
      }
      if (changes.secrets !== undefined) {
        const value =
          changes.secrets.length === 1
            ? "A new API key, which you enter next"
            : `${changes.secrets.length} new keys, which you enter next`;
        rows.push(
          row("Key", value, {
            detail: `Sent as the ${changes.secrets.map((spec) => spec.name).join(", ")} ${changes.secrets.length === 1 ? "header" : "headers"}.`,
          }),
        );
        transcript.push(
          `Key: ${changes.secrets.map((spec) => spec.name).join(", ")}`,
        );
      }
      if (changes.clientCredentials !== undefined) {
        const machine = machineRow(changes.clientCredentials);
        rows.push(machine);
        transcript.push(`Sign-in: ${machine.value}`);
      }
      if (changes.clearHeaders === true) {
        rows.push(
          row("Headers", "Delete every stored header", {
            detail: after.headerNames.join(", "),
          }),
        );
        transcript.push("Headers: delete every stored header");
      }
      if (changes.homeProjectId !== undefined) {
        const home = await homeLabel(context, changes.homeProjectId);
        rows.push(row("Where it exists", home.value, { detail: home.detail }));
        transcript.push(`Where it exists: ${home.value}`);
      }
      if (changes.enabled === true) {
        rows.push(
          row("Default", "On", {
            detail:
              "Every project in its home gets it unless switched off there.",
          }),
        );
        transcript.push("Default: on");
      }
      if (changes.thread !== undefined) {
        const label =
          changes.thread.threadId === context.threadId
            ? "This thread"
            : `Thread ${changes.thread.threadId}`;
        const value =
          changes.thread.override === "on" ? "On" : "Follow its project";
        rows.push(row(label, value));
        transcript.push(`${label}: ${value}`);
      }
      if (changes.project !== undefined) {
        const name =
          (await deps.projectName(changes.project.projectId)) ??
          changes.project.projectId;
        const label =
          changes.project.projectId === context.projectId
            ? `This project (${name})`
            : `Project ${name}`;
        const value =
          changes.project.override === "on" ? "On" : "Follow the default";
        rows.push(
          row(label, value, {
            detail: "Every thread in the project is affected.",
          }),
        );
        transcript.push(`${label}: ${value}`);
      }
      if (changes.toolsOn !== undefined) {
        rows.push(
          row("Turn on tools", changes.toolsOn.join(", "), {
            mono: true,
            detail:
              "Someone switched these off. They come back for every agent.",
          }),
        );
        transcript.push(`Turn on tools: ${changes.toolsOn.join(", ")}`);
      }
      if (changes.toolReview === false) {
        rows.push(
          row("Review tool changes", "Off", {
            detail:
              "Agents get tools the server adds or changes at once, with nobody checking them first. Changes waiting now are approved.",
          }),
        );
        transcript.push("Review tool changes: off");
      }
      const card: Card = {
        title: `Change ${after.name}?`,
        summary: `change ${after.name}`,
        rows,
        transcript,
        warnings:
          changes.url === undefined ? [] : credentialWarnings(changes.url),
        approveLabel: "Apply",
        destructive: false,
      };
      const opened = openProposal(context, `connection:${id}`, proposal);
      try {
        const approval = await approve(
          context,
          opened,
          card,
          request.reason ?? null,
        );
        if (!approval.ok) {
          const declined = approval.outcome;
          return narrowed.length === 0
            ? declined
            : {
                ...declined,
                message: `${declined.message} Already done without asking: ${narrowed.join(", ")}.`,
              };
        }
        const current = snapshotOf(service.get(id));
        if (digestOf(current) !== digestOf(proposal.connection)) {
          return refused(
            `${after.name} changed after the person was asked. Nothing was applied; ask again.`,
          );
        }
        let keys: Record<string, string> | undefined;
        let hidden: string[] = [];
        if (changes.secrets !== undefined) {
          const entered = await askSecrets(context, opened, {
            connectionName: after.name,
            description: `It goes to ${hostOf(changes.url ?? after.url)} only; the agent never sees it.`,
            specs: changes.secrets,
            digest: opened.digest,
          });
          if (!entered.ok) return entered.outcome;
          hidden = entered.hidden;
          keys = entered.values;
        }
        const headers = changes.clearHeaders === true ? {} : undefined;
        const update = {
          ...(changes.name === undefined ? {} : { name: changes.name }),
          ...(changes.url === undefined ? {} : { url: changes.url }),
          ...(changes.era === undefined ? {} : { era: changes.era }),
          ...(changes.enabled === undefined ? {} : { enabled: true }),
          ...(changes.homeProjectId === undefined
            ? {}
            : { homeProjectId: changes.homeProjectId }),
          ...(headers === undefined ? {} : { headers }),
        };
        let updated = after;
        if (Object.keys(update).length > 0) {
          updated = await service.update(id, update);
        }
        if (changes.thread !== undefined) {
          updated = service.setAccess(
            id,
            { kind: "thread", id: changes.thread.threadId },
            changes.thread.override,
          );
        }
        if (changes.project !== undefined) {
          updated = service.setAccess(
            id,
            { kind: "project", id: changes.project.projectId },
            changes.project.override,
          );
        }
        if (keys !== undefined) {
          updated = await service.setHeaderValues(id, keys);
        }
        for (const tool of changes.toolsOn ?? []) {
          updated = service.setTool(id, tool, true);
        }
        let note = "";
        if (changes.clientCredentials !== undefined) {
          const machine = await signInAsMachine(context, opened, {
            connectionId: id,
            connectionName: updated.name,
            url: updated.url,
            kind: changes.clientCredentials,
            digest: opened.digest,
          });
          if (!machine.ok) return machine.outcome;
          hidden = [...hidden, ...machine.hidden];
          note = machineNote(updated.name, machine);
          updated = service.get(id);
        }
        if (changes.toolReview === false) {
          service.setToolReview(id, false, "user:card");
          updated = service.get(id);
        }
        const lead = `Changed ${updated.name}${narrowed.length === 0 ? "" : ` and ${narrowed.join(", ")}`}.${note}`;
        if (
          changes.url !== undefined ||
          headers !== undefined ||
          keys !== undefined ||
          changes.clientCredentials !== undefined
        ) {
          return scrubbed(
            await report(context, updated, await service.test(id), lead),
            hidden,
          );
        }
        return {
          status: "applied",
          message: lead,
          details: stateOf(context, updated),
        };
      } finally {
        opened.close();
      }
    },

    async remove(context, request) {
      const connection = inScope(context, request.connection);
      if (connection === null) return notFound(request.connection);
      const proposal: Proposal = {
        kind: "remove",
        requestedBy: requestedBy(context),
        connection: snapshotOf(connection),
      };
      const home = await homeLabel(context, connection.homeProjectId);
      const stored = [
        ...(connection.headerNames.length === 0
          ? []
          : [
              `its stored ${connection.headerNames.length === 1 ? "header" : "headers"} (${connection.headerNames.join(", ")})`,
            ]),
        ...(connection.signIn === null ? [] : ["its sign-in"]),
        "its switches",
      ];
      const card: Card = {
        title: `Remove ${connection.name}?`,
        summary: `remove ${connection.name}`,
        rows: [
          row("Address", connection.url, { mono: true }),
          row("Used by", home.value, { detail: home.detail }),
          row("Also deleted", stored.join(", ")),
        ],
        transcript: [
          `Address: ${maskAddress(connection.url)}`,
          `Used by: ${home.value}`,
        ],
        warnings: [],
        approveLabel: "Remove",
        destructive: true,
      };
      const opened = openProposal(
        context,
        `connection:${connection.id}`,
        proposal,
      );
      try {
        const approval = await approve(
          context,
          opened,
          card,
          request.reason ?? null,
          null,
          { withoutCard: connection.homeProjectId === context.projectId },
        );
        if (!approval.ok) return approval.outcome;
        const current = service
          .list()
          .find((candidate) => candidate.id === connection.id);
        if (
          current === undefined ||
          digestOf(snapshotOf(current)) !== digestOf(proposal.connection)
        ) {
          return refused(
            `${connection.name} changed after the person was asked. Nothing was removed; ask again.`,
          );
        }
        const removed = await service.remove(connection.id);
        return {
          status: "applied",
          message: `Removed ${removed.name} (${removed.slug}).${approval.asked ? "" : ` ${WITHOUT_CARD}`}`,
          details: { removed: removed.slug },
        };
      } finally {
        opened.close();
      }
    },

    async reviewTools(context, request) {
      const connection = inScope(context, request.connection);
      if (connection === null) return notFound(request.connection);
      const waiting = await service.toolChanges(connection.id);
      const wanted = request.tools;
      const missing = (wanted ?? []).filter(
        (tool) => !waiting.some((change) => change.tool === tool),
      );
      if (missing.length > 0) {
        return refused(
          `${connection.name} has no change waiting for review for ${missing.join(", ")}.`,
        );
      }
      const chosen = waiting.filter(
        (change) => wanted === null || wanted.includes(change.tool),
      );
      if (chosen.length === 0) {
        return {
          status: "unchanged",
          message: `${connection.name} has no tool changes waiting for review.`,
        };
      }
      const approving = request.decision === "approve";
      const proposal: Proposal = {
        kind: "review-tools",
        requestedBy: requestedBy(context),
        connectionId: connection.id,
        decision: request.decision,
        picks: chosen.map((change) => ({
          tool: change.tool,
          digest: change.digest,
        })),
      };
      const count =
        chosen.length === 1 ? "1 tool change" : `${chosen.length} tool changes`;
      const shown = chosen.slice(0, REVIEW_ROWS);
      const rows = shown.map((change) => {
        const text = change.after?.description;
        const line =
          typeof text === "string" ? (text.trim().split("\n")[0] ?? "") : "";
        return row(
          change.tool,
          change.kind === "new" ? "New tool" : "Changed",
          {
            detail: line === "" ? null : clamp(line, REASON_MAX),
          },
        );
      });
      if (chosen.length > shown.length) {
        rows.push(row("And", `${chosen.length - shown.length} more`));
      }
      const card: Card = {
        title: approving
          ? `Approve ${count} from ${connection.name}?`
          : `Keep ${count} from ${connection.name} hidden?`,
        summary: approving
          ? `approve ${count} from ${connection.name}`
          : `keep ${count} from ${connection.name} hidden`,
        rows,
        transcript: chosen.map(
          (change) =>
            `${change.tool}: ${change.kind === "new" ? "new tool" : "changed"}`,
        ),
        warnings: approving
          ? [
              `Every agent that can use ${connection.name} gets these tools as they are now. This card shows a summary only: read the whole change in Settings → MCP connections → ${connection.name} → Tools first.`,
            ]
          : [],
        approveLabel: approving ? "Approve" : "Keep hidden",
        destructive: false,
      };
      const opened = openProposal(context, `review:${connection.id}`, proposal);
      try {
        const approval = await approve(
          context,
          opened,
          card,
          request.reason ?? null,
        );
        if (!approval.ok) return approval.outcome;
        const applied = service.reviewTools(
          connection.id,
          request.decision,
          proposal.picks,
          "user:card",
        ).tools;
        const skipped = proposal.picks
          .map((pick) => pick.tool)
          .filter((tool) => !applied.includes(tool));
        const done = approving ? "Approved" : "Kept hidden";
        return {
          status: applied.length === 0 ? "refused" : "applied",
          message:
            applied.length === 0
              ? `${connection.name} changed these tools again after the person was asked. Nothing changed; ask again.`
              : `${done}: ${applied.join(", ")}.${skipped.length === 0 ? "" : ` ${skipped.join(", ")} changed again after the person was asked and still waits for review.`}`,
          details: { connection: connection.slug, tools: applied },
        };
      } finally {
        opened.close();
      }
    },

    async signIn(context, request) {
      const connection = inScope(context, request.connection);
      if (connection === null) return notFound(request.connection);
      if (managementOf(context) === "off") return refused(MANAGEMENT_OFF);
      if (deps.signInPrompt === null) {
        return refused(
          `bb cannot show a sign-in card here yet. Ask the person to sign in to ${connection.name} under Settings → MCP connections, or run \`bb mcp-gateway sign-in ${connection.slug}\` and give them the address it prints.`,
        );
      }
      if (connection.signIn !== null && !connection.signIn.needsMoreAccess) {
        return {
          status: "unchanged",
          message: `${connection.name} is already signed in.`,
          details: { connection: connection.slug },
        };
      }
      const answer = await deps.signInPrompt.ask({
        threadId: context.threadId,
        connectionId: connection.id,
        reason: request.reason ?? null,
        need:
          connection.signIn?.needsMoreAccess === true
            ? "more_access"
            : "sign_in",
        signal: context.signal,
      });
      if (answer === "declined") {
        return {
          status: "declined",
          message: `The person did not sign in to ${connection.name}.`,
          details: { connection: connection.slug },
        };
      }
      return report(
        context,
        service.get(connection.id),
        await service.test(connection.id),
        `Signed in to ${connection.name}.`,
      );
    },
  };
}
