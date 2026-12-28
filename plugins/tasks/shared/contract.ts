import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";
import {
  TASKS_PAGE_DEFAULT_LIMIT,
  TASKS_PAGE_MAX_LIMIT,
} from "./pagination.js";
import {
  TASK_META_TAG,
  ALL_TASKS_TAG,
  ACTIVE_TASKS_TAG,
  FOLDERS_TAG,
  PRESETS_TAG,
  PROJECTS_TAG,
  attachmentsTag,
  commentTag,
  commentsTag,
  labelsTag,
  pullRequestsTag,
  taskListTags,
  taskReadTags,
  threadsTag,
} from "./tags.js";
import {
  nonBlankStringSchema,
  idSchema,
  taskSchema,
  taskChangeFields,
  changesSomething,
  NOTHING_CHANGED,
  createTaskInputSchema,
  taskFilterSchema,
  taskStatusSchema,
  TASK_STATUSES,
  TASK_PRIORITIES,
} from "./task-schemas.js";

export {
  idSchema,
  ULID_PATTERN,
  taskSchema,
  TASK_STATUSES,
  TASK_PRIORITIES,
  ISO_DATE_PATTERN,
  taskFilterSchema,
  createTaskInputSchema,
  taskChangesSchema,
  type Task,
} from "./task-schemas.js";

export const TASK_THREAD_LIVE_STATUSES = [
  "starting",
  "working",
  "idle",
  "completed",
  "failed",
] as const;

export const PRESET_ENVIRONMENT_KINDS = [
  "project-default",
  "new-worktree",
] as const;
export const PROJECT_PREFIX_PATTERN = /^[A-Z][A-Z0-9]{0,9}$/;
export const presetReasoningLevelSchema = nonBlankStringSchema;
export type PresetReasoningLevel = z.infer<typeof presetReasoningLevelSchema>;
export const presetServiceTierSchema = nonBlankStringSchema;
export type PresetServiceTier = z.infer<typeof presetServiceTierSchema>;
export const PRESET_PERMISSION_MODES = [
  "accept-edits",
  "auto",
  "full",
] as const;
export const presetPermissionModeSchema = z.enum(PRESET_PERMISSION_MODES);
export type PresetPermissionMode = z.infer<typeof presetPermissionModeSchema>;
const presetEnvironmentKindSchema = z.enum(PRESET_ENVIRONMENT_KINDS);
const nullablePresetTargetSchema = nonBlankStringSchema.nullable();
const projectPrefixSchema = z
  .string()
  .regex(
    PROJECT_PREFIX_PATTERN,
    "must be uppercase alphanumeric, start with a letter, and contain at most 10 characters",
  );
const threadSearchStatusSchema = z.enum([
  "pending",
  "idle",
  "starting",
  "active",
  "stopping",
  "error",
]);

const folderSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    parentFolderId: idSchema.nullable(),
    createdAt: z.string(),
  })
  .strict();

const projectSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    prefix: projectPrefixSchema,
    nextTaskNumber: z.number().int().positive(),
    color: z.string(),
    folderId: idSchema.nullable(),
    linkedBbProjectId: z.string().startsWith("proj_").nullable(),
    createdAt: z.string(),
  })
  .strict();

const labelSchema = z
  .object({
    id: idSchema,
    projectId: idSchema,
    name: z.string(),
    color: z.string(),
  })
  .strict();

const commentSchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    kind: z.enum(["user", "agent", "system"]),
    authorName: z.string(),
    presetName: z.string().nullable(),
    threadId: z.string().startsWith("thr_").nullable(),
    body: z.string(),
    notifiedCount: z.number().int().nonnegative(),
    createdAt: z.string(),
  })
  .strict();

const commentProviderSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    logoUrl: z.string().nullable(),
    icon: z.object({ glyph: z.string() }).strict().nullable(),
    strings: z
      .object({
        iconTint: z
          .object({ light: z.string(), dark: z.string() })
          .strict()
          .nullable(),
      })
      .strict(),
  })
  .strict();

