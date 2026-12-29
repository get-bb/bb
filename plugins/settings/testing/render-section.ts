import { createElement, type ReactNode } from "react";
import { defaultAppSettings, defaultExperiments, type Host } from "@bb/domain";
import { Hosts, Navigate, System } from "@get-bb/plugin";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
  type CoreFake,
  type RenderSlotOptions,
} from "@get-bb/plugin/testing/app";
import { vi } from "vitest";
import { SettingsView, type SettingsChange } from "../contract";
import type { SystemConfig } from "../shared/config-edits";

export const testConfig = {
  generalSettings: defaultAppSettings,
  experiments: defaultExperiments,
  performanceDiagnosticsAvailable: true,
} as SystemConfig;

export function always<Data>(data: Data) {
  const snapshot = { status: "ready", data } as const;
  return { subscribe: () => () => {}, getSnapshot: () => snapshot };
}

export const Actions = ({ children }: { children: ReactNode }) =>
  createElement("header", null, children);

export const fakeHosts = (hosts: readonly Host[]) =>
  fakeInApp(Hosts, { observe: (() => always(hosts)) as never });

export function fakeServers(kind: "local" | "custom") {
  return {
    status: "ready" as const,
    servers: [
      { id: kind, name: "bb", origin: "http://localhost", active: true, kind },
    ],
    switchTo: () => {},
    addServer: null,
    accountSignIn: null,
  };
}

const defaults = (): CoreFake[] => {
  const config = always(testConfig);
  return [
    fakeInApp(System, { observe: () => config }),
    fakeInApp(Navigate, {
      settingsHref: (target) => `/settings/${target?.section ?? ""}`,
      toSettings: () => {},
    }),
  ];
};

function loadSettings(core: readonly CoreFake[]) {
  const own = new Set(core.map((fake) => fake.id));
  return loadPluginApp(() => import("../app"), {
    core: [...defaults().filter((fake) => !own.has(fake.id)), ...core],
  });
}

function withTell(slot: ReturnType<typeof renderSlot>) {
  return {
    ...slot,
    tell: (...changes: SettingsChange[]) =>
      slot.emitRealtime("svc.bb--settings.changed", { changes }),
  };
}

export async function renderSection(
  id: string,
  core: readonly CoreFake[] = [],
  options?: RenderSlotOptions,
) {
  const section = addedTo(
    await loadSettings(core),
    SettingsView,
    "section",
  ).find((entry) => entry.id === id);
  if (section === undefined) throw new Error(`No section "${id}"`);
  return withTell(renderSlot(section, { Actions }, options));
}

export async function hiddenSettings(
  id: string,
  core: readonly CoreFake[],
  options?: RenderSlotOptions,
): Promise<() => readonly string[] | undefined> {
  const visibility = addedTo(
    await loadSettings(core),
    SettingsView,
    "searchVisibility",
  ).find((entry) => entry.id === id);
  if (visibility === undefined) throw new Error(`No search visibility "${id}"`);
  const onHiddenChange = vi.fn();
  renderSlot(visibility, { onHiddenChange }, options);
  return () => onHiddenChange.mock.lastCall?.[0];
}

export async function renderDetail(
  section: string,
  id: string,
  core: readonly CoreFake[] = [],
  onRemoved: () => void = () => {},
) {
  const detail = addedTo(await loadSettings(core), SettingsView, "detail").find(
    (entry) => entry.id === section,
  );
  if (detail === undefined) throw new Error(`No page of one "${section}"`);
  return withTell(renderSlot(detail, { Actions, id, onRemoved }));
}
