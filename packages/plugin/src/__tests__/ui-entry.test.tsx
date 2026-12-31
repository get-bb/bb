// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { createClientRegistry } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  definePlugin,
  Outlet,
  useService,
  type AppContext,
  type AppPlugin,
} from "../app.js";
import {
  Composer,
  defineService,
  local,
  Shell,
  slot,
  Threads,
  Workspace,
} from "../index.js";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
  startEffects,
  type CoreFake,
} from "../testing/app.js";
import { fakeService } from "../testing/index.js";
import { lazy } from "../ui.js";

afterEach(cleanup);

const View = defineService(
  "notes/view",
  { footer: slot<{ noteId: string }>() },
  { on: "app" },
);
const Model = defineService(
  "notes/model",
  { selected: local<() => string>() },
  { on: "app" },
);
const component = () => null;

describe("an app entry", () => {
  it("adds to a slot of the service it provides", async () => {
    const app = await loadPluginApp(
      definePlugin({
        provides: [View],
        apply: (ctx) =>
          ctx.provide(View, {}).footer.add({ id: "own", component }),
      }),
    );
    expect(addedTo(app, View, "footer").map(({ id }) => id)).toEqual(["own"]);
  });

  it("only adds during apply, and starts its effects later", async () => {
    const start = vi.fn();
    const services = [Shell, View] as const;
    let late!: AppContext<
      typeof services,
      readonly [],
      readonly [typeof Model]
    >;
    const app = await loadPluginApp(
      definePlugin({
        inject: services,
        optional: [Model],
        apply(ctx) {
          late = ctx;
          ctx.notesView.footer.add({ id: "one", component });
          ctx.effect(start);
        },
      }),
    );
    expect(() => late.notesView.footer.add({ id: "two", component })).toThrow(
      "during apply",
    );
    expect(() =>
      late.shell.settingsSection.add({ id: "two", component }),
    ).toThrow("during apply");
    expect(() => late.effect(start)).toThrow("during apply");
    expect(() => late.inject([Model], () => {})).toThrow("during apply");
    expect(() => late.provide(Model as never, {} as never)).toThrow(
      "during apply",
    );
    expect(addedTo(app, View, "footer")).toHaveLength(1);

    expect(start).not.toHaveBeenCalled();
    await (await startEffects(app, { pluginId: "notes" })).stop();
    expect(start).toHaveBeenCalledOnce();
  });

  it("has only the services that it lists", async () => {
    await expect(
      loadPluginApp(
        definePlugin({
          inject: [Shell],
          apply: (ctx) => void Reflect.get(ctx, "threads"),
        }),
      ),
    ).rejects.toThrow(
      "ctx.threads is not available. Add its contract to inject",
    );

    const app = await loadPluginApp(
      definePlugin({
        inject: [Shell],
        optional: [Model],
        apply({ shell }) {
          for (const service of [Threads, Model])
            shell.homepageSection.add({
              id: service.id.replace("/", "-"),
              title: "Home",
              component: function Reader() {
                useService(service);
                return null;
              },
            });
        },
      }),
      { without: [Model.id] },
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const [threads, model] = addedTo(app, Shell, "homepageSection");
      expect(() => renderSlot(threads!, { projectId: null })).toThrow(
        '"threads" is not available here. Add it to this app entry\'s inject.',
      );
      expect(() => renderSlot(model!, { projectId: null })).toThrow(
        '"notes/model" is not available. Use it only in what ctx.inject adds.',
      );
    } finally {
      error.mockRestore();
    }
  });

  it("uses bb's own hooks from the services that it lists", async () => {
    const page = (inject: readonly [typeof Shell, ...(typeof Workspace)[]]) =>
      definePlugin({
        inject,
        apply: ({ shell }) =>
          shell.homepageSection.add({
            id: "place",
            title: "Place",
            component: function Place() {
              const { projectId } = Workspace.usePlace();
              return <p>{[projectId, Shell.usePluginId()].join(" ")}</p>;
            },
          }),
      });
    const drawn = async (...[entry, core]: Parameters<typeof load>) => {
      const [section] = addedTo(
        await load(entry, core),
        Shell,
        "homepageSection",
      );
      return renderSlot(
        section!,
        { projectId: null },
        { pluginId: "notes", context: { projectId: "proj_1" } },
      ).container.textContent;
    };
    const load = (entry: AppPlugin, core: CoreFake[] = []) =>
      loadPluginApp(entry, { core });
    expect(await drawn(page([Shell, Workspace]))).toBe("proj_1 notes");
    expect(
      await drawn(page([Shell, Workspace]), [
        fakeInApp(Shell, { usePluginId: () => "stand-in" }),
      ]),
    ).toBe("proj_1 stand-in");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(drawn(page([Shell]))).rejects.toThrow(
      '"workspace" is not available here. Add it to this app entry\'s inject.',
    );
    error.mockRestore();
  });

  it("explains what is wrong with an entry", async () => {
    const services = [View, Shell] as const;
    type Apply = (ctx: AppContext<typeof services>) => unknown;
    const wrong: [Apply, string | RegExp][] = [
      [
        ({ notesView }) =>
          [1, 2].forEach(() => notesView.footer.add({ id: "one", component })),
        /duplicate id "notes:view_footer:one"/,
      ],
      [
        ({ notesView }) => notesView.footer.add({ id: "a b", component }),
        /"id"/,
      ],
      [
        ({ notesView }) =>
          notesView.footer.add({ id: "one", order: Infinity, component }),
        "finite order",
      ],
      [
        ({ notesView }) =>
          notesView.footer.add({ id: "one", component: null as never }),
        /component/,
      ],
      [async () => {}, "must be synchronous"],
    ];
    for (const [apply, reason] of wrong)
      await expect(
        loadPluginApp(
          definePlugin({ inject: services, apply: apply as () => void }),
        ),
      ).rejects.toThrow(reason);

    await expect(
      loadPluginApp(
        definePlugin({
          optional: [View],
          apply: (ctx) => ctx.inject([View], (async () => {}) as () => void),
        }),
      ),
    ).rejects.toThrow("The setup of ctx.inject must be synchronous");

    const app = await loadPluginApp(
      definePlugin({ apply: (ctx) => ctx.effect((async () => {}) as never) }),
    );
    await expect(startEffects(app, { pluginId: "notes" })).rejects.toThrow(
      "must return its cleanup right away",
    );
  });

  it("waits for a part that loads later, which can draw the entry's own slot", async () => {
    const app = await loadPluginApp(
      definePlugin({
        inject: [Shell],
        provides: [View],
        apply: ({ shell }) =>
          shell.settingsSection.add({
            id: "demo",
            component: lazy(async () => {
              await new Promise((resolve) => setTimeout(resolve, 0));
              return {
                default: () => (
                  <Outlet of={View} slot="footer" props={{ noteId: "n1" }}>
                    Nothing yet
                  </Outlet>
                ),
              };
            }),
          }),
      }),
    );
    renderSlot(addedTo(app, Shell, "settingsSection")[0]!, {});
    screen.getByText("Nothing yet");
  });

  it("reaches its services from a part inside a composer customization", async () => {
    function Selected() {
      return <p>{useService(Model).selected()}</p>;
    }
    const app = await loadPluginApp(
      definePlugin({
        inject: [Composer, Model],
        apply: ({ composer }) =>
          composer.customization.add({
            id: "selected",
            banners: [{ id: "banner", component: Selected }],
          }),
      }),
    );
    const [customization] = addedTo(app, Composer, "customization");
    renderSlot(
      customization!.banners![0]!,
      {},
      { services: [fakeService(Model, { selected: () => "n7" })] },
    );
    screen.getByText("n7");
  });
});

