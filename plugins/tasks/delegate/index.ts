import { createHash } from "node:crypto";
import {
  experimental_BbHttpError,
  type BbPluginApi,
  type PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type {
  Attachment,
  Comment,
  DelegationAttempt,
  Preset,
  Project,
  Task,
  TasksStore,
  TaskThreadLiveStatus,
} from "../db";
import {
  invalidateComments,
  invalidateTaskChanged,
  invalidateThreads,
  type TasksApiStore,
} from "../api";
import {
  presetPermissionModeSchema,
  presetReasoningLevelSchema,
  presetServiceTierSchema,
} from "../shared/contract";
import { errorMessage } from "../shared/errors";
import { truncateToWidth } from "../shared/text-measure";
import { delegationRpcContract } from "./contract";

const MAX_DELEGATED_THREAD_TITLE_WIDTH = 120;
const SYSTEM_AUTHOR_NAME = "Tasks";
const MANUAL_PRESET_NAME = "Attached";

const presetExecutionSchema = z
  .object({
    providerId: z.string().trim().min(1),
    model: z.string().trim().min(1),
    reasoningLevel: presetReasoningLevelSchema,
    serviceTier: presetServiceTierSchema.nullable(),
    permissionMode: presetPermissionModeSchema,
  })
  .strict();

type DelegationErrorCode = "project_not_linked" | "spawn_target_invalid";

class DelegationError extends Error {
  constructor(
    readonly code: DelegationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DelegationError";
  }
}

interface SeedPromptInput {
  task: Task;
  project: Project;
  subtasks: readonly Task[];
  attachments: readonly Pick<Attachment, "id" | "fileName">[];
  recentComments: readonly Comment[];
  presetInstructions: string;
  extraInstructions?: string;
}

function markdownSection(title: string, body: string): string {
  return `## ${title}\n\n${body}`;
}

function formatSubtasks(subtasks: readonly Task[]): string {
  if (subtasks.length === 0) return "None.";
  return subtasks
    .map((subtask) => `- ${subtask.key} · ${subtask.title} (${subtask.status})`)
    .join("\n");
}

function formatAttachments(
  attachments: readonly Pick<Attachment, "id" | "fileName">[],
): string {
  if (attachments.length === 0) return "None.";
  return attachments
    .map(
      (attachment) =>
        `- ${attachment.fileName} · ${attachment.id}\n` +
        `  Fetch with: bb tasks attachment get ${attachment.id} --out <path>`,
    )
    .join("\n");
}

function formatComments(comments: readonly Comment[]): string {
  if (comments.length === 0) return "None.";
  return comments
    .map(
      (comment) =>
        `### ${comment.authorName} · ${comment.kind} · ${comment.createdAt}\n\n${comment.body}`,
    )
    .join("\n\n");
}

export function buildSeedPrompt(input: SeedPromptInput): string {
  const sections = [
    `# ${input.task.key} · ${input.task.title}`,
    markdownSection(
      "Description",
      input.task.description.trim() || "No description provided.",
    ),
    markdownSection(
      "Project context",
      `- Name: ${input.project.name}\n- Linked bb project: ${input.project.linkedBbProjectId ?? "Not linked"}`,
    ),
    markdownSection("Sub-tasks", formatSubtasks(input.subtasks)),
    markdownSection("Attachments", formatAttachments(input.attachments)),
    markdownSection("Recent comments", formatComments(input.recentComments)),
    markdownSection(
      "Report-back contract",
      `You are working on task ${input.task.key}. Use the bb tasks CLI: comment substantive updates (bb tasks comment ${input.task.key} --body ...), attach result artifacts, set status when done (bb tasks update ${input.task.key} --status in_review) or explain blockage in a comment. Your thread is already attached to the task.`,
    ),
  ];

  if (input.presetInstructions.trim()) {
    sections.push(
      markdownSection("Preset instructions", input.presetInstructions.trim()),
    );
  }
  if (input.extraInstructions?.trim()) {
    sections.push(
      markdownSection(
        "Additional instructions",
        input.extraInstructions.trim(),
      ),
    );
  }

  return `${sections.join("\n\n")}\n`;
}

function delegatedThreadTitle(task: Task): string {
  return truncateToWidth(
    `${task.key} · ${task.title}`,
    MAX_DELEGATED_THREAD_TITLE_WIDTH,
  );
}

function requireTask(store: TasksStore, taskId: string): Task {
  const task = store.getTask(taskId);
  if (!task) throw new Error(`Task not found: ${taskId}`);
  return task;
}

function requireProject(store: TasksStore, projectId: string): Project {
  const project = store.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  return project;
}

function requirePreset(store: TasksStore, presetId: string): Preset {
  const preset = store.getPreset(presetId);
  if (!preset) throw new Error(`Preset not found: ${presetId}`);
  return preset;
}

function requireLinkedBbProject(project: Project): string {
  if (project.linkedBbProjectId) return project.linkedBbProjectId;
  throw new DelegationError(
    "project_not_linked",
    `Task project "${project.name}" is not linked to a bb project`,
  );
}

function collectAttachments(
  store: TasksStore,
  taskId: string,
  comments: readonly Comment[],
): Attachment[] {
  const attachments = new Map<string, Attachment>();
  for (const attachment of store.listAttachmentsForTask(taskId)) {
    attachments.set(attachment.id, attachment);
  }
  for (const comment of comments) {
    for (const attachment of store.listAttachmentsForComment(comment.id)) {
      attachments.set(attachment.id, attachment);
    }
  }
  return [...attachments.values()];
}

type SpawnEnvironment = Parameters<
  BbPluginApi["sdk"]["threads"]["spawn"]
>[0]["environment"];

async function presetSpawnEnvironment(
  bb: BbPluginApi,
  preset: Preset,
): Promise<SpawnEnvironment> {
  if (preset.environmentKind === "project-default") {
    return { type: "project-default" };
  }

  const hostId =
    preset.machineId ?? (await bb.sdk.system.config()).primaryHostId;
  if (hostId === null) {
    throw new DelegationError(
      "spawn_target_invalid",
      "Could not create a worktree because BB has no default machine",
    );
  }
  return {
    type: "host",
    hostId,
    workspace: {
      type: "managed-worktree",
      baseBranch:
        preset.baseBranch === null
          ? { kind: "default" }
          : { kind: "named", name: preset.baseBranch },
    },
  };
}

const SPAWN_TARGET_ERROR_CODES = new Set([
  "host_not_found",
  "host_unavailable",
  "invalid_request",
  "project_unavailable",
  "unsupported_host",
  "workspace_unavailable",
]);

function mapSpawnTargetError(error: unknown, preset: Preset): never {
  if (
    preset.environmentKind === "new-worktree" &&
    error instanceof experimental_BbHttpError &&
    error.code !== null &&
    SPAWN_TARGET_ERROR_CODES.has(error.code)
  ) {
    const machine = preset.machineId ?? "the default machine";
    const branch = preset.baseBranch ?? "the default branch";
    const detail = error.message.replace(/^HTTP \d+:\s*/u, "");
    throw new DelegationError(
      "spawn_target_invalid",
      `Could not create a worktree on ${machine} from ${branch}: ${detail}`,
    );
  }
  throw error;
}

export function createSystemComment(
  store: TasksStore,
  input: {
    taskId: string;
    presetName: string;
    threadId: string;
    body: string;
  },
): void {
  store.createComment({
    taskId: input.taskId,
    kind: "system",
    authorName: SYSTEM_AUTHOR_NAME,
    presetName: input.presetName,
    threadId: input.threadId,
    body: input.body,
  });
}

type SdkThread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;

function taskThreadLiveStatus(thread: SdkThread): TaskThreadLiveStatus {
  if (thread.deletedAt != null) return "completed";
  switch (thread.status) {
    case "pending":
    case "starting":
      return "starting";
    case "active":
    case "stopping":
      return "working";
    case "idle":
      return "idle";
    case "error":
      return "failed";
  }
}

const inFlightDelegations = new WeakMap<
  TasksApiStore,
  Map<string, Promise<{ threadId: string }>>
>();

function storeInFlightDelegations(
  store: TasksApiStore,
): Map<string, Promise<{ threadId: string }>> {
  let map = inFlightDelegations.get(store);
  if (map === undefined) {
    map = new Map();
    inFlightDelegations.set(store, map);
  }
  return map;
}

function delegationPayloadHash(input: {
  taskId: string;
  presetId: string;
  extraInstructions?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.taskId,
        input.presetId,
        input.extraInstructions ?? null,
      ]),
    )
    .digest("hex");
}

