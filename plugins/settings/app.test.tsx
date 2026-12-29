// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { defaultAppSettings, defaultExperiments } from "@bb/domain";
import {
  Access,
  Hosts,
  Navigate,
  Projects,
  System,
  Threads,
} from "@get-bb/plugin";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
} from "@get-bb/plugin/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsView } from "./contract";
import type { SystemConfig } from "./shared/config-edits";
import { Actions, always, fakeServers } from "./testing/render-section";
import {
  fakeAppearance,
  fakeGeneral,
  fakeOpenTargets,
  fakePluginChoices,
  pluginChoice,
  testCommands,
} from "./testing/local-settings";

const config = {
  status: "ready",
  data: {
    generalSettings: defaultAppSettings,
    experiments: defaultExperiments,
    performanceDiagnosticsAvailable: true,
  } as SystemConfig,
} as const;
const updateExperiments = vi.fn(() => new Promise<never>(() => {}));
const openUrl = vi.fn(() => true);
const noProjects = always([] as never);
const noMachines = always([] as never);
const app = await loadPluginApp(() => import("./app"), {
  core: [
    fakeInApp(Access, { listCredentials: async () => ({ credentials: [] }) }),
    fakeInApp(Hosts, { observe: () => noMachines }),
    fakeInApp(Navigate, { openUrl, settingsHref: () => "/settings" }),
    fakeInApp(Projects, { observe: () => noProjects }),
    fakeInApp(Threads, { list: async () => [] }),
    fakeInApp(LocalSettings, {
      ...fakeAppearance(),
      ...fakeGeneral(),
      browserImport: null,
      isDesktop: true,
      commands: { observe: () => always(testCommands) },
      openTargets: fakeOpenTargets(),
      pluginChoices: fakePluginChoices([
        pluginChoice({}),
        pluginChoice({ id: "code", group: "markdown" }),
        ...[
          "Navigation",
          "Sidebar thread list",
          "Source code",
          "Diffs",
          "Terminal",
          "Composer",
          "Thread header title",
          "Thread outline",
        ].map((label) =>
          pluginChoice({ id: label, group: "interface", label }),
        ),
      ]),
    }),
    fakeInApp(System, {
      cli: {
        status: async () => ({
          installedPath: null,
          onPath: false,
          shadowedBy: null,
          supported: true,
        }),
        skillsStatus: async () => ({ machines: [] }),
      } as never,
      observe: () => ({ subscribe: () => () => {}, getSnapshot: () => config }),
      settings: { updateExperiments } as never,
      machineEnvironment: {
        list: async () => ({
          builtInGit: { status: "disabled", statusMessage: "Disabled" },
          variables: [],
        }),
      } as never,
    }),
  ],
});
jsdom.reconfigure({ url: "http://192.168.1.20:3000/" });
const servers = fakeServers("local");
const sections = addedTo(app, SettingsView, "section");

afterEach(cleanup);

it.each(sections.map((section) => [section.id, section] as const))(
  "shows every setting that search lists for %s",
  async (_id, section) => {
    renderSlot(section, { Actions }, { servers });
    const titles = section.data.search.settings.map(({ title }) => title);
    await waitFor(() => {
      const anchors = [
        ...document.querySelectorAll<HTMLElement>("[data-settings-anchor]"),
      ].map((element) => element.dataset.settingsAnchor);
      expect(anchors).toEqual(expect.arrayContaining(titles));
    });
  },
);

const sectionNamed = (id: string) =>
  sections.find((section) => section.id === id)!;

it("shows an experiment as on before bb has answered", async () => {
  renderSlot(sectionNamed("experiments"), { Actions });
  const toggle = await screen.findByRole("switch", { name: "Server move" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  expect(updateExperiments).toHaveBeenCalledWith({ serverMove: true });
});

it("opens the community links", async () => {
  renderSlot(sectionNamed("community"), { Actions });
  fireEvent.click(await screen.findByRole("button", { name: "Join Discord" }));
  expect(openUrl).toHaveBeenCalledWith("https://discord.gg/kvBU6tJhcJ");
});

it("hides a setting from search when this bb does not have it", async () => {
  for (const visibility of addedTo(app, SettingsView, "searchVisibility")) {
    const onHiddenChange = vi.fn();
    renderSlot(visibility, { onHiddenChange }, { servers });
    await waitFor(() => expect(onHiddenChange).toHaveBeenLastCalledWith([]));
  }
});

it("hides the choices that no plugin gives", async () => {
  const bare = await loadPluginApp(() => import("./app"), {
    core: [
      fakeInApp(LocalSettings, {
        openTargets: fakeOpenTargets({ access: "unavailable" }),
        pluginChoices: fakePluginChoices([]),
      }),
    ],
  });
  const hidden = async (id: string) => {
    const entry = addedTo(bare, SettingsView, "searchVisibility").find(
      (visibility) => visibility.id === id,
    );
    const onHiddenChange = vi.fn();
    renderSlot(entry!, { onHiddenChange });
    await waitFor(() => expect(onHiddenChange).toHaveBeenCalled());
    return onHiddenChange.mock.lastCall?.[0];
  };
  expect(await hidden("files")).toEqual(["Default apps", "File openers"]);
  expect(await hidden("appearance")).toEqual([
    "Navigation",
    "Sidebar thread list",
    "Source code",
    "Diffs",
    "Terminal",
    "Composer",
    "Thread header title",
    "Thread outline",
    "Markdown",
  ]);
});
