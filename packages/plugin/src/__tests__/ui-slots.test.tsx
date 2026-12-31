// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { definePlugin, type AppContext } from "../app.js";
import { loadPluginApp } from "../bb-only/testing/app.js";
import { Composer, Shell, ThreadsView } from "../index.js";
import { addedTo, renderSlot } from "../testing/app.js";
import type { CodeFenceRendererProps, FileOpenerProps } from "../ui.js";

afterEach(cleanup);

const services = [Composer, Shell, ThreadsView] as const;
const load = (apply: (ctx: AppContext<typeof services>) => void) =>
  loadPluginApp(definePlugin({ inject: services, apply }), {
    pluginId: "notes",
  });
const component = () => null;
const view = { id: "sample", title: "Sample", component };

it("puts each entry where bb looks for it", async () => {
  const app = await load(({ composer, shell, threadsView }) => {
    composer.renderer.add(view);
    shell.appOverlay.add({ id: "sample", component });
    shell.codeFenceRenderer.add({
      id: "sample",
      languages: ["demo", "demo-alt"],
      component,
    });
    shell.environmentProviderInputs.add({
      environmentProviderId: "demo",
      component,
    });
    shell.homepageSection.add(view);
    shell.icon.add({ name: "Demo", component });
    shell.machineProviderInputs.add({ machineProviderId: "demo", component });
    shell.sourceCodeRenderer.add(view);
    shell.terminalRenderer.add(view);
    threadsView.headerRow.add(view);
    threadsView.headerTitle.add(view);
    threadsView.messageDirective.add({ id: "sample", component });
    threadsView.messageMetadata.add({ ...view, placement: "actionRow" });
    threadsView.rail.add(view);
    threadsView.railOutline.add(view);
    threadsView.timelineRenderer.add({ kind: "tool", component });
    shell.providerIcon.add({
      providerId: "demo",
      providerKind: "machine",
      icon: component,
    });
    shell.agentPresentation.add({
      providerId: "demo",
      threadHeader: component,
      message: component,
      timelineFooter: component,
      activity: "compact",
      icon: component,
    });
    threadsView.contextItem.add({
      id: "sample",
      title: "Sample",
      group: "notes",
      banner: { summary: component },
      card: { row: component },
    });
  });
  for (const entries of [
    app.appOverlays,
    app.codeFenceRenderers,
    app.composers,
    app.environmentProviderInputs,
    app.homepageSections,
    app.icons,
    app.machineProviderInputs,
    app.messageDirectives,
    app.messageMetadata,
    app.sourceCodeRenderers,
    app.terminalRenderers,
    app.threadHeaderRows,
    app.threadHeaderTitles,
    app.threadRails,
    app.threadRailOutlines,
    app.timelineRenderers,
  ])
    expect(entries).toEqual([expect.objectContaining({ component })]);
  expect(app.codeFenceRenderers[0]?.languages).toEqual(["demo", "demo-alt"]);
  expect(app.messageMetadata[0]?.placement).toBe("actionRow");
  expect(app.providerIcons).toEqual([
    { providerId: "demo", providerKind: "machine", icon: component },
    {
      providerId: "demo",
      providerKind: "agent",
      icon: component,
      threadHeader: component,
      message: component,
      timelineFooter: component,
      activity: "compact",
    },
  ]);
  expect(addedTo(app, Shell, "agentPresentation")[0]?.activity).toBe("compact");
  expect(app.threadContextItems).toMatchObject([
    { id: "sample", group: "notes", banner: { summary: component } },
  ]);
});

it("lets an agent hide routine activity and render a working footer", async () => {
  const app = await load(({ shell }) => {
    shell.agentPresentation.add({
      providerId: "chat",
      icon: component,
      activity: "hidden",
      timelineFooter: ({ working }) => (working ? <span>Waiting</span> : null),
    });
  });
  expect(app.providerIcons[0]).toMatchObject({
    activity: "hidden",
    timelineFooter: expect.any(Function),
  });
});

it("keeps an older agent icon registration working and rejects invalid activity", async () => {
  const previous = {
    providerId: "demo",
    providerKind: "agent",
    icon: component,
    threadHeader: component,
    activity: "compact",
  } as const;
  const app = await load(({ shell }) => shell.providerIcon.add(previous));
  expect(app.providerIcons).toEqual([previous]);
  const invalid = { providerId: "demo", icon: component, activity: "verbose" };
  await expect(
    load(({ shell }) =>
      Reflect.apply(shell.agentPresentation.add, shell.agentPresentation, [
        invalid,
      ]),
    ),
  ).rejects.toThrow(/compact/);
});

it("gives bb the fields of a page, a tab and a settings section that it reads", async () => {
  const usePageTitle = () => null;
  const useBadge = () => null;
  const validate = (value: unknown): value is string =>
    typeof value === "string";
  const app = await load(({ shell }) => {
    shell.navPanel.add({
      ...view,
      icon: "ListTodo",
      path: "tasks",
      sidebar: component,
      headerTitle: component,
      usePageTitle,
      useBadge,
      hideFromNavigation: true,
    });
    shell.tab.add({
      ...view,
      icon: "File",
      context: { kind: "thread" },
      availability: "fixed",
      target: { validate },
    });
    shell.settingsSection.add({ id: "options", page: "mobile", component });
  });
  expect(app.navPanels[0]).toMatchObject({
    experimental_sidebar: component,
    experimental_headerTitle: component,
    experimental_usePageTitle: usePageTitle,
    experimental_useBadge: useBadge,
    experimental_hideFromNavigation: true,
  });
  expect(app.tabs[0]).toMatchObject({ experimental_target: { validate } });
  expect(app.settingsSections[0]?.experimental_page).toBe("mobile");
});

