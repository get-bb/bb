import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { Refusal } from "@get-bb/plugin/server";
import plugin from "./server.js";
import { getAutomation, type Db } from "./data.js";
import { executeAgentRun, readTargetThread } from "./run.js";

let dispose = async () => {};
afterEach(() => dispose());

async function setup() {
  const project = {
    id: "proj_1",
    kind: "standard",
    name: "One",
    sources: [],
    deletedAt: null,
  };
  const spawned: string[] = [];
  const host = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_1" }) },
      projects: { get: async () => project, list: async () => [project] },
      providers: {
        list: async () => [
          { id: "codex", capabilities: { permissionModes: ["full"] } },
        ],
      },
      threads: {
        spawn: async () => {
          spawned.push((await people.me()).id);
          return makeThreadResponse({ id: "thr_new", status: "active" });
        },
      },
    } as never,
  });
  dispose = () => host.harness.dispose();
  const people = host.bb.internal_DO_NOT_USE_people as {
    me(): Promise<{ id: string }>;
  };
  await startPlugin(plugin, { bb: host.bb });
  const { experimental_people: fake, callRpc } = host.harness;
  const create = (execution?: unknown) =>
    callRpc("automations_create", {
      projectId: "proj_1",
      name: "Daily",
      trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
      origin: "human",
      execution: execution ?? {
        mode: "agent",
        prompt: "Look",
        providerId: "codex",
        model: "m",
        reasoningLevel: "medium",
        permissionMode: "full",
        environment: { type: "project-default" },
      },
    }) as Promise<{ id: string }>;
  const of = (name: string, id: string) => () =>
    callRpc(`automations_${name}`, {
      projectId: "proj_1",
      automationId: id,
      ...(name === "update" ? { name: "Other" } : {}),
    });
  const list = async () =>
    (
      (await callRpc("automations_list", { projectId: "proj_1" })) as {
        id: string;
      }[]
    ).map(({ id }) => id);
  return {
    ...host,
    db: host.bb.storage.database() as unknown as Db,
    spawned,
    fake,
    create,
    of,
    list,
    ann: fake.add("Ann", { proj_1: "editor" }),
    ben: fake.add("Ben", { proj_1: "editor" }),
    vic: fake.add("Vic", { proj_1: "viewer" }),
    boss: fake.add("Bo", { bb: "admin" }),
  };
}
let on: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  on = await setup();
});

describe("automations of several people", () => {
  it("shows a person their own, and everything to who sees everything", async () => {
    const { fake, create, list, ann, ben, boss, harness } = on;
    const mine = await create();
    const anns = await fake.as(ann, () => create());
    expect((await list()).sort()).toEqual([mine.id, anns.id].sort());
    expect(await fake.as(ann, list)).toEqual([anns.id]);
    expect(await fake.as(ben, list)).toEqual([]);
    expect(await fake.as(boss, list)).toHaveLength(2);
    const overview = (await harness.callRpc("automations_overview")) as {
      automations: { automation: { id: string }; person?: string }[];
    };
    expect(
      overview.automations.map(({ automation, person }) => [
        automation.id,
        person,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [mine.id, undefined],
        [anns.id, "Ann"],
      ]),
    );
  });

  it("lets only its maker change or run it", async () => {
    const { fake, create, of, ann, ben, boss } = on;
    const mine = await create();
    for (const name of ["get", "runs", "pause", "delete", "update", "run"])
      await expect(fake.as(ben, of(name, mine.id)), name).rejects.toThrow(
        "not found",
      );
    for (const name of ["update", "resume", "run"])
      await expect(fake.as(boss, of(name, mine.id)), name).rejects.toThrow(
        "Only the person who made",
      );
    await fake.as(boss, of("pause", mine.id));
    const anns = await fake.as(ann, () => create());
    await expect(of("run", anns.id)()).rejects.toThrow("Only the person");
    await of("delete", anns.id)();
    expect(await fake.as(ann, on.list)).toEqual([]);
  });

  it("needs the Editor role, and the owner for a script", async () => {
    const { fake, create, ann, vic } = on;
    await expect(fake.as(vic, () => create())).rejects.toThrow("editor role");
    const script = { mode: "script", script: "id", timeoutMs: 1000 };
    await expect(fake.as(ann, () => create(script))).rejects.toThrow("owner");
    await create(script);
  });

  it("runs with the rights of its maker, and stops when they are gone", async () => {
    const { fake, create, of, ann, spawned, db, harness } = on;
    const anns = await fake.as(ann, () => create());
    await fake.as(ann, of("run", anns.id));
    await expect.poll(() => spawned).toEqual([ann.id]);
    const { runs } = (await harness.callRpc("automations_runs", {
      projectId: "proj_1",
      automationId: anns.id,
    })) as { runs: { id: string }[] };
    await executeAgentRun(
      {
        changed: () => {},
        logger: { error: () => {} } as never,
        actAs: () =>
          Promise.reject(new Refusal({ code: "forbidden", message: "Gone" })),
      },
      db,
      {
        threads: {} as never,
        target: null,
        automation: getAutomation(db, anns.id)!,
        run: runs[0] as never,
        execution: JSON.parse(getAutomation(db, anns.id)!.execution),
        onFailure: () => {},
      },
    );
    expect(getAutomation(db, anns.id)).toMatchObject({
      enabled: false,
      nextRunAt: null,
      lastError: "Gone",
    });
  });

  it("reads the target thread with the rights of its maker", async () => {
    const { fake, create, ann, db } = on;
    const anns = await fake.as(ann, () => create());
    const get = vi.fn();
    const error = new Refusal({ code: "forbidden", message: "Gone" });
    expect(
      await readTargetThread(
        { actAs: () => Promise.reject(error) },
        {
          threads: { get } as never,
          automation: {
            ...getAutomation(db, anns.id)!,
            targetThreadId: "thr_private",
          },
        },
      ),
    ).toEqual({ kind: "failed", error });
    expect(get).not.toHaveBeenCalled();
  });
});