const displayCommentSchema = commentSchema
  .extend({
    threadTitle: z.string().nullable(),
    provider: commentProviderSchema.nullable(),
  })
  .strict();

const attachmentSchema = z
  .object({
    id: idSchema,
    taskId: idSchema.nullable(),
    commentId: idSchema.nullable(),
    fileName: z.string(),
    mime: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    isImage: z.boolean(),
    createdAt: z.string(),
  })
  .strict();

const taskThreadSchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    threadId: z.string().startsWith("thr_"),
    presetName: z.string(),
    title: z.string(),
    liveStatus: z.enum(TASK_THREAD_LIVE_STATUSES),
    attachedAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

const taskPullRequestSchema = z
  .object({
    url: z.string().url(),
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(["open", "draft", "merged", "closed"]),
    updatedAt: z.string(),
    threadIds: z.array(z.string().startsWith("thr_")).min(1),
  })
  .strict();

const presetSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    providerId: z.string(),
    modelId: z.string(),
    reasoningLevel: presetReasoningLevelSchema,
    serviceTier: presetServiceTierSchema.nullable(),
    permissionMode: presetPermissionModeSchema,
    environmentKind: presetEnvironmentKindSchema,
    baseBranch: nullablePresetTargetSchema,
    machineId: nullablePresetTargetSchema,
    instructions: z.string(),
    builtin: z.boolean(),
    createdAt: z.string(),
  })
  .strict();

const tasksDomainErrorSchema = z
  .object({
    code: z.enum([
      "task_parent_invalid",
      "subtask_depth_exceeded",
      "subtask_project_mismatch",
      "label_project_mismatch",
      "project_not_empty",
      "project_prefix_conflict",
      "attachment_referenced",
    ]),
    message: z.string(),
  })
  .strict();

const taskMutationResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), task: taskSchema }).strict(),
  z.object({ ok: z.literal(false), error: tasksDomainErrorSchema }).strict(),
]);

const projectMutationResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), project: projectSchema }).strict(),
  z.object({ ok: z.literal(false), error: tasksDomainErrorSchema }).strict(),
]);

const projectDeleteResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), deleted: z.boolean() }).strict(),
  z.object({ ok: z.literal(false), error: tasksDomainErrorSchema }).strict(),
]);

const attachmentDeleteResultSchema = z.union([
  z
    .object({
      ok: z.literal(true),
      deleted: z.literal(true),
      attachment: attachmentSchema,
    })
    .strict(),
  z
    .object({
      ok: z.literal(true),
      deleted: z.literal(false),
      attachment: z.null(),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: tasksDomainErrorSchema }).strict(),
]);

const updateTaskInputSchema = taskChangeFields
  .extend({ taskId: idSchema, authorName: nonBlankStringSchema.default("You") })
  .strict()
  .refine(changesSomething, NOTHING_CHANGED);

const updateProjectInputSchema = z
  .object({
    projectId: idSchema,
    name: nonBlankStringSchema.optional(),
    color: nonBlankStringSchema.optional(),
    folderId: idSchema.nullable().optional(),
    linkedBbProjectId: z.string().startsWith("proj_").nullable().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.name !== undefined ||
      input.color !== undefined ||
      input.folderId !== undefined ||
      input.linkedBbProjectId !== undefined,
    { message: "at least one project field must be updated" },
  );

const updateLabelInputSchema = z
  .object({
    labelId: idSchema,
    name: nonBlankStringSchema.optional(),
    color: nonBlankStringSchema.optional(),
  })
  .strict()
  .refine((input) => input.name !== undefined || input.color !== undefined, {
    message: "at least one label field must be updated",
  });

const updatePresetInputSchema = z
  .object({
    presetId: idSchema,
    name: nonBlankStringSchema.optional(),
    providerId: nonBlankStringSchema.optional(),
    modelId: nonBlankStringSchema.optional(),
    reasoningLevel: presetReasoningLevelSchema.optional(),
    serviceTier: presetServiceTierSchema.nullable().optional(),
    permissionMode: presetPermissionModeSchema.optional(),
    environmentKind: presetEnvironmentKindSchema.optional(),
    baseBranch: nullablePresetTargetSchema.optional(),
    machineId: nullablePresetTargetSchema.optional(),
    instructions: z.string().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.name !== undefined ||
      input.providerId !== undefined ||
      input.modelId !== undefined ||
      input.reasoningLevel !== undefined ||
      input.serviceTier !== undefined ||
      input.permissionMode !== undefined ||
      input.environmentKind !== undefined ||
      input.baseBranch !== undefined ||
      input.machineId !== undefined ||
      input.instructions !== undefined,
    { message: "at least one preset field must be updated" },
  )
  .superRefine((input, ctx) => {
    if (
      input.environmentKind === "project-default" &&
      input.baseBranch !== undefined &&
      input.baseBranch !== null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["baseBranch"],
        message: "requires environmentKind new-worktree",
      });
    }
    if (
      input.environmentKind === "project-default" &&
      input.machineId !== undefined &&
      input.machineId !== null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["machineId"],
        message: "requires environmentKind new-worktree",
      });
    }
  });

