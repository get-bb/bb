import type { AppSettings, ExperimentUpdates } from "@bb/domain";
import type { Client, System } from "@get-bb/plugin";

export type SystemConfig = Awaited<
  ReturnType<Client<typeof System, "app">["config"]>
>;
type Part = "generalSettings" | "experiments";

interface Edit {
  readonly part: Part;
  readonly patch: Readonly<Record<string, unknown>>;
  savedOver: SystemConfig | null;
}

interface ConfigEditsOptions {
  saveGeneral(settings: AppSettings): Promise<unknown>;
  saveExperiments(updates: ExperimentUpdates): Promise<unknown>;
  onError(error: unknown, message: string): void;
}

const sameValue = (left: unknown, right: unknown) =>
  Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);

function isShown({ part, patch }: Edit, config: SystemConfig): boolean {
  const values = config[part] as Readonly<Record<string, unknown>>;
  return Object.keys(patch).every((key) => sameValue(values[key], patch[key]));
}

const isWaiting = (edit: Edit, saved: SystemConfig) =>
  edit.savedOver === null || edit.savedOver === saved;

export function withEdits(
  saved: SystemConfig,
  edits: readonly Edit[],
): SystemConfig {
  return edits
    .filter((edit) => isWaiting(edit, saved))
    .reduce(
      (current, { part, patch }) => ({
        ...current,
        [part]: { ...current[part], ...patch },
      }),
      saved,
    );
}

export function createConfigEdits({
  saveGeneral,
  saveExperiments,
  onError,
}: ConfigEditsOptions) {
  let edits: readonly Edit[] = [];
  let latest: SystemConfig | null = null;
  let general: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  const change = (next: readonly Edit[]) => {
    edits = next;
    for (const listener of listeners) listener();
  };
  async function save(
    edit: Edit,
    send: () => Promise<unknown>,
    message: string,
  ): Promise<void> {
    try {
      await send();
      edit.savedOver = latest;
      if (latest !== null && isShown(edit, latest))
        change(edits.filter((other) => other !== edit));
    } catch (error) {
      change(edits.filter((other) => other !== edit));
      onError(error, message);
    }
  }
  function add(part: Part, patch: Edit["patch"]): Edit {
    const edit: Edit = { part, patch, savedOver: null };
    change([...edits, edit]);
    return edit;
  }
  return {
    getSnapshot: () => edits,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    read(saved: SystemConfig): void {
      latest = saved;
      const waiting = edits.filter((edit) => isWaiting(edit, saved));
      if (waiting.length < edits.length) change(waiting);
    },
    updateGeneral(patch: Partial<AppSettings>): Promise<unknown> {
      const edit = add("generalSettings", patch);
      general = general.then(() =>
        save(
          edit,
          async () => {
            if (latest === null)
              throw new Error("General settings have not loaded yet.");
            await saveGeneral(withEdits(latest, edits).generalSettings);
          },
          "Failed to update general settings.",
        ),
      );
      return general;
    },
    updateExperiments(updates: ExperimentUpdates): void {
      const edit = add("experiments", updates);
      void save(
        edit,
        () => saveExperiments(updates),
        "Failed to update experiments.",
      );
    },
  };
}
