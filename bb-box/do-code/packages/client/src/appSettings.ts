// A person's settings as the page keeps them: Do Code's own `AppSettings` (`users.appSettings`,
// saved whole with `users.saveAppSettings`), with the deployment's models and the person's
// default among them (`models.list`, `users.current`) that a new thread's model is chosen from.
// The settings pages, the model picker and a new thread read these; a change is shown at once
// and saved on its way. See docs/backend-for-front.md, "Settings".
import {
  DEFAULT_APP_SETTINGS,
  isThinkingLevel,
  readAppSettings,
  type AppSettings,
  type ModelChoice,
  type ModelOption,
  type ThinkingLevel,
} from "@do-code/protocol";

/** The deployment's models, and what a new thread starts on where the person chose nothing. */
export type ModelCatalog = {
  readonly models: readonly ModelOption[];
  /** The person's default model (Account) where it is offered, else the deployment's. */
  readonly defaultModel: string;
  /** The person's default thinking (Account), if they chose one. */
  readonly defaultThinking?: ThinkingLevel;
};

/**
 * `empty`: nothing is known yet. `cached`: kept from an earlier visit, or the last read failed.
 * `live`: read from the server on this visit.
 */
export type AppSettingsStatus = "empty" | "cached" | "live";

export type AppSettingsState = {
  /** The settings in effect: what was saved over the defaults, with changes on their way. */
  readonly settings: AppSettings;
  /** Null until the models were read once (or kept from an earlier visit). */
  readonly catalog: ModelCatalog | null;
  readonly status: AppSettingsStatus;
};

/** What a page keeps between visits, so a page that cannot reach the server has them. */
export type AppSettingsKept = {
  readonly saved: Partial<AppSettings>;
  readonly catalog: ModelCatalog;
};

export type AppSettingsStorage = {
  read(): AppSettingsKept | undefined;
  write(kept: AppSettingsKept): void;
};

export type AppSettingsOptions = {
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call(op: string, input: Record<string, unknown>): Promise<unknown>;
  storage?: AppSettingsStorage;
  /**
   * The workspace the page's new threads start in: its sign-ins count toward the models
   * offered, beside the person's own and the deployment's. Left out, only those two do.
   */
  workspaceId?: string;
};

export type AppSettingsStore = ReturnType<typeof createAppSettings>;

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 15_000;

/** The models and the person's defaults, as `models.list` and `users.current` answer them. */
export function catalogOf(
  listed: { models?: readonly ModelOption[]; default?: string } | undefined,
  me: { defaults?: { model?: string | null; thinking?: string | null } } | undefined,
): ModelCatalog {
  const models = listed?.models ?? [];
  const mine = me?.defaults;
  const chosen = models.some((model) => model.id === mine?.model) ? mine?.model : undefined;
  const thinking = mine?.thinking;
  return {
    models,
    defaultModel: chosen ?? listed?.default ?? models[0]?.id ?? "",
    ...(typeof thinking === "string" && isThinkingLevel(thinking)
      ? { defaultThinking: thinking }
      : {}),
  };
}

/**
 * The settings in effect: what was saved over the defaults. A new thread's model that was never
 * saved is the default model; one the deployment no longer offers gives way to it too.
 */
export function resolveAppSettings(
  saved: Partial<AppSettings>,
  catalog: ModelCatalog | null,
): AppSettings {
  const settings = { ...DEFAULT_APP_SETTINGS, ...saved };
  const fallback: ModelChoice | null =
    catalog === null || catalog.defaultModel === "" ? null : { model: catalog.defaultModel };
  if (!("newThreadModel" in saved)) return { ...settings, newThreadModel: fallback };
  const chosen = settings.newThreadModel;
  if (
    chosen !== null &&
    catalog !== null &&
    !catalog.models.some((model) => model.id === chosen.model)
  ) {
    return { ...settings, newThreadModel: fallback };
  }
  return settings;
}

export function createAppSettings(options: AppSettingsOptions) {
  const kept = options.storage?.read();
  let saved: Partial<AppSettings> = kept?.saved ?? {};
  let catalog: ModelCatalog | null = kept?.catalog ?? null;
  let status: AppSettingsStatus = kept === undefined ? "empty" : "cached";
  /** Changes on their way to the server, oldest first. */
  let pending: Array<Partial<AppSettings>> = [];
  let current: AppSettingsState | undefined;
  const listeners = new Set<() => void>();
  let closed = false;
  let retryMs = RETRY_MIN_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let reading: Promise<void> | undefined;
  /** Saves go one after another, each with everything changed before it. */
  let saving: Promise<void> = Promise.resolve();

  const changed = () => {
    current = undefined;
    for (const listener of [...listeners]) listener();
  };
  const keep = () => {
    if (catalog !== null) options.storage?.write({ saved, catalog });
  };
  const withPending = (): Partial<AppSettings> => Object.assign({}, saved, ...pending);

  const read = async (): Promise<void> => {
    const [listed, me, mine] = await Promise.all([
      options
        .call(
          "models.list",
          options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId },
        )
        .catch(() => undefined),
      options.call("users.current", {}).catch(() => undefined),
      options.call("users.appSettings", {}),
    ]);
    if (closed) return;
    catalog = catalogOf(listed as never, me as never);
    saved = readAppSettings((mine as { settings?: unknown } | undefined)?.settings);
    status = "live";
    retryMs = RETRY_MIN_MS;
    keep();
    changed();
  };

  const load = (): Promise<void> => {
    if (reading !== undefined) return reading;
    reading = read()
      .catch(() => {
        if (closed) return;
        if (status === "empty" && catalog !== null) status = "cached";
        clearTimeout(retry);
        retry = setTimeout(() => void load(), retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      })
      .finally(() => {
        reading = undefined;
      });
    return reading;
  };

  void load();

  return {
    state(): AppSettingsState {
      current ??= { settings: resolveAppSettings(withPending(), catalog), catalog, status };
      return current;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Read the settings and the models again (the person's default model may have changed). */
    refresh(): Promise<void> {
      return load();
    },

    /**
     * Change some settings: shown at once, then saved with the rest. Rejects, and takes the
     * change back, where the server refused it or was not reached.
     */
    save(patch: Partial<AppSettings>): Promise<void> {
      pending = [...pending, patch];
      changed();
      const done = saving.then(async () => {
        const next = { ...saved, ...patch };
        // Saved whole, as it is in effect. Before the models were read, a new thread's model that
        // was never chosen is not known yet: it is left unsaved.
        const { newThreadModel, ...rest } = resolveAppSettings(next, catalog);
        const whole: Partial<AppSettings> =
          catalog === null && !("newThreadModel" in next) ? rest : { ...rest, newThreadModel };
        try {
          await options.call("users.saveAppSettings", { settings: whole });
          saved = whole;
          keep();
        } finally {
          pending = pending.filter((one) => one !== patch);
          changed();
        }
      });
      saving = done.catch(() => {});
      return done;
    },

    close(): void {
      closed = true;
      clearTimeout(retry);
      listeners.clear();
    },
  };
}