it("hands a view the very page, element, contents and original that bb gave", async () => {
  const seen: object[] = [];
  const shown = {
    ...view,
    component: (props: object) => {
      seen.push(props);
      return null;
    },
  };
  const app = await load(({ shell, threadsView }) => {
    shell.sidebarNavigation.add(shown);
    threadsView.list.add(shown);
    shell.diffRenderer.add(shown);
    shell.browserToolbarAction.add(shown);
  });
  for (const [entry, name] of [
    [app.experimentalSidebarNavigations[0], "Original"],
    [app.threadLists[0], "scrollElement"],
    [app.diffRenderers[0], "fullFileContents"],
    [app.browserToolbarActions[0], "page"],
  ] as const) {
    const View = entry!.component as React.ComponentType<object>;
    const value = {};
    render(<View {...{ ["experimental_" + name]: value, other: "ok" }} />);
    const props = seen.pop()!;
    expect(props).toStrictEqual({ [name]: value, other: "ok" });
    expect(Reflect.get(props, name)).toBe(value);
  }
});

it("opens a file with its lines and machine, and can show bb's own view", async () => {
  const seen: FileOpenerProps[] = [];
  const app = await load(({ shell }) => {
    shell.fileOpener.add({
      id: "docs",
      title: "Docs",
      extensions: ["md"],
      filenames: ["README"],
      component(props) {
        seen.push(props);
        return <props.Original />;
      },
    });
  });
  const opener = app.fileOpeners[0]!;
  expect(opener.filenames).toEqual(["readme"]);
  const lineRange = { startLineNumber: 3, endLineNumber: 7 };
  const source = {
    kind: "host",
    threadId: null,
    projectId: null,
    environmentId: null,
  } as const;
  const Opener = opener.component;
  const file = { path: "README", Original: () => <p>Built-in</p> };
  const { rerender } = render(
    <Opener
      {...file}
      source={{ ...source, experimental_hostId: "h1" }}
      experimental_lineRange={lineRange}
    />,
  );
  screen.getByText("Built-in");
  expect(seen[0]?.lineRange).toBe(lineRange);
  expect(seen[0]?.source).toStrictEqual({ ...source, hostId: "h1" });
  expect(seen[0]).not.toHaveProperty("experimental_lineRange");
  rerender(
    <Opener {...file} source={source} experimental_lineRange={null as never} />,
  );
  const plain = seen.at(-1)?.source;
  expect(plain).toStrictEqual(source);
  rerender(
    <Opener {...file} source={source} experimental_lineRange={null as never} />,
  );
  expect(seen.at(-1)?.source).toBe(plain);
});

it("draws a directive and a code block with the props that bb gives", async () => {
  const app = await load(({ shell, threadsView }) => {
    threadsView.messageDirective.add({
      id: "card",
      component: ({ attributes, source }) => attributes.title ?? source,
    });
    shell.codeFenceRenderer.add({
      id: "block",
      languages: ["demo"],
      component: ({ status, code }: CodeFenceRendererProps) =>
        status === "closed" ? code : "Writing",
    });
  });
  const [card] = addedTo(app, ThreadsView, "messageDirective");
  const [block] = addedTo(app, Shell, "codeFenceRenderer");
  renderSlot(card!, { attributes: { title: "A card" }, source: "" } as never);
  screen.getByText("A card");
  renderSlot(block!, { status: "open", code: "x = 1" } as never);
  screen.getByText("Writing");
  renderSlot(block!, { status: "closed", code: "x = 1" } as never);
  screen.getByText("x = 1");
});

it("refuses a second entry with the same name, and one without a component", async () => {
  const opener = { id: "docs", title: "Docs", extensions: [], component };
  const fence = { id: "a", languages: ["demo"], component };
  const wrong: [(ctx: AppContext<typeof services>) => void, RegExp][] = [
    [
      ({ shell }) =>
        [1, 2].forEach(() => shell.icon.add({ name: "Demo", component })),
      /duplicate icon/,
    ],
    [
      ({ shell }) => [1, 2].forEach(() => shell.fileOpener.add(opener)),
      /duplicate id/,
    ],
    [
      ({ shell }) =>
        ["a", "b"].forEach((id) =>
          shell.codeFenceRenderer.add({ ...fence, id }),
        ),
      /duplicate language "demo"/,
    ],
    [
      ({ threadsView }) =>
        [1, 2].forEach(() =>
          threadsView.messageDirective.add({ id: "card", component }),
        ),
      /duplicate id/,
    ],
    [
      ({ shell }) =>
        [1, 2].forEach(() =>
          shell.settingsSection.add({ id: "same", component }),
        ),
      /duplicate id/,
    ],
    [
      ({ shell }) =>
        shell.fileOpener.add({ ...opener, component: null as never }),
      /component/,
    ],
    [
      ({ threadsView }) =>
        threadsView.list.add({ ...view, component: null as never }),
      /component/,
    ],
    [
      ({ threadsView }) => threadsView.rail.add(null as never),
      /expected a registration/,
    ],
  ];
  for (const [apply, reason] of wrong)
    await expect(load(apply)).rejects.toThrow(reason);
});
