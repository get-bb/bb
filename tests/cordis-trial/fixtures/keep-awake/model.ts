import {
  defineService,
  type Observable,
  type StreamSnapshot,
  type ServiceClient,
} from "@get-bb/plugin-sdk/next";
import type { keepAwake } from "./configuration.js";

type ConfigurationService = ServiceClient<typeof keepAwake>;
type ConfigurationView = Awaited<
  ReturnType<ConfigurationService["getConfiguration"]>
>;
type State = {
  view: ConfigurationView | null;
  saveState: "idle" | "saving" | "saved" | "error";
  error: string | null;
};
type Model = Observable<State> & {
  updateConfiguration(
    update: (current: ConfigurationView) => ConfigurationView,
  ): void;
};

export const settingsModel = defineService<Model>("keep-awake:settings");

export function createSettingsModel(
  source: Observable<StreamSnapshot<ConfigurationView>>,
  service: Pick<ConfigurationService, "setConfiguration">,
): Model {
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let state: State = { view: null, saveState: "idle", error: null };
  let confirmed: ConfigurationView | null = null;
  let revision = 0;
  let queue = Promise.resolve();

  function publish(next: State) {
    state = next;
    for (const listener of listeners) listener();
  }
  function saved(view: ConfigurationView) {
    confirmed = view;
    publish({ view, saveState: "saved", error: null });
  }
  function failed(error: unknown) {
    publish({
      view: confirmed,
      saveState: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
  function sync() {
    if (state.saveState === "saving") return;
    const snapshot = source.getSnapshot();
    if (snapshot.status === "ready") saved(snapshot.data);
    if (snapshot.status === "error") failed(snapshot.error);
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (!stop) {
        stop = source.subscribe(sync);
        sync();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          stop?.();
          stop = undefined;
        }
      };
    },
    updateConfiguration(update) {
      if (!state.view) return;
      const view = update(state.view);
      if (view === state.view) return;
      const current = ++revision;
      publish({ view, saveState: "saving", error: null });
      queue = queue.then(async () => {
        try {
          const result = await service.setConfiguration({
            enabled: view.enabled,
            selection: view.selection,
          });
          confirmed = result;
          if (current === revision) saved(result);
        } catch (error) {
          if (current === revision) failed(error);
        }
      });
    },
  };
}
