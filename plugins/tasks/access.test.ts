import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import plugin from "./server";
import { createStore } from "./api";
import { createTasksAccess } from "./access";
import type { TasksStore } from "./db";
import { withServices } from "./test-services";

type Harness = ReturnType<typeof createFakePluginHost>["harness"];
let dispose = async () => {};
afterEach(() => dispose());

async function setup() {
  const { bb, harness } = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      projects: {
        list: async () => [{ id: "proj_shared" }, { id: "proj_secret" }],
      },
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({ id: threadId, status: "active" }),
      },
    },
  });
  dispose = () => harness.dispose();
  const store = createStore(bb.storage.database());
  await startPlugin(plugin, { bb });
  const make = (name: string, linkedBbProjectId: string | null) => {
    const project = store.tasks.createProject({
      name,
      prefix: name.slice(0, 3).toUpperCase(),
      color: "blue",
      linkedBbProjectId,
    });
    const task = store.tasks.createTask({
      projectId: project.id,
      title: `Task of ${name}`,
    });
    const label = store.tasks.createLabel({
      projectId: project.id,
      name: "bug",
      color: "red",
    });
    const comment = store.tasks.createComment({
      taskId: task.id,
      authorName: "You",
      kind: "user",
      body: "Hello",
    });
    store.tasks.upsertTaskThread({
      taskId: task.id,
      threadId: `thr_${name}`,
      presetName: "x",
      title: `Thread of ${name}`,
      liveStatus: "working",
    });
    return { project, task, label, comment };
  };
  const shared = make("shared", "proj_shared");
  const secret = make("hidden", "proj_secret");
  const loose = make("loose", null);
  const { experimental_people: people } = harness;
  return {
    bb,
    harness,
    store,
    shared,
    secret,
    loose,
    people,
    editor: people.add("Eve", { proj_shared: "editor", thr_other: "viewer" }),
    viewer: people.add("Vic", { proj_shared: "viewer" }),
    boss: people.add("Bo", { bb: "admin" }),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
let on: Setup;
let call: Harness["callRpc"];
beforeEach(async () => {
  on = await setup();
  call = on.harness.callRpc.bind(on.harness);
});

const names = (projects: { name: string }[]) =>
  projects.map(({ name }) => name).sort();
async function projects(): Promise<{ id: string; name: string }[]> {
  const result = (await call("listProjects", {})) as {
    projects: { id: string; name: string }[];
  };
  return result.projects;
}

describe("tasks for several people", () => {
  it("shows the projects a person has a role on", async () => {
    const { people, editor, viewer, boss } = on;
    expect(names(await projects())).toEqual(["hidden", "loose", "shared"]);
    expect(names(await people.as(boss, projects))).toEqual([
      "hidden",
      "loose",
      "shared",
    ]);
    expect(names(await people.as(editor, projects))).toEqual(["shared"]);
    expect(names(await people.as(viewer, projects))).toEqual(["shared"]);
  });

  it("hides the tasks of other projects in every way to read them", async () => {
    const { people, editor, shared, secret, loose, harness } = on;
    await people.as(editor, async () => {
      for (const { task } of [secret, loose]) {
        expect(await call("getTask", { taskId: task.id })).toEqual({
          task: null,
        });
        expect(await call("getTaskByKey", { taskKey: task.key })).toEqual({
          task: null,
        });
        expect(await call("listComments", { taskId: task.id })).toEqual({
          comments: [],
        });
        await expect(
          call("updateTask", { taskId: task.id, title: "Mine now" }),
        ).rejects.toThrow();
      }
      for (const [method, input] of [
        ["listTasks", {}],
        ["listAllTasks", {}],
        ["listTaskCardMeta", {}],
        ["sidebarSummary", undefined],
      ] as const) {
        const found = JSON.stringify(await call(method, input));
        for (const { project, task } of [secret, loose]) {
          expect(found, method).not.toContain(project.id);
          expect(found, method).not.toContain(task.id);
        }
      }
      expect(
        await call("labelsByProject", {
          keys: [shared.project.id, secret.project.id],
        }),
      ).toMatchObject({
        [shared.project.id]: [{ name: "bug" }],
        [secret.project.id]: [],
      });
      const listed = await harness.runCli(["list", "--json"]);
      expect(listed.stdout).toContain("Task of shared");
      expect(listed.stdout).not.toContain("Task of hidden");
    });
    expect(await call("sidebarOpenTaskCount")).toMatchObject({
      openTaskCount: 3,
    });
    expect(
      await people.as(editor, () => call("sidebarOpenTaskCount")),
    ).toMatchObject({ openTaskCount: 1 });
  });

  it("hides them in a mention and in a file", async () => {
    const { people, editor, secret, shared, harness } = on;
    const [provider] = harness.registrations.mentionProviders;
    const search = () =>
      provider!.search({
        query: "Task",
        projectId: null,
        threadId: null,
        trigger: "@",
        experimental_signal: AbortSignal.timeout(5000),
      });
    expect(await search()).toHaveLength(3);
    const seen = await people.as(editor, async () => search());
    expect(seen.map(({ id }) => id)).toEqual([shared.task.id]);
    await expect(
      people.as(editor, async () => provider!.resolve(secret.task.id)),
    ).rejects.toThrow("not found");

    const upload = (taskId: string) =>
      harness.fetchHttp(
        "POST",
        `/attachments/upload?taskId=${taskId}&fileName=a.txt&mime=text/plain`,
        { body: "hello" },
      );
    const { attachmentId } = await (await upload(secret.task.id)).json();
    const path = `/attachments/download?attachmentId=${attachmentId}`;
    expect((await harness.fetchHttp("GET", path)).status).toBe(200);
    const theirs = await people.as(editor, () =>
      harness.fetchHttp("GET", path),
    );
    expect(theirs.status).toBe(404);
  });

  it("lets an editor change things and a viewer only look", async () => {
    const { people, editor, viewer, shared, secret } = on;
    const rename = (title: string) =>
      call("updateTask", { taskId: shared.task.id, title });
    await people.as(editor, () => rename("Better"));
    await expect(people.as(viewer, () => rename("Worse"))).rejects.toThrow(
      "editor role",
    );
    await expect(
      people.as(editor, () =>
        call("moveTaskToProject", {
          taskId: shared.task.id,
          projectId: secret.project.id,
        }),
      ),
    ).rejects.toThrow("Editor role on the other project");
    await expect(
      people.as(editor, () =>
        call("deleteProject", { projectId: shared.project.id, force: true }),
      ),
    ).rejects.toThrow("admin role");
    await expect(
      people.as(editor, () => call("createFolder", { name: "Mine" })),
    ).rejects.toThrow("owner of this bb");
  });

  it("wants a new project linked to one where the person works", async () => {
    const { people, editor, viewer } = on;
    const create = (linkedBbProjectId: string | null) =>
      call("createProject", {
        name: "New",
        prefix: "NEW",
        color: "blue",
        linkedBbProjectId,
      });
    await expect(people.as(editor, () => create(null))).rejects.toThrow();
    await expect(
      people.as(editor, () => create("proj_secret")),
    ).rejects.toThrow();
    await expect(
      people.as(viewer, () => create("proj_shared")),
    ).rejects.toThrow();
    await people.as(editor, () => create("proj_shared"));
  });

  it("names who wrote a comment, and hides a thread that is not shared", async () => {
    const { people, editor, shared } = on;
    const comment = () =>
      call("createComment", {
        taskId: shared.task.id,
        body: "Hi",
        notify: false,
      });
    expect(await people.as(editor, comment)).toMatchObject({
      comment: { authorName: "Eve" },
    });
    expect(await comment()).toMatchObject({
      comment: { authorName: "Owner" },
    });
    const threads = () =>
      call("listTaskThreads", { taskId: shared.task.id }) as Promise<{
        taskThreads: unknown[];
      }>;
    expect((await threads()).taskThreads).toHaveLength(1);
    expect((await people.as(editor, threads)).taskThreads).toEqual([]);
  });

  it("only lets bb admins list non-terminal task threads across projects", async () => {
    const { bb, store, people, boss, editor, viewer } = on;
    const access = createTasksAccess(await withServices(bb), store);
    const list = () =>
      access.within(() => access.store.tasks.listNonTerminalTaskThreads());

    await expect(people.as(boss, list)).resolves.toHaveLength(3);
    const projectAdmin = people.add("Pat", { proj_shared: "admin" });
    for (const person of [projectAdmin, editor, viewer]) {
      await expect(people.as(person, list)).rejects.toMatchObject({
        code: "forbidden",
      });
    }
  });

  it("has a rule for everything the store can do", () => {
    const { store, harness } = on;
    const people = { list: async () => [] } as never;
    const access = createTasksAccess(
      { people, projects: {} as never, cli: {} as never },
      store,
    );
    expect(Object.keys(access.store.tasks).sort()).toEqual(
      Object.keys(store.tasks satisfies TasksStore).sort(),
    );
    expect(harness).toBeDefined();
  });
});

it("says You while one person uses the bb", async () => {
  await dispose();
  const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });
  dispose = () => harness.dispose();
  const store = createStore(bb.storage.database());
  await startPlugin(plugin, { bb });
  const project = store.tasks.createProject({
    name: "Mine",
    prefix: "MIN",
    color: "blue",
  });
  const task = store.tasks.createTask({ projectId: project.id, title: "One" });
  expect(
    await harness.callRpc("createComment", {
      taskId: task.id,
      body: "Hi",
      notify: false,
    }),
  ).toMatchObject({ comment: { authorName: "You" } });
});