function unknownAttemptError(attempt: DelegationAttempt): Error {
  const detail = attempt.errorMessage ? ` (${attempt.errorMessage})` : "";
  return new Error(
    `Previous dispatch attempt "${attempt.attemptId}" may have already spawned a worker and its outcome is unknown${detail}; inspect attached threads before starting a new dispatch`,
  );
}

async function resolveExistingAttempt(
  store: TasksApiStore,
  attempt: DelegationAttempt,
  payloadHash: string,
): Promise<{ threadId: string }> {
  if (attempt.payloadHash !== payloadHash) {
    throw new Error(
      `Attempt "${attempt.attemptId}" was already used with different dispatch parameters`,
    );
  }
  if (attempt.status === "completed" && attempt.threadId !== null) {
    return { threadId: attempt.threadId };
  }
  if (attempt.status === "unknown") {
    throw unknownAttemptError(attempt);
  }
  const inFlight = storeInFlightDelegations(store).get(attempt.attemptId);
  if (inFlight !== undefined) {
    return await inFlight;
  }
  const marked = store.tasks.markDelegationAttemptUnknown(
    attempt.attemptId,
    "Previous dispatch attempt did not finish before reload",
  );
  throw unknownAttemptError(marked);
}

export function handlers(
  bb: BbPluginApi,
  store: TasksApiStore,
): PluginRpcHandlers<typeof delegationRpcContract> {
  return {
    async delegate(input) {
      const attemptId = input.attemptId;
      const payloadHash =
        attemptId !== undefined ? delegationPayloadHash(input) : null;

      if (attemptId !== undefined && payloadHash !== null) {
        const existing = store.tasks.getDelegationAttempt(attemptId);
        if (existing !== null) {
          return await resolveExistingAttempt(store, existing, payloadHash);
        }
      }

      const task = requireTask(store.tasks, input.taskId);
      const project = requireProject(store.tasks, task.projectId);
      const linkedBbProjectId = requireLinkedBbProject(project);
      const preset = requirePreset(store.tasks, input.presetId);
      const comments = store.tasks.listComments(task.id);
      const recentComments = comments.slice(-5);
      const title = delegatedThreadTitle(task);
      const execution = presetExecutionSchema.parse({
        providerId: preset.providerId,
        model: preset.modelId,
        reasoningLevel: preset.reasoningLevel,
        serviceTier: preset.serviceTier,
        permissionMode: preset.permissionMode,
      });
      const prompt = buildSeedPrompt({
        task,
        project,
        subtasks: store.tasks.listSubtasks(task.id),
        attachments: collectAttachments(store.tasks, task.id, comments),
        recentComments,
        presetInstructions: preset.instructions,
        extraInstructions: input.extraInstructions,
      });

      const environment = await presetSpawnEnvironment(bb, preset);

      const executeSpawnAndCommit = async (
        claimedAttemptId: string | undefined,
      ): Promise<{ threadId: string }> => {
        const thread = await bb.sdk.threads
          .spawn({
            projectId: linkedBbProjectId,
            environment,
            providerId: execution.providerId,
            model: execution.model,
            reasoningLevel: execution.reasoningLevel,
            ...(execution.serviceTier === null
              ? {}
              : { serviceTier: execution.serviceTier }),
            permissionMode: execution.permissionMode,
            title,
            prompt,
          })
          .catch((error: unknown) => mapSpawnTargetError(error, preset));

        store.transaction(() => {
          store.tasks.upsertTaskThread({
            taskId: task.id,
            threadId: thread.id,
            presetName: preset.name,
            title,
            liveStatus: "starting",
          });

          if (task.status === "backlog" || task.status === "todo") {
            store.tasks.updateTask(task.id, { status: "in_progress" });
            createSystemComment(store.tasks, {
              taskId: task.id,
              presetName: preset.name,
              threadId: thread.id,
              body: `Status changed to In Progress · dispatched to ${preset.name}`,
            });
          }

          createSystemComment(store.tasks, {
            taskId: task.id,
            presetName: preset.name,
            threadId: thread.id,
            body: `Dispatched to ${preset.name}`,
          });

          if (claimedAttemptId !== undefined) {
            store.tasks.completeDelegationAttempt(claimedAttemptId, thread.id);
          }
        });

        invalidateThreads(bb, task.id);
        invalidateTaskChanged(bb, task);
        invalidateComments(bb, task.id);
        return { threadId: thread.id };
      };

      if (attemptId === undefined || payloadHash === null) {
        return await executeSpawnAndCommit(undefined);
      }

      const claimed = store.tasks.claimDelegationAttempt({
        attemptId,
        taskId: task.id,
        payloadHash,
      });
      if (!claimed.acquired) {
        return await resolveExistingAttempt(
          store,
          claimed.attempt,
          payloadHash,
        );
      }

      const inFlight = storeInFlightDelegations(store);
      const run = (async () => {
        try {
          return await executeSpawnAndCommit(attemptId);
        } catch (error) {
          store.tasks.markDelegationAttemptUnknown(
            attemptId,
            errorMessage(error),
          );
          throw error;
        } finally {
          inFlight.delete(attemptId);
        }
      })();
      inFlight.set(attemptId, run);
      return await run;
    },

    async taskThreadsAttach(input) {
      const task = requireTask(store.tasks, input.taskId);
      const thread = await bb.sdk.threads.get({ threadId: input.threadId });
      const title = truncateToWidth(
        thread.title ?? thread.titleFallback ?? delegatedThreadTitle(task),
        MAX_DELEGATED_THREAD_TITLE_WIDTH,
      );

      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId: thread.id,
        presetName: MANUAL_PRESET_NAME,
        title,
        liveStatus: taskThreadLiveStatus(thread),
      });

      invalidateThreads(bb, task.id);
      invalidateTaskChanged(bb, task);
      return { threadId: thread.id };
    },

    async taskThreadsDetach(input) {
      const task = requireTask(store.tasks, input.taskId);
      const taskThread = store.tasks.getTaskThreadByThreadId(
        task.id,
        input.threadId,
      );
      if (!taskThread) {
        throw new Error(
          `Thread ${input.threadId} is not attached to ${task.key}`,
        );
      }
      store.tasks.deleteTaskThread(taskThread.id);

      invalidateThreads(bb, task.id);
      invalidateTaskChanged(bb, task);
      return { threadId: taskThread.threadId };
    },
  };
}

export function registerDelegation(
  bb: BbPluginApi,
  store: TasksApiStore,
): void {
  bb.rpc.register(delegationRpcContract, handlers(bb, store));
}
