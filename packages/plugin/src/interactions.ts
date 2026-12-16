import type { AgentTool } from "./agents.js";
import { defineService, local } from "./contract.js";
import type { Json } from "./schema.js";

type Presentation = NonNullable<AgentTool<unknown>["presentation"]>;
export type InteractionPresentation = Required<
  Pick<Presentation, "label" | "icon">
> &
  Presentation & {
    title?: string;
    detail?: string;
    badge?: {
      glyph: string;
      label: string;
      hint: string;
      tone: "neutral" | "destructive";
    };
  };
type Permissions = {
  network: { enabled: boolean | null } | null;
  fileSystem: { read: string[]; write: string[] } | null;
};
type CommandAction =
  | { type: "read"; command: string; name: string; path: string }
  | { type: "listFiles"; command: string; path: string | null }
  | {
      type: "search";
      command: string;
      query: string | null;
      path: string | null;
    }
  | { type: "unknown"; command: string };
type Subject = { itemId: string } & (
  | {
      kind: "command";
      command: string;
      cwd: string | null;
      actions: CommandAction[];
      sessionGrant: Permissions | null;
    }
  | {
      kind: "file_change";
      writeScope: string | null;
      sessionGrant: Permissions | null;
    }
  | {
      kind: "permission_grant";
      toolName: string | null;
      permissions: Permissions;
    }
  | { kind: "plan"; plan: string; planFilePath: string | null }
  | { kind: "tool_use"; tool: string; presentation: InteractionPresentation }
);
type Approval =
  | {
      decision: "allow_once" | "allow_for_session";
      grantedPermissions: Permissions | null;
    }
  | { decision: "deny" };
export type Question = {
  id: string;
  prompt: string;
  shortLabel?: string;
  multiSelect: boolean;
  options?: { value: string; label: string; description?: string }[];
  allowFreeText: boolean;
  required: boolean;
};
type Answer = {
  kind: "user_answer";
  answers: Record<string, { selected: string[]; freeText?: string }>;
};
type Reply = { kind: "request_answer"; value: Json };
export type Resolution = Approval | Answer | Reply;
export type Submission = { title?: string; detail?: string; payload?: Json };
type Provider = {
  providerId: string;
  providerThreadId: string;
  providerRequestId: string;
};
type ProviderInteraction<Payload, Result> = Provider & {
  turnId: string;
  origin?: { kind: "provider" } & Provider;
  payload: Payload;
  resolution: Result | null;
};
export type Interaction = {
  id: string;
  threadId: string;
  status: "pending" | "resolving" | "resolved" | "interrupted";
  statusReason: string | null;
  createdAt: number;
  expiresAt?: number | null;
  resolvedAt: number | null;
} & (
  | ProviderInteraction<
      {
        kind: "approval";
        subject: Subject;
        reason: string | null;
        availableDecisions: Approval["decision"][];
      },
      Approval
    >
  | ProviderInteraction<
      { kind: "user_question"; questions: Question[] },
      Answer
    >
  | ProviderInteraction<
      { kind: `${string}/${string}`; title: string; data: Json },
      Reply
    >
  | {
      turnId: string | null;
      origin: { kind: "plugin"; pluginId: string; rendererId: string };
      payload: {
        kind: "plugin";
        title: string;
        data: Json;
        presentation?: InteractionPresentation;
      };
      resolution: { kind: "plugin_submitted"; description?: Submission } | null;
    }
);
export type InputForm = {
  rendererId: string;
  title: string;
  payload: Json;
  timeoutMs?: number;
  presentation?: Presentation;
  describeSubmission?(value: Json): Submission | Promise<Submission>;
};
export type FormResult =
  | { outcome: "submitted"; value: Json }
  | {
      outcome: "cancelled";
      reason:
        | "user"
        | "request-aborted"
        | "thread-stopped"
        | "thread-deleted"
        | "plugin-disposed"
        | "server-restarted"
        | "timeout";
    };

export const Interactions = defineService("interactions", {
  list: local<
    (threadId: string, signal?: AbortSignal) => Promise<Interaction[]>
  >(),
  get: local<
    (
      threadId: string,
      interactionId: string,
      signal?: AbortSignal,
    ) => Promise<Interaction>
  >(),
  resolve:
    local<
      (
        threadId: string,
        interactionId: string,
        resolution: Resolution,
      ) => Promise<Interaction>
    >(),
  respond:
    local<
      (
        threadId: string,
        interactionId: string,
        value: Json,
      ) => Promise<Interaction>
    >(),
  cancel:
    local<(threadId: string, interactionId: string) => Promise<Interaction>>(),
});
export const InteractionForms = defineService("interactions/forms", {
  request:
    local<
      (
        threadId: string,
        input: InputForm,
        signal?: AbortSignal,
      ) => Promise<FormResult>
    >(),
});

export type MentionTrigger = "@" | "#" | "$" | "!" | "~";
export interface MentionSearch {
  trigger: MentionTrigger;
  query: string;
  projectId: string | null;
  threadId: string | null;
  signal: AbortSignal;
}
export interface MentionItem {
  id: string;
  title: string;
  subtitle?: string;
  icon?: string;
}
export interface MentionContext {
  context: string;
  images?: readonly (
    | { type: "image"; url: string; context?: string }
    | { type: "localImage"; path: string; context?: string }
  )[];
}
export interface MentionProvider {
  id: string;
  label: string;
  triggers?: readonly MentionTrigger[];
  search(call: MentionSearch): MentionItem[] | Promise<MentionItem[]>;
  resolve(itemId: string): MentionContext | Promise<MentionContext>;
}
export const Mentions = defineService("interactions/mentions", {
  register: local<(provider: MentionProvider) => void>(),
});
