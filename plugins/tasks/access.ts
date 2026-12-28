import { AsyncLocalStorage } from "node:async_hooks";
import { Refusal } from "@get-bb/plugin/server";
import type { TasksApiStore } from "./api";
import type { TasksStore } from "./db";
import type { TasksServices } from "./services";

type Role = "viewer" | "editor" | "admin";
const strength = { viewer: 0, editor: 1, admin: 2 } as const;

/** Someone other than the owner, for as long as one call of theirs runs. */
interface Scope {
  /** Their role on each bb project they can see. */
  roles: ReadonlyMap<string, Role>;
}
interface Asking {
  /** Null for whoever may see every project of this bb. */
  scope: Scope | null;
  /** How a comment names them. */
  name: string;
}

type Args<K extends keyof TasksStore> = Parameters<TasksStore[K]>;
type Rule<K extends keyof TasksStore> =
  | "open"
  | "bb-admin"
  | {
      role: Role;
      /** The tracker project that a call is about. */
      of(store: TasksStore, ...args: Args<K>): string | null | undefined;
    }
  | {
      only(
        result: ReturnType<TasksStore[K]>,
        sees: (projectId: string) => boolean,
        store: TasksStore,
      ): ReturnType<TasksStore[K]>;
    };

const ofTask = (store: TasksStore, id: string) => store.getTask(id)?.projectId;
const ofComment = (store: TasksStore, id: string) => {
  const taskId = store.getComment(id)?.taskId;
  return taskId === undefined ? undefined : ofTask(store, taskId);
};
const ofAttachment = (store: TasksStore, id: string) => {
  const found = store.getAttachment(id);
  if (found?.taskId) return ofTask(store, found.taskId);
  return found?.commentId ? ofComment(store, found.commentId) : undefined;
};
const ofLabel = (store: TasksStore, id: string) =>
  store.getLabel(id)?.projectId;
const ofTaskThread = (store: TasksStore, id: string) => {
  const taskId = store.getTaskThread(id)?.taskId;
  return taskId === undefined ? undefined : ofTask(store, taskId);
};
const itself = (_store: TasksStore, projectId: string) => projectId;

/**
 * A tracker project belongs to the bb project it is linked to: whoever has a
 * role there has it here. One without a link is for the owner of the bb.
 */
const rules: { [K in keyof TasksStore]: Rule<K> } = {
  createFolder: "bb-admin",
  getFolder: "open",
  listFolders: "open",
  updateFolder: "bb-admin",
  deleteFolder: "bb-admin",
  // createProject and updateProject also check the project they link to.
  createProject: "open",
  getProject: { role: "viewer", of: itself },
  listProjects: {
    only: (projects, sees) => projects.filter(({ id }) => sees(id)),
  },
  updateProject: { role: "editor", of: itself },
  deleteProject: { role: "admin", of: itself },
  createTask: { role: "editor", of: (_store, { projectId }) => projectId },
  getTask: { role: "viewer", of: ofTask },
  getTaskByKey: {
    role: "viewer",
    of: (store, key) => store.getTaskByKey(key)?.projectId,
  },
  listTasksPage: {
    only: (page, sees) => ({
      ...page,
      tasks: page.tasks.filter(({ projectId }) => sees(projectId)),
    }),
  },
  listTasks: {
    only: (tasks, sees) => tasks.filter(({ projectId }) => sees(projectId)),
  },
  listSubtasks: { role: "viewer", of: ofTask },
  updateTask: { role: "editor", of: ofTask },
  moveTaskToProject: { role: "editor", of: ofTask },
  updatePosition: { role: "editor", of: ofTask },
  deleteTask: { role: "editor", of: ofTask },
  createLabel: { role: "editor", of: (_store, { projectId }) => projectId },
  getLabel: { role: "viewer", of: ofLabel },
  listLabels: { role: "viewer", of: itself },
  updateLabel: { role: "editor", of: ofLabel },
  deleteLabel: { role: "editor", of: ofLabel },
  addTaskLabel: { role: "editor", of: ofTask },
  removeTaskLabel: { role: "editor", of: ofTask },
  listTaskLabels: { role: "viewer", of: ofTask },
  listLabelsForTask: { role: "viewer", of: ofTask },
  createComment: {
    role: "editor",
    of: (store, { taskId }) => ofTask(store, taskId),
  },
  getComment: { role: "viewer", of: ofComment },
  listComments: { role: "viewer", of: ofTask },
  getLatestAgentComment: { role: "viewer", of: ofTask },
  updateComment: { role: "editor", of: ofComment },
  createAttachment: {
    role: "editor",
    of: (store, { taskId, commentId }) =>
      taskId ? ofTask(store, taskId) : commentId && ofComment(store, commentId),
  },
  getAttachment: { role: "viewer", of: ofAttachment },
  listAttachmentsForTask: { role: "viewer", of: ofTask },
  listAttachmentsForComment: { role: "viewer", of: ofComment },
  listAttachmentsForTaskComments: { role: "viewer", of: ofTask },
  updateAttachment: { role: "editor", of: ofAttachment },
  deleteAttachment: { role: "editor", of: ofAttachment },
  upsertTaskThread: {
    role: "editor",
    of: (store, { taskId }) => ofTask(store, taskId),
  },
  getTaskThread: { role: "viewer", of: ofTaskThread },
  getTaskThreadByThreadId: { role: "viewer", of: ofTask },
  // Only the plugin's own work reads or changes these.
  listTaskThreadsByThreadId: "bb-admin",
  updateTaskThreadStatus: "bb-admin",
  listTaskThreads: { role: "viewer", of: ofTask },
  listTaskCardMeta: {
    only: (cards, sees, store) =>
      cards.filter(({ taskId }) => {
        const projectId = ofTask(store, taskId);
        return projectId !== undefined && sees(projectId);
      }),
  },
  deleteTaskThread: { role: "editor", of: ofTaskThread },
  createPreset: "bb-admin",
  getPreset: "open",
  listPresets: "open",
  updatePreset: "bb-admin",
  deletePreset: "bb-admin",
};