const threadIdSchema = z.string().startsWith("thr_");

// Each call sees what its caller can see: access.ts has the rules.
const open = { access: "everyone" } as const;
export const TasksUi = defineService("tasks/ui", {
  createFolder: method({
    ...open,
    alias: "createFolder",
    input: z
      .object({
        name: nonBlankStringSchema,
        parentFolderId: idSchema.nullable().default(null),
      })
      .strict(),
    output: z.object({ folder: folderSchema }).strict(),
  }),
  renameFolder: method({
    ...open,
    alias: "renameFolder",
    input: z
      .object({ folderId: idSchema, name: nonBlankStringSchema })
      .strict(),
    output: z.object({ folder: folderSchema }).strict(),
  }),
  moveFolder: method({
    ...open,
    alias: "moveFolder",
    input: z
      .object({ folderId: idSchema, parentFolderId: idSchema.nullable() })
      .strict(),
    output: z.object({ folder: folderSchema }).strict(),
  }),
  deleteFolder: method({
    ...open,
    alias: "deleteFolder",
    input: z.object({ folderId: idSchema }).strict(),
    output: z
      .object({
        deleted: z.boolean(),
        movedProjectIds: z.array(idSchema),
        movedFolderIds: z.array(idSchema),
      })
      .strict(),
  }),
  listFolders: state({
    ...open,
    alias: "listFolders",
    tags: () => [FOLDERS_TAG],
    output: z.object({ folders: z.array(folderSchema) }).strict(),
  }),
  createProject: method({
    ...open,
    alias: "createProject",
    input: z
      .object({
        name: nonBlankStringSchema,
        prefix: projectPrefixSchema,
        color: nonBlankStringSchema,
        folderId: idSchema.nullable().default(null),
        linkedBbProjectId: z
          .string()
          .startsWith("proj_")
          .nullable()
          .default(null),
      })
      .strict(),
    output: z.object({ project: projectSchema }).strict(),
  }),
  updateProject: method({
    ...open,
    alias: "updateProject",
    input: updateProjectInputSchema,
    output: z.object({ project: projectSchema }).strict(),
  }),
  renameProjectPrefix: method({
    ...open,
    alias: "renameProjectPrefix",
    input: z
      .object({ projectId: idSchema, prefix: projectPrefixSchema })
      .strict(),
    output: projectMutationResultSchema,
  }),
  deleteProject: method({
    ...open,
    alias: "deleteProject",
    input: z
      .object({ projectId: idSchema, force: z.boolean().default(false) })
      .strict(),
    output: projectDeleteResultSchema,
  }),
  listProjects: state({
    ...open,
    alias: "listProjects",
    tags: () => [PROJECTS_TAG],
    input: z.object({ folderId: idSchema.nullable().optional() }).strict(),
    output: z.object({ projects: z.array(projectSchema) }).strict(),
  }),
  createTask: method({
    ...open,
    alias: "createTask",
    input: createTaskInputSchema,
    output: taskMutationResultSchema,
  }),
  getTask: state({
    ...open,
    alias: "getTask",
    tags: ({ output }) => taskReadTags(output.task),
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ task: taskSchema.nullable() }).strict(),
  }),
  getTaskByKey: state({
    ...open,
    alias: "getTaskByKey",
    tags: ({ output }) => taskReadTags(output.task),
    input: z.object({ taskKey: nonBlankStringSchema }).strict(),
    output: z.object({ task: taskSchema.nullable() }).strict(),
  }),
  updateTask: method({
    ...open,
    alias: "updateTask",
    input: updateTaskInputSchema,
    output: taskMutationResultSchema,
  }),
  deleteTask: method({
    ...open,
    alias: "deleteTask",
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ deleted: z.boolean() }).strict(),
  }),
  listTasks: state({
    ...open,
    alias: "listTasks",
    tags: ({ input }) => taskListTags(input),
    input: taskFilterSchema
      .extend({
        limit: z
          .number()
          .int()
          .min(1)
          .max(TASKS_PAGE_MAX_LIMIT)
          .default(TASKS_PAGE_DEFAULT_LIMIT),
        cursor: nonBlankStringSchema.optional(),
      })
      .strict(),
    output: z
      .object({
        tasks: z.array(taskSchema),
        nextCursor: z.string().nullable(),
      })
      .strict(),
  }),
  listAllTasks: state({
    ...open,
    alias: "listAllTasks",
    description:
      "Every task matching the filters, unpaged, for views that show a whole project or filter.",
    tags: ({ input }) => taskListTags(input),
    input: taskFilterSchema,
    output: z.object({ tasks: z.array(taskSchema) }).strict(),
  }),
  boardMove: method({
    ...open,
    alias: "boardMove",
    input: z
      .object({
        taskId: idSchema,
        status: taskStatusSchema,
        beforeTaskId: idSchema.nullable().optional(),
        afterTaskId: idSchema.nullable().optional(),
        authorName: nonBlankStringSchema.default("You"),
      })
      .strict(),
    output: taskMutationResultSchema,
  }),
  moveTaskToProject: method({
    ...open,
    alias: "moveTaskToProject",
    input: z
      .object({
        taskId: idSchema,
        projectId: idSchema,
        authorName: nonBlankStringSchema.default("You"),
      })
      .strict(),
    output: taskMutationResultSchema,
  }),
  createLabel: method({
    ...open,
    alias: "createLabel",
    input: z
      .object({
        projectId: idSchema,
        name: nonBlankStringSchema,
        color: nonBlankStringSchema,
      })
      .strict(),
    output: z.object({ label: labelSchema }).strict(),
  }),
  updateLabel: method({
    ...open,
    alias: "updateLabel",
    input: updateLabelInputSchema,
    output: z.object({ label: labelSchema }).strict(),
  }),
  deleteLabel: method({
    ...open,
    alias: "deleteLabel",
    input: z.object({ labelId: idSchema }).strict(),
    output: z.object({ deleted: z.boolean() }).strict(),
  }),
  listLabels: state({
    ...open,
    alias: "listLabels",
    tags: ({ input }) => [labelsTag(input.projectId)],
    input: z.object({ projectId: idSchema }).strict(),
    output: z.object({ labels: z.array(labelSchema) }).strict(),
  }),
  labelsByProject: state({
    ...open,
    alias: "labelsByProject",
    description:
      "Each project's labels, keyed by project id. Unknown projects have no labels.",
    input: z.object({ keys: z.array(idSchema).min(1).max(10_000) }).strict(),
    output: z.record(z.string(), z.array(labelSchema)),
    tags: ({ input }) => input.keys.map(labelsTag),
  }),
  createComment: method({
    ...open,
    alias: "createComment",
    input: z
      .object({
        taskId: idSchema,
        body: z.string(),
        notify: z.boolean(),
        allowEmptyBody: z.boolean().default(false),
      })
      .strict()
      .refine((input) => input.allowEmptyBody || input.body.trim().length > 0, {
        path: ["body"],
        message: "Comment body cannot be empty",
      }),
    output: z.object({ comment: commentSchema }).strict(),
  }),
  listComments: state({
    ...open,
    alias: "listComments",
    tags: ({ input }) => [commentsTag(input.taskId)],
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ comments: z.array(displayCommentSchema) }).strict(),
  }),
  listAttachments: state({
    ...open,
    alias: "listAttachments",
    tags: ({ input }) =>
      "taskId" in input
        ? [attachmentsTag(input.taskId)]
        : "commentId" in input
          ? [commentTag(input.commentId)]
          : [commentsTag(input.commentsOfTaskId)],
    input: z.union([
      z.object({ taskId: idSchema }).strict(),
      z.object({ commentId: idSchema }).strict(),
      z.object({ commentsOfTaskId: idSchema }).strict(),
    ]),
    output: z.object({ attachments: z.array(attachmentSchema) }).strict(),
  }),
  deleteAttachment: method({
    ...open,
    alias: "deleteAttachment",
    input: z
      .object({
        attachmentId: idSchema,
        removeDescriptionReferences: z.boolean().default(false),
      })
      .strict(),
    output: attachmentDeleteResultSchema,
  }),
  listTaskThreads: state({
    ...open,
    alias: "listTaskThreads",
    tags: ({ input }) => [threadsTag(input.taskId)],
    input: z.object({ taskId: idSchema }).strict(),
    output: z.object({ taskThreads: z.array(taskThreadSchema) }).strict(),
  }),
  listTaskCardMeta: state({
    ...open,
    alias: "listTaskCardMeta",
    description:
      "Attachment counts and starting or working agent threads of top-level tasks, in one project or all projects. Tasks with neither are omitted.",
    tags: () => [TASK_META_TAG],
    input: z.object({ projectId: idSchema.optional() }).strict(),
    output: z
      .object({
        cards: z.array(
          z
            .object({
              taskId: idSchema,
              attachmentCount: z.number().int().nonnegative(),
              activeThreads: z.array(taskThreadSchema),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  listTaskPullRequests: state({
    ...open,
    alias: "listTaskPullRequests",
    tags: ({ input }) => [
      threadsTag(input.taskId),
      pullRequestsTag(input.taskId),
    ],
    input: z.object({ taskId: idSchema }).strict(),
    output: z
      .object({
        pullRequests: z.array(taskPullRequestSchema),
        unavailableThreadIds: z.array(z.string().startsWith("thr_")),
      })
      .strict(),
  }),
  createPreset: method({
    ...open,
    alias: "createPreset",
    input: z
      .object({
        name: nonBlankStringSchema,
        providerId: nonBlankStringSchema,
        modelId: nonBlankStringSchema,
        reasoningLevel: presetReasoningLevelSchema,
        serviceTier: presetServiceTierSchema.nullable().default(null),
        permissionMode: presetPermissionModeSchema,
        environmentKind: presetEnvironmentKindSchema.default("project-default"),
        baseBranch: nullablePresetTargetSchema.default(null),
        machineId: nullablePresetTargetSchema.default(null),
        instructions: z.string().default(""),
      })
      .strict()
      .superRefine((input, ctx) => {
        if (
          input.environmentKind === "project-default" &&
          input.baseBranch !== null
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["baseBranch"],
            message: "requires environmentKind new-worktree",
          });
        }
        if (
          input.environmentKind === "project-default" &&
          input.machineId !== null
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["machineId"],
            message: "requires environmentKind new-worktree",
          });
        }
      }),
    output: z.object({ preset: presetSchema }).strict(),
  }),
  updatePreset: method({
    ...open,
    alias: "updatePreset",
    input: updatePresetInputSchema,
    output: z.object({ preset: presetSchema }).strict(),
  }),
  deletePreset: method({
    ...open,
    alias: "deletePreset",
    input: z.object({ presetId: idSchema }).strict(),
    output: z.object({ deleted: z.boolean() }).strict(),
  }),
  listPresets: state({
    ...open,
    alias: "listPresets",
    tags: () => [PRESETS_TAG],
    output: z.object({ presets: z.array(presetSchema) }).strict(),
  }),
  listMachines: state({
    ...open,
    alias: "listMachines",
    input: z.object({}).strict(),
    output: z
      .object({
        machines: z.array(
          z.object({ id: z.string(), name: z.string() }).strict(),
        ),
      })
      .strict(),
  }),
  searchThreads: method({
    ...open,
    alias: "searchThreads",
    input: z
      .object({
        query: z.string(),
        limit: z.number().int().positive().optional(),
      })
      .strict(),
    output: z
      .object({
        threads: z.array(
          z
            .object({
              id: z.string(),
              title: z.string(),
              status: threadSearchStatusSchema,
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  listBbProjects: state({
    ...open,
    alias: "listBbProjects",
    output: z
      .object({
        bbProjects: z.array(
          z
            .object({ id: z.string().startsWith("proj_"), name: z.string() })
            .strict(),
        ),
      })
      .strict(),
  }),
  sidebarOpenTaskCount: state({
    ...open,
    alias: "sidebarOpenTaskCount",
    tags: () => [ALL_TASKS_TAG],
    output: z
      .object({ openTaskCount: z.number().int().nonnegative() })
      .strict(),
  }),
  sidebarSummary: state({
    ...open,
    alias: "sidebarSummary",
    tags: () => [ALL_TASKS_TAG, ACTIVE_TASKS_TAG, PROJECTS_TAG],
    output: z
      .object({
        projects: z.array(
          z
            .object({
              projectId: idSchema,
              taskCount: z.number().int().nonnegative(),
              activeAgentCount: z.number().int().nonnegative(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
  delegate: method({
    ...open,
    alias: "delegate",
    input: z
      .object({
        taskId: idSchema,
        presetId: idSchema,
        extraInstructions: z.string().optional(),
      })
      .strict(),
    output: z.object({ threadId: threadIdSchema }).strict(),
  }),
  taskThreadsAttach: method({
    ...open,
    alias: "taskThreadsAttach",
    input: z.object({ taskId: idSchema, threadId: threadIdSchema }).strict(),
    output: z.object({ threadId: threadIdSchema }).strict(),
  }),
  taskThreadsDetach: method({
    ...open,
    alias: "taskThreadsDetach",
    input: z.object({ taskId: idSchema, threadId: threadIdSchema }).strict(),
    output: z.object({ threadId: threadIdSchema }).strict(),
  }),
  ping: method({
    ...open,
    alias: "ping",
    output: z.object({ ok: z.literal(true), version: z.string() }),
  }),
});

export const rpc = TasksUi.members;
export type Folder = z.infer<typeof folderSchema>;
export type Project = z.infer<typeof projectSchema>;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type TaskFilter = z.input<typeof taskFilterSchema>;
export type Label = z.infer<typeof labelSchema>;
export type Comment = z.infer<typeof commentSchema>;
export type CommentProvider = z.infer<typeof commentProviderSchema>;
export type DisplayComment = z.infer<typeof displayCommentSchema>;
export type Attachment = z.infer<typeof attachmentSchema>;
export type TaskThread = z.infer<typeof taskThreadSchema>;
export type TaskPullRequest = z.infer<typeof taskPullRequestSchema>;
export type Preset = z.infer<typeof presetSchema>;
export type TasksDomainError = z.infer<typeof tasksDomainErrorSchema>;
export type TaskMutationResult = z.infer<typeof taskMutationResultSchema>;
export type BbProjectOption = z.infer<
  (typeof rpc)["listBbProjects"]["output"]
>["bbProjects"][number];
export type TaskCardMeta = z.infer<
  (typeof rpc)["listTaskCardMeta"]["output"]
>["cards"][number];
export type SidebarProjectSummary = z.infer<
  (typeof rpc)["sidebarSummary"]["output"]
>["projects"][number];
