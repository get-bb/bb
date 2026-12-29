import { defaultAppSettings, defaultExperiments } from "@bb/domain";
import { System } from "@get-bb/plugin";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
  type CoreFake,
} from "@get-bb/plugin/testing/app";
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

const defaults = (): CoreFake[] => [
  fakeInApp(System, { observe: () => always(testConfig) }),
];

export async function renderSection(
  id: string,
  core: readonly CoreFake[] = [],
) {
  const own = new Set(core.map((fake) => fake.id));
  const app = await loadPluginApp(() => import("../app"), {
    core: [...defaults().filter((fake) => !own.has(fake.id)), ...core],
  });
  const section = addedTo(app, SettingsView, "section").find(
    (entry) => entry.id === id,
  );
  if (section === undefined) throw new Error(`No section "${id}"`);
  const slot = renderSlot(section, {});
  return {
    ...slot,
    tell: (...changes: SettingsChange[]) =>
      slot.emitRealtime("svc.bb--settings.changed", { changes }),
  };
}
