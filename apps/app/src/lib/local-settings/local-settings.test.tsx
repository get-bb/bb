// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { atom, createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import {
  sidebarFooterCapacityAtom,
  sidebarFooterHiddenAtom,
} from "@/components/sidebar/sidebarFooterPreferences";
import { setPreferredTheme, useThemePreference } from "@/hooks/useTheme";
import { applicationLinkApprovals } from "@/lib/application-url";
import { appQueryClient } from "@/lib/app-query-client";
import { useOpenLinksInAppBrowserPreference } from "@/lib/in-app-browser-link-preference";
import { setMembership } from "@/lib/membership";
import {
  resetPluginSlotStoreForTest,
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { workspaceOpenTargetPreferenceAtom } from "@/lib/workspace-open-target-preference";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { createLocalSettings } from "./index";

const daemon = vi.hoisted(() => ({
  targets: [] as unknown[],
}));
vi.mock("@/lib/system-config-atoms", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  localHostDaemonAccessStateAtom: atom(async () => "available"),
  localHostDaemonReachableAtom: atom(async () => true),
  localWorkspaceOpenTargetsAtom: atom(
    async () => daemon.targets as WorkspaceOpenTarget[],
  ),
  requestLocalHostDaemonAccessAtom: atom(null, async () => true),
}));

beforeEach(() => {
  window.localStorage.clear();
  appQueryClient.clear();
});
afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  setMembership(false);
  delete window.bbDesktop;
});

async function followed<T>(source: {
  subscribe(listener: () => void): () => void;
  getSnapshot(): { status: string; data?: T };
}) {
  const stop = source.subscribe(() => {});
  await waitFor(() => expect(source.getSnapshot().status).toBe("ready"));
  return { stop, read: () => source.getSnapshot().data as T };
}

it("shows one value to the app and to a plugin at once", () => {
  const settings = createLocalSettings(getDefaultStore());
  const app = renderHook(() => useOpenLinksInAppBrowserPreference());
  const links = settings.openLinksInAppBrowser;
  expect(links.observe().getSnapshot().data).toBe(true);
  act(() => links.set(false));
  expect(app.result.current[0]).toBe(false);
  expect(window.localStorage.getItem("bb.openLinksInAppBrowser")).toBe("false");
  act(() => app.result.current[1](true));
  expect(links.observe().getSnapshot().data).toBe(true);
});

it("tells a follower only about a change", () => {
  const { colorScheme } = createLocalSettings();
  const listener = vi.fn();
  const stop = colorScheme.observe().subscribe(listener);
  const theme = renderHook(() => useThemePreference());
  const before = colorScheme.observe().getSnapshot();
  expect(colorScheme.observe().getSnapshot()).toBe(before);
  act(() => colorScheme.set("dark"));
  expect(listener).toHaveBeenCalledTimes(1);
  expect(theme.result.current).toBe("dark");
  act(() => setPreferredTheme("system"));
  expect(colorScheme.observe().getSnapshot().data).toBe("system");
  stop();
});

it("follows whether a member is looking", () => {
  const { isMember } = createLocalSettings();
  const listener = vi.fn();
  const stop = isMember.observe().subscribe(listener);
  setMembership(true);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(isMember.observe().getSnapshot().data).toBe(true);
  stop();
});

it("lists and removes the links that open without asking", async () => {
  const list = vi
    .spyOn(applicationLinkApprovals, "list")
    .mockResolvedValue(["linear", "slack"]);
  const { appLinks } = createLocalSettings();
  expect(appLinks.observe().getSnapshot().status).toBe("loading");
  const { read, stop } = await followed(appLinks.observe());
  expect(read()).toEqual(["linear", "slack"]);
  await appLinks.revoke("linear");
  expect(read()).toEqual([]);
  stop();
  list.mockRestore();
});

it("offers the plugins that can draw a part and keeps the pick", async () => {
  setBuiltinPluginIds(["shell"]);
  for (const pluginId of ["shell", "shell-plus"])
    setPluginSlotRegistrations(
      pluginId,
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "run", languages: ["bash", "sh"], component: () => null },
        ],
      }),
    );
  const { pluginChoices } = createLocalSettings(createStore());
  const { read, stop } = await followed(pluginChoices.observe());
  const row = () => read().find(({ group }) => group === "markdown")!;
  expect(row()).toMatchObject({
    label: "bash, sh code blocks",
    menuLabel: "Plugin for bash, sh code blocks",
    selected: "__automatic__",
  });
  expect(row().options.map(({ title }) => title)).toEqual([
    "Automatic",
    "shell-plus",
    "shell (from bb)",
    "bb (built-in)",
  ]);
  pluginChoices.choose(row().id, "shell/run");
  expect(row().selected).toBe("shell/run");
  pluginChoices.choose("gone", "shell/run");
  stop();
});

