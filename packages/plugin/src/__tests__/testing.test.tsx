// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { definePlugin as defineApp, useObserve, useService } from "../app.js";
import {
  Agents,
  Background,
  Cli,
  Http,
  Interactions,
  Navigate,
  Shell,
  Storage,
  ThreadsView,
  Ui,
  Workspace,
  defineService,
  method,
  state,
} from "../index.js";
import { definePlugin } from "../server.js";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
  rendererOf,
  startEffects,
} from "../testing/app.js";
import {
  createFakeHost,
  fakeService,
  makeActionContext,
  makeDispatchContext,
  startPlugin,
} from "../testing/index.js";

const Notes = defineService("notes", {
  count: state({ output: z.number() }),
  add: method({ input: z.string(), output: z.null() }),
});

it("runs a server entry, and shows what it did", async () => {
  const host = createFakeHost({ pluginId: "notes" });
  await host.storage.kv.set("notes", ["first"]);
  const started = await startPlugin(
    definePlugin({
      inject: [Agents, Background, Cli, Http, Storage],
      provides: [Notes],
      settings: { limit: { type: "string", label: "Limit", default: "2" } },
      apply({ background, cli, http, provide, storage, log }) {
        const read = async () =>
          (await storage.kv.get<string[]>("notes")) ?? [];
        const notes = provide(Notes, {
          count: async () => (await read()).length,
          async add(note) {
            await storage.kv.set("notes", [...(await read()), note]);
            notes.refresh("count");
            return null;
          },
        });
        background.schedule("tidy", "0 * * * *", async () => {
          await storage.kv.delete("notes");
          log.info("tidied");
        });
        cli.register({
          name: "notes",
          summary: "Count notes",
          commands: [],
          run: async () => ({
            exitCode: 0,
            stdout: String((await read()).length),
          }),
        });
        http.route("GET", "/who", (context) =>
          context.json(http.caller(context)),
        );
      },
    }),
    { host },
  );
  const { behavior, inspection } = started.host;
  await started.service(Notes).add("second");
  expect(await started.service(Notes).count()).toBe(2);
  expect(await behavior.runCli([])).toMatchObject({ stdout: "2" });
  const caller = { kind: "owner", serverHostId: "h1" } as const;
  const answer = await behavior.fetchHttp("GET", "/who", { caller });
  expect(await answer.json()).toEqual(caller);
  expect(inspection.registrations.schedules).toMatchObject([{ name: "tidy" }]);
  await behavior.runSchedule("tidy");
  expect(await host.storage.kv.get("notes")).toBeUndefined();
  expect(inspection.logEntries).toContainEqual({
    level: "info",
    message: "tidied",
  });
  expect(inspection.rpcInvalidations.length).toBeGreaterThan(0);
  await host.dispose();
});

it("only starts a plugin in a bb from createFakeHost", async () => {
  await expect(
    startPlugin(definePlugin({ apply() {} }), {
      host: { ...createFakeHost() },
    }),
  ).rejects.toThrow("createFakeHost");
});

it("makes a dispatch context with the names of this API", () => {
  expect(
    makeDispatchContext({ submission: { data: { later: true } } } as never),
  ).toMatchObject({ submission: { data: { later: true } } });
});

const question = {
  id: "pick",
  input: z.object({ title: z.string() }),
  output: z.object({ picked: z.boolean() }),
};