const forbidden = (message: string) =>
  new Refusal({ code: "forbidden", message });

export type TasksAccess = ReturnType<typeof createTasksAccess>;

/**
 * The same store for everyone, and while a call of someone else than the owner
 * runs, it holds only what that person can see and change.
 */
export function createTasksAccess(
  services: Pick<TasksServices, "cli" | "people" | "projects">,
  base: TasksApiStore,
) {
  const asking = new AsyncLocalStorage<Asking>();
  const scopeNow = () => asking.getStore()?.scope ?? null;

  const roleOn = (scope: Scope, projectId: string): Role | null => {
    const linked = base.tasks.getProject(projectId)?.linkedBbProjectId;
    return (linked && scope.roles.get(linked)) || null;
  };
  function requireLink(scope: Scope, bbProjectId: string | null | undefined) {
    const role = bbProjectId ? scope.roles.get(bbProjectId) : undefined;
    if (role === undefined || strength[role] < strength.editor)
      throw forbidden("Link it to a bb project where you have the Editor role");
  }

  function scoped<K extends keyof TasksStore>(name: K): TasksStore[K] {
    const call = base.tasks[name] as unknown as (
      ...args: Args<K>
    ) => ReturnType<TasksStore[K]>;
    const rule = rules[name] as Rule<K>;
    const checked = (...args: Args<K>): ReturnType<TasksStore[K]> => {
      const scope = scopeNow();
      if (scope === null) return call(...args);
      if (rule === "bb-admin")
        throw forbidden("This is only for the owner of this bb");
      if (name === "createProject") {
        const [input] = args as Args<"createProject">;
        requireLink(scope, input.linkedBbProjectId);
      }
      if (rule === "open") return call(...args);
      if ("only" in rule)
        return rule.only(
          call(...args),
          (id) => roleOn(scope, id) !== null,
          base.tasks,
        );
      const projectId = rule.of(base.tasks, ...args);
      // Something that isn't there: the store says so itself.
      if (projectId === undefined || projectId === null) return call(...args);
      const role = roleOn(scope, projectId);
      if (role === null) {
        // The same as for something that isn't there.
        if (name.startsWith("get"))
          return undefined as ReturnType<TasksStore[K]>;
        if (name.startsWith("list"))
          return [] as unknown as ReturnType<TasksStore[K]>;
        throw new Refusal({ code: "not_found", message: "Not found" });
      }
      if (strength[role] < strength[rule.role])
        throw forbidden(`This needs the ${rule.role} role on the project`);
      if (name === "updateProject") {
        const [, changes] = args as Args<"updateProject">;
        if (changes.linkedBbProjectId !== undefined)
          requireLink(scope, changes.linkedBbProjectId);
      }
      if (name === "moveTaskToProject") {
        const [, target] = args as Args<"moveTaskToProject">;
        const there = roleOn(scope, target);
        if (there === null || strength[there] < strength.editor)
          throw forbidden("This needs the Editor role on the other project");
      }
      return call(...args);
    };
    return checked as unknown as TasksStore[K];
  }

  const tasks = Object.fromEntries(
    Object.keys(rules).map((name) => [name, scoped(name as keyof TasksStore)]),
  ) as unknown as TasksStore;

  const store: TasksApiStore = {
    ...base,
    tasks: {
      ...tasks,
      createComment: (input) =>
        tasks.createComment(
          input.authorName === "You"
            ? { ...input, authorName: asking.getStore()?.name ?? "You" }
            : input,
        ),
    },
    async seenThreads(threads) {
      if (scopeNow() === null) return [...threads];
      const roles = await Promise.all(
        threads.map(({ threadId }) =>
          services.people.role({ thread: threadId }),
        ),
      );
      return threads.filter((_, index) => roles[index] !== null);
    },
    openTaskCount: () =>
      scopeNow() === null
        ? base.openTaskCount()
        : tasks
            .listTasks()
            .filter(({ status }) => status !== "done" && status !== "canceled")
            .length,
    sidebarSummary() {
      const scope = scopeNow();
      const all = base.sidebarSummary();
      return scope === null
        ? all
        : all.filter(({ projectId }) => roleOn(scope, projectId) !== null);
    },
  };

  async function whoAsks(): Promise<Asking> {
    const { people, projects } = services;
    const isAlone = (await people.list()).length < 2;
    if (isAlone) return { scope: null, name: "You" };
    const name =
      (
        await people.me().catch((error: unknown) => {
          // The agent of a thread where several people write.
          if (error instanceof Refusal) return null;
          throw error;
        })
      )?.name ?? "You";
    if ((await people.role("bb")) === "admin") return { scope: null, name };
    const listed = await projects.list({ includePersonal: true });
    const roles = await Promise.all(
      listed.map(({ id }) => people.role({ project: id })),
    );
    return {
      scope: {
        roles: new Map(
          listed.flatMap(({ id }, index) => {
            const role = roles[index];
            return role ? [[id, role] as const] : [];
          }),
        ),
      },
      name,
    };
  }

  /** Runs one call with what its caller can see. */
  async function within<T>(run: () => T | Promise<T>): Promise<T> {
    return asking.run(await whoAsks(), async () => run());
  }

  return {
    store,
    within,
    /** Whether the caller may change a task. */
    canEdit(taskId: string): boolean {
      const scope = scopeNow();
      if (scope === null) return true;
      const projectId = ofTask(base.tasks, taskId);
      const role = projectId === undefined ? null : roleOn(scope, projectId);
      return role !== null && strength[role] >= strength.editor;
    },
    /** The projects the caller can see, or null for all of them. */
    visibleProjects(): string[] | null {
      return scopeNow() === null
        ? null
        : tasks.listProjects().map(({ id }) => id);
    },
    /** The same commands, each for the one who runs it. */
    cli: {
      register: (command) =>
        services.cli.register({
          ...command,
          run: (argv, context) => within(() => command.run(argv, context)),
        }),
    } satisfies TasksServices["cli"],
    /** The same handlers, each for the one who calls it. */
    handlers<H extends object>(handlers: H): H {
      return Object.fromEntries(
        Object.entries(handlers).map(([name, handler]) => {
          if (typeof handler !== "function")
            return [
              name,
              {
                ...handler,
                read: (...args: unknown[]) =>
                  within(() => handler.read(...args)),
              },
            ];
          return [
            name,
            (input: unknown, ...rest: unknown[]) =>
              within(() => handler(namedAuthor(input), ...rest)),
          ];
        }),
      ) as H;
    },
  };

  function namedAuthor(input: unknown): unknown {
    if (
      input === null ||
      typeof input !== "object" ||
      !("authorName" in input) ||
      input.authorName !== "You"
    )
      return input;
    return { ...input, authorName: asking.getStore()?.name ?? "You" };
  }
}