it("does not offer a footer item that has no room", async () => {
  const store = createStore();
  store.set(sidebarFooterCapacityAtom, 1);
  const { sidebarFooter } = createLocalSettings(store);
  const { read, stop } = await followed(sidebarFooter.observe());
  const labels = () =>
    read().map(({ label, shown, canShow }) => [label, shown, canShow]);
  expect(labels()).toEqual([
    ["Mobile apps", true, true],
    ["Report a bug", false, false],
  ]);
  sidebarFooter.setShown("builtin:mobile", false);
  expect(store.get(sidebarFooterHiddenAtom)).toEqual(["builtin:mobile"]);
  expect(labels()).toEqual([
    ["Mobile apps", false, false],
    ["Report a bug", true, true],
  ]);
  sidebarFooter.setShown("builtin:mobile", true);
  expect(labels()[0]).toEqual(["Mobile apps", false, false]);
  store.set(sidebarFooterCapacityAtom, null);
  sidebarFooter.setShown("builtin:mobile", true);
  expect(labels()).toEqual([
    ["Report a bug", true, true],
    ["Mobile apps", true, true],
  ]);
  sidebarFooter.move("builtin:mobile", "builtin:report-bug");
  expect(labels()[0]).toEqual(["Mobile apps", true, true]);
  stop();
});

it("says which app opens a folder and which opens a file", async () => {
  const all = { openDirectory: true, openFile: true, openFileAtLine: true };
  daemon.targets = [
    { id: "cursor", label: "Cursor", capabilities: all },
    {
      id: "finder",
      label: "Finder",
      capabilities: { ...all, openFile: false },
    },
  ];
  const store = createStore();
  const { openTargets } = createLocalSettings(store);
  const { read, stop } = await followed(openTargets.observe());
  await waitFor(() => expect(read().directory.options).toHaveLength(2));
  expect(read()).toMatchObject({ access: "available", connected: true });
  expect(read().directory.selected?.id).toBe("cursor");
  expect(read().file.options.map(({ id }) => id)).toEqual(["cursor"]);
  openTargets.choose("directory", "finder");
  expect(read().directory.selected).toMatchObject({
    id: "finder",
    icon: "Folder",
    imageUrl: null,
  });
  expect(store.get(workspaceOpenTargetPreferenceAtom)).toBe("finder");
  await expect(openTargets.requestAccess()).resolves.toBe(true);
  stop();
});

it("lists the commands of bb and of plugins", async () => {
  setBuiltinPluginIds(["notes"]);
  setPluginSlotRegistrations(
    "notes",
    makePluginRegistrationSet({
      commandPaletteActions: [
        {
          id: "new",
          title: "New note",
          defaultShortcut: null,
          target: "app",
          run: () => {},
        } as never,
      ],
    }),
  );
  const { commands } = createLocalSettings();
  const { read, stop } = await followed(commands.observe());
  expect(read().groups.at(-1)).toEqual({
    label: "Plugin commands",
    commands: [
      {
        command: "plugin:notes/new",
        label: "New note",
        description: "Plugin: notes",
      },
    ],
  });
  expect(read().bundled.has("plugin:notes/new")).toBe(true);
  expect(read().pluginDefaults.map(({ command }) => command)).toEqual([
    "plugin:notes/new",
  ]);
  stop();
});

it("offers a browser import only in a desktop app that has it", async () => {
  expect(createLocalSettings().browserImport).toBeNull();
  const listImportSources = vi.fn(async () => ({ sources: [] }));
  window.bbDesktop = { browser: { listImportSources } } as never;
  window.localStorage.setItem(
    "bb:browser-import:records",
    JSON.stringify({
      arc: {
        at: 1,
        profileName: "Work",
        imported: 2,
        skipped: 0,
        skippedDomains: ["a.com", 3],
      },
      dia: { at: "no" },
    }),
  );
  const settings = createLocalSettings(createStore());
  expect(settings).toMatchObject({ isDesktop: true, hasAppBrowser: true });
  const { records, listSources, importCookies } = settings.browserImport!;
  await expect(listSources()).resolves.toEqual({ sources: [] });
  expect(importCookies).toBeUndefined();
  const arc = {
    at: 1,
    profileName: "Work",
    imported: 2,
    skipped: 0,
    skippedDomains: ["a.com"],
  };
  expect(records.observe().getSnapshot().data).toEqual({ arc });
  records.set({ arc: { ...arc, at: 5 } });
  expect(records.observe().getSnapshot().data.arc?.at).toBe(5);
  expect(
    JSON.parse(window.localStorage.getItem("bb:browser-import:records")!),
  ).toEqual({ arc: { ...arc, at: 5 } });
});
