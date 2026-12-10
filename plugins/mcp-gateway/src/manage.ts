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
} from "./cards.js";
import type {
  ApprovalPayload,
  AudiencePicker,
  CardRow,
  ProjectsChoice,
  SecretPayload,
  ThreadsChoice,
} from "./cards.js";
import {
  connectionUpdateSchema,
  headersSchema,
  newConnectionSchema,
} from "./connections.js";
import type { EraPreference } from "./connections.js";
import type { FoundServer, ImportService } from "./import/contract.js";
import { answeredByAgent } from "./person.js";
import { credentialWarnings, digestOf, maskAddress } from "./proposal.js";
import { APPROVAL_RENDERER_ID, SECRET_RENDERER_ID } from "./renderer-ids.js";
import type { SignInPrompt } from "./sign-in-card.js";
import type {
  Connection,
  ConnectionProbe,
  ConnectionService,
} from "./service.js";
import { keyHeaderValue } from "./service.js";

export type { SignInPrompt };

export const secretSpecSchema = z.strictObject({
  kind: z.literal("header"),
  name: z.string().min(1).max(128),
  description: z.string().trim().min(1).max(200),
});
export type SecretSpec = z.infer<typeof secretSpecSchema>;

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

export interface AddRequest {
  name: string;
  url: string;
  slug?: string;
  secrets?: SecretSpec[];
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
  name?: string;
  url?: string;
  era?: EraPreference;
  enabled?: boolean;
  homeProjectId?: string | null;
  secrets?: SecretSpec[];
  clearHeaders?: boolean;
  thread?: { threadId: string; override: Override };
  project?: { projectId: string; override: Override };
  toolsOn?: string[];
  toolsOff?: string[];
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
  clearHeaders?: true;
  thread?: { threadId: string; override: Override };
  project?: { projectId: string; override: Override };
  toolsOn?: string[];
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
  | { kind: "remove"; requestedBy: string; connection: Snapshot };

interface Card {
  title: string;
  summary: string;
  rows: CardRow[];
  transcript: string[];
  warnings: string[];
  approveLabel: string;
  destructive: boolean;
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
  | { ok: true; digest: string }
  | { ok: false; outcome: ManageOutcome };

interface OpenProposal {
  id: string;
  digest: string;
  signal: AbortSignal;
  superseded(): boolean;
  close(): void;
}

const APPROVAL_TIMEOUT_MS = 30 * 60_000;
const SECRET_TIMEOUT_MS = 15 * 60_000;
const LABEL_MAX = 80;
const REASON_MAX = 300;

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
    headerNames: [...server.headerNames].sort(),
    needsValues: [...server.needsValues].sort(),
  };
}

function listFound(server: FoundServer): Record<string, unknown> {
  return {
    name: server.name,
    key: server.key,
    from: server.agent,
    path: server.path,
    transport: server.transport,
    url: server.url,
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
  ): Promise<Approval> => {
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
    };
    const result = await ui.requestInput(
      {
        threadId: context.threadId,
        rendererId: APPROVAL_RENDERER_ID,
        title: clamp(card.title),
        payload,
        timeoutMs: approvalTimeoutMs,
        experimental_personOnly: true,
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
    const byAgent = answeredByAgent(result, card.summary);
    if (byAgent !== null) return no(refused(byAgent));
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
    return { ok: true, digest };
  };

  const askSecrets = async (
    context: ManageContext,
    proposal: OpenProposal,
    input: {
      connectionName: string;
      url: string;
      specs: SecretSpec[];
      digest: string;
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
        specs.length === 1 && first !== undefined
          ? first.description
          : `Keys for ${input.connectionName}`,
      description: `It goes to ${hostOf(input.url)} only; the agent never sees it.`,
      fields: specs.map((spec) => ({
        name: spec.name,
        description: specs.length === 1 ? null : spec.description,
        placeholder: keyPlaceholder(spec.name),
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
        experimental_personOnly: true,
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
    const byAgent = answeredByAgent(result, what);
    if (byAgent !== null) return { ok: false, outcome: refused(byAgent) };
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
      const value = entered[spec.name];
      if (value !== undefined) values[spec.name] = value;
    }
    return {
      ok: true,
      values,
      hidden: Object.entries(values).flatMap(([name, value]) => [
        value,
        keyHeaderValue(name, value),
      ]),
    };
  };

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
    const state = current.ok
      ? "connected"
      : current.reason === "needs_sign_in"
        ? "needs_sign_in"
        : "unreachable";
    const next = current.ok
      ? `It answers with ${toolNames.length} ${toolNames.length === 1 ? "tool" : "tools"} for this thread; call them with bb_mcp_call_tool.`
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
        url: connection.url,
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

  return {
    async add(context, request) {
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
          ...reach,
        }),
      );
      const proposal = audience.initial;
      const signIn =
        secrets.length === 0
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
        let headers: Record<string, string> = {};
        let hidden: string[] = [];
        if (approved.secrets.length > 0) {
          const entered = await askSecrets(context, opened, {
            connectionName: approved.name,
            url: approved.url,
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
        const outcome = await report(
          context,
          connection,
          probe,
          `Added ${connection.name} as ${connection.slug}. For: ${chosen.label}.`,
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
            row(entry.name, entry.url ?? entry.transport, {
              mono: entry.url !== null,
              detail: [
                `From ${entry.agent}, ${entry.path}`,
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
              `${entry.name}: ${entry.url === null ? entry.transport : maskAddress(entry.url)}`,
          ),
        ],
        warnings: entries.flatMap((entry) =>
          entry.url === null
            ? []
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
              entry === undefined || added.connection.url !== entry.url,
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
              url: connection.url,
              specs: added.needsValues.map((name) => ({
                kind: "header" as const,
                name,
                description: `${name} for ${connection.name}`,
              })),
              digest: approval.digest,
            });
            if (entered.ok) {
              hidden.push(...entered.hidden);
              connection = await service.setHeaderValues(
                connection.id,
                entered.values,
              );
            } else {
              missing = added.needsValues;
            }
          }
          const probe = await service.test(connection.id);
          results.push({
            connection: connection.slug,
            name: connection.name,
            url: connection.url,
            state: probe.ok
              ? "connected"
              : probe.reason === "needs_sign_in"
                ? "needs_sign_in"
                : "unreachable",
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
            url: changes.url ?? after.url,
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
        const lead = `Changed ${updated.name}${narrowed.length === 0 ? "" : ` and ${narrowed.join(", ")}`}.`;
        if (
          changes.url !== undefined ||
          headers !== undefined ||
          keys !== undefined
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
          message: `Removed ${removed.name} (${removed.slug}).`,
          details: { removed: removed.slug },
        };
      } finally {
        opened.close();
      }
    },

    async signIn(context, request) {
      const connection = inScope(context, request.connection);
      if (connection === null) return notFound(request.connection);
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
