import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { AppSettings, ExperimentUpdates } from "@bb/domain";
import { System, type Client } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import { showErrorToast } from "@get-bb/plugin/ui";
import {
  createConfigEdits,
  withEdits,
  type SystemConfig,
} from "./config-edits";

type SystemCalls = Client<typeof System, "app">;
const editsOf = new WeakMap<
  SystemCalls,
  ReturnType<typeof createConfigEdits>
>();

function editsFor(system: SystemCalls) {
  let edits = editsOf.get(system);
  if (edits === undefined) {
    edits = createConfigEdits({
      saveGeneral: (settings) => system.settings.updateGeneral(settings),
      saveExperiments: (updates) => system.settings.updateExperiments(updates),
      onError: (error, fallbackMessage) =>
        showErrorToast({ error, fallbackMessage }),
    });
    editsOf.set(system, edits);
  }
  return edits;
}

export function useSystemConfig(): SystemConfig | null {
  const system = useService(System);
  const edits = editsFor(system);
  const observed = useObserve(system.observe());
  const pending = useSyncExternalStore(edits.subscribe, edits.getSnapshot);
  const saved = observed.data ?? null;
  useEffect(() => {
    if (saved !== null) edits.read(saved);
  }, [edits, saved]);
  return useMemo(
    () => (saved === null ? null : withEdits(saved, pending)),
    [saved, pending],
  );
}

export function useUpdateGeneralSettings(): (
  patch: Partial<AppSettings>,
) => Promise<unknown> {
  const edits = editsFor(useService(System));
  return edits.updateGeneral;
}

export function useUpdateExperiments(): (updates: ExperimentUpdates) => void {
  const edits = editsFor(useService(System));
  return edits.updateExperiments;
}
