import { z } from "zod";
import {
  call,
  derive,
  plugin,
  point,
  service,
  state,
  type Cell,
  type Source,
} from "./zero.js";

export type Machine = { id: string; name: string };
export type Decision =
  | { action: "proceed" }
  | { action: "wait"; reason: string };
export type Turn = { machine: Machine | null; joining: boolean };

export const store = service<{
  cell<S extends z.ZodType>(
    key: string,
    schema: S,
    initial: z.output<S>,
  ): Promise<Source<z.output<S>>>;
}>("bb:store");
export const machines = service<{ list: Cell<readonly Machine[]> }>(
  "bb:machines",
);
export const threads = service<{
  running: Cell<readonly { machine: string }[]>;
}>("bb:threads");
export const gate = point<(turn: Turn) => Decision>("bb:gate");

const limitsConfig = z.object({
  overall: z.number().nullable(),
  machines: z.record(z.string(), z.number()),
});
const limitsView = z.object({
  overall: z.number().nullable(),
  machines: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      cores: z.number().nullable(),
      limit: z.number(),
    }),
  ),
});
export const limits = service("concurrency-limit:limits", {
  view: state(limitsView),
  configure: call(limitsConfig, z.void()),
});
export const probe = service("concurrency-limit:probe", {
  cores: call(z.void(), z.number().int().positive()),
});

export const limitsHost = (cores: () => number) =>
  plugin({}, (_, scope) => scope.provide(probe, { cores }));

export const limitsServer = plugin(
  { store, machines, threads },
  async ({ store, machines, threads }, scope) => {
    const config = await store.cell("configuration", limitsConfig, {
      overall: null,
      machines: {},
    });
    const cores = await store.cell(
      "cores",
      z.record(z.string(), z.number()),
      {},
    );

    scope.each(probe, async (machine, _, id) => {
      const count = await machine.cores();
      await cores.set({ ...cores.get(), [id]: count });
    });

    const view = derive(
      [config, cores, machines.list],
      (config, cores, machines) => ({
        overall: config.overall,
        machines: machines.map(({ id, name }) => ({
          id,
          name,
          cores: cores[id] ?? null,
          limit: config.machines[id] ?? cores[id] ?? 1,
        })),
      }),
    );
    scope.provide(limits, { view, configure: config.set });

    scope.provide(
      gate,
      derive(
        [view, threads.running],
        (view, running) =>
          (turn: Turn): Decision => {
            const wait = (limit: number, where: string): Decision => ({
              action: "wait",
              reason: `${limit} of ${limit} running on ${where}`,
            });
            if (turn.joining) return { action: "proceed" };
            if (view.overall !== null && running.length >= view.overall)
              return wait(view.overall, "all hosts");
            const machine = view.machines.find(
              (m) => m.id === turn.machine?.id,
            );
            const used = running.filter(
              (t) => t.machine === machine?.id,
            ).length;
            return machine && used >= machine.limit
              ? wait(machine.limit, `host ${machine.name}`)
              : { action: "proceed" };
          },
      ),
    );
  },
);

const awakeConfig = z.object({
  enabled: z.boolean(),
  only: z.array(z.string()).nullable(),
});
export const awake = service("keep-awake:settings", {
  config: state(awakeConfig),
  configure: call(awakeConfig, z.void()),
});
export const inhibitor = service("keep-awake:inhibitor", {
  set: call(z.boolean(), z.void()),
});

export const awakeServer = plugin({ store }, async ({ store }, scope) => {
  const config = await store.cell("configuration", awakeConfig, {
    enabled: false,
    only: null,
  });
  scope.provide(awake, { config, configure: config.set });
  scope.each(inhibitor, (machine, scope, id) => {
    scope.on(config, ({ enabled, only }) =>
      machine.set(enabled && (only?.includes(id) ?? true)),
    );
  });
});
