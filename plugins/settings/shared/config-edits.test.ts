import { defaultAppSettings, defaultExperiments } from "@bb/domain";
import { expect, it, vi } from "vitest";
import {
  createConfigEdits,
  withEdits,
  type SystemConfig,
} from "./config-edits";

const config = {
  generalSettings: defaultAppSettings,
  experiments: defaultExperiments,
} as SystemConfig;
const flush = () => new Promise((resolve) => setTimeout(resolve));

function setup(save: () => Promise<unknown> = async () => {}) {
  const saveGeneral = vi.fn(save);
  const saveExperiments = vi.fn(save);
  const onError = vi.fn();
  const edits = createConfigEdits({ saveGeneral, saveExperiments, onError });
  const read = (saved: SystemConfig) => {
    edits.read(saved);
    return withEdits(saved, edits.getSnapshot());
  };
  return { edits, read, saveGeneral, saveExperiments, onError };
}

it("shows a change at once and keeps it until bb has read it back", async () => {
  const { edits, read } = setup();
  read(config);
  edits.updateExperiments({ serverMove: true });
  expect(read(config).experiments.serverMove).toBe(true);
  await flush();
  expect(read(config).experiments.serverMove).toBe(true);

  const saved = {
    ...config,
    experiments: { ...config.experiments, serverMove: true },
  };
  expect(read(saved).experiments.serverMove).toBe(true);
  expect(edits.getSnapshot()).toEqual([]);
});

it("does not bring back a value that changed elsewhere later", async () => {
  const { edits, read } = setup();
  read(config);
  void edits.updateGeneral({ earlyAdopter: true });
  await flush();
  const elsewhere = {
    ...config,
    generalSettings: { ...config.generalSettings, earlyAdopter: false },
  };
  expect(read(elsewhere).generalSettings.earlyAdopter).toBe(false);
});

it("goes back and says so when saving fails", async () => {
  const { edits, read, onError } = setup(async () => {
    throw new Error("offline");
  });
  read(config);
  edits.updateExperiments({ serverMove: true });
  await flush();
  expect(read(config).experiments.serverMove).toBe(
    config.experiments.serverMove,
  );
  expect(onError).toHaveBeenCalledWith(
    new Error("offline"),
    "Failed to update experiments.",
  );
});

it("sends every waiting general change together, in order", async () => {
  const { edits, read, saveGeneral } = setup();
  read(config);
  void edits.updateGeneral({ earlyAdopter: true });
  void edits.updateGeneral({ onboardingCompletedAt: null });
  await flush();
  expect(saveGeneral).toHaveBeenCalledTimes(2);
  expect(saveGeneral).toHaveBeenLastCalledWith({
    ...config.generalSettings,
    earlyAdopter: true,
    onboardingCompletedAt: null,
  });
});