describe("a service with local members", () => {
  const provide = (apply: (ctx: AppContext<[], [typeof Model]>) => void) =>
    loadPluginApp(definePlugin({ provides: [Model], apply }));

  it("must be provided once, with every member", async () => {
    await expect(provide(() => {})).rejects.toThrow(
      '"notes/model" is listed in provides, but apply never provided it',
    );
    await expect(
      provide((ctx) => ctx.provide(Model, {} as never)),
    ).rejects.toThrow('"notes/model.selected" is not implemented');
    await expect(
      provide((ctx) => {
        ctx.provide(Model, { selected: () => "n1" });
        ctx.provide(Model, { selected: () => "n2" });
      }),
    ).rejects.toThrow('"notes/model" is already provided');
  });

  it("answers the entry that provides it", async () => {
    const app = await loadPluginApp(
      definePlugin({
        inject: [Shell],
        provides: [Model],
        apply(ctx) {
          ctx.provide(Model, { selected: () => "n1" });
          ctx.shell.homepageSection.add({
            id: "home",
            title: "Home",
            component: function Home() {
              return <p>{useService(Model).selected()}</p>;
            },
          });
        },
      }),
    );
    renderSlot(addedTo(app, Shell, "homepageSection")[0]!, { projectId: null });
    screen.getByText("n1");
  });

  it("changes hands when another version provides it, and goes when that one stops", () => {
    const registry = createClientRegistry();
    const watch = async () => {};
    const stage = (plugin: string) => {
      const owner = new AbortController();
      const { binding, commit } = registry.stage(plugin, owner.signal, watch);
      return { binding, commit, stop: () => owner.abort() };
    };
    const service = { key: "notes:model" } as const;
    const reader = stage("reader");
    const model = reader.binding.service<{ name: string }>(service);
    const seen: (string | undefined)[] = [];
    model.subscribe(() => seen.push(model.getSnapshot()?.name));

    const first = stage("notes");
    first.binding.provide(service, { name: "first" });
    expect(model.getSnapshot()).toBeUndefined();
    first.commit();
    const second = stage("other");
    expect(() => second.binding.provide(service, {})).toThrow("owned");
    second.binding.provideFor("notes", service, { name: "second" });
    expect(() => second.binding.provideFor("notes", service, {})).toThrow(
      "Duplicate",
    );
    second.commit();
    first.stop();
    second.stop();
    expect(seen).toEqual(["first", "second", undefined]);

    reader.stop();
    const third = stage("notes");
    third.binding.provide(service, { name: "third" });
    third.commit();
    expect(seen).toHaveLength(3);
    expect(model.getSnapshot()).toBeUndefined();
  });
});