it("reads what an app adds to bb as it was written, and renders it", async () => {
  const stopped = vi.fn();
  const toThread = vi.fn();
  function Page({ subPath }: { subPath: string }) {
    const notes = useService(Notes);
    const { projectId } = Workspace.usePlace();
    const count = useObserve(notes.count());
    return (
      <>
        <button onClick={() => void notes.add("one")}>
          {subPath + " " + String(projectId) + " " + String(count.data ?? "-")}
        </button>
        <Ui.Markdown content="**Hi**" />
      </>
    );
  }
  const app = await loadPluginApp(
    defineApp({
      inject: [
        Interactions,
        Navigate,
        Notes,
        Shell,
        ThreadsView,
        Ui,
        Workspace,
      ],
      apply({ effect, interactions, navigate, shell, threadsView }) {
        shell.navPanel.add({
          id: "page",
          title: "Notes",
          icon: "File",
          path: "notes",
          component: Page,
          usePageTitle: ({ subPath }) => ({ title: "Notes " + subPath }),
        });
        shell.command.add({
          id: "open",
          title: "Open",
          run: () => navigate.toThread("t1"),
        });
        threadsView.messageAction.add({
          id: "save",
          title: "Save",
          item: ({ message }) => ({
            label: message.text ?? "",
            icon: "File",
            run: () => {},
          }),
        });
        interactions.render(question, {
          component: ({ interaction, submit }) => (
            <button onClick={() => void submit({ picked: true })}>
              {interaction.payload.title}
            </button>
          ),
        });
        effect(() => stopped);
      },
    }),
    { pluginId: "notes", core: [fakeInApp(Navigate, { toThread })] },
  );
  const add = vi.fn(async () => null);
  const [page] = addedTo(app, Shell, "navPanel");
  const slot = renderSlot(
    page!,
    { subPath: "all" },
    {
      context: { projectId: "p1" },
      services: [fakeService(Notes, { count: async () => 3, add })],
    },
  );
  fireEvent.click(await slot.findByText("all p1 3"));
  await vi.waitFor(() => expect(add).toHaveBeenCalled());
  expect(slot.inspection.pageTitle).toMatchObject({ title: "Notes all" });
  expect(addedTo(app, Shell, "homepageSection")).toEqual([]);

  const [open] = addedTo(app, Shell, "command");
  await open!.run(makeActionContext() as never);
  expect(toThread).toHaveBeenCalledWith("t1");
  expect(addedTo(app, ThreadsView, "messageAction")).toHaveLength(1);

  const submit = vi.fn(async () => {});
  const card = renderSlot(rendererOf(app, question), {
    interaction: {
      id: "i1",
      threadId: "t1",
      title: "Pick",
      payload: { title: "Yes?" },
      createdAt: 0,
    } as never,
    submit,
    cancel: async () => {},
  });
  fireEvent.click(card.getByText("Yes?"));
  await vi.waitFor(() => expect(submit).toHaveBeenCalledWith({ picked: true }));

  const effects = await startEffects(app, { pluginId: "notes" });
  expect(stopped).not.toHaveBeenCalled();
  await effects.stop();
  expect(stopped).toHaveBeenCalledOnce();
});

it("logs navigation and submits under the names of this API", async () => {
  const app = await loadPluginApp(
    defineApp({
      inject: [Navigate, Shell],
      apply({ shell }) {
        shell.homepageSection.add({
          id: "links",
          title: "Links",
          component() {
            const navigate = useService(Navigate);
            return (
              <button
                onClick={() => {
                  navigate.toPluginPanel("notes", { search: "?a" });
                  navigate.openFilePreview({
                    target: {
                      kind: "workspace",
                      environmentId: "e1",
                      path: "a.md",
                      ref: "HEAD",
                    },
                    location: null,
                  });
                }}
              >
                Go
              </button>
            );
          },
        });
      },
    }),
  );
  const openFilePreview = vi.fn(() => true);
  const [section] = addedTo(app, Shell, "homepageSection");
  const slot = renderSlot(section!, { projectId: null }, { openFilePreview });
  fireEvent.click(slot.getByText("Go"));
  const target = expect.objectContaining({ ref: "HEAD" }) as object;
  expect(slot.inspection.navigateCalls).toEqual([
    { method: "toPluginPanel", path: "notes", options: { search: "?a" } },
    { method: "openFilePreview", options: expect.objectContaining({ target }) },
  ]);
  expect(openFilePreview).toHaveBeenCalledWith(
    expect.objectContaining({ target }),
  );
  await expect(
    loadPluginApp(
      defineApp({
        inject: [Navigate],
        apply: ({ navigate }) => navigate.toThread("t"),
      }),
      { core: [fakeInApp(Navigate, {})] },
    ),
  ).rejects.toThrow('The fake "navigate" has no "toThread"');
});
