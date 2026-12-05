// A person's settings for the web app, as the server keeps them for it (`users.appSettings`,
// `users.saveAppSettings`): the server stores them and reads none of them. The app's other
// settings are the device's own and never leave it. See docs/backend-for-front.md, "Settings".
import { isThinkingLevel, type ThinkingLevel } from "./agent.ts";

/** A model and how hard it thinks; no `thinking`: the model's own default. */
export type ModelChoice = {
  readonly model: string;
  readonly thinking?: ThinkingLevel;
};

/** What a message sent while the agent works does: steer the run, or wait behind it. */
export type FollowUp = "steer" | "queue";

/** How a reply is shown while it streams: paragraph by paragraph, or once the turn is done. */
export type ResponseStreaming = "paragraph" | "turn";

export type AppSettings = {
  /**
   * The model a new thread starts on. Null: "Automatic", the person's default model
   * (`users.current`'s `defaults`), else the deployment's. Never saved: the default model as
   * it is when the settings are read, kept as the choice from the first save on.
   */
  readonly newThreadModel: ModelChoice | null;
  readonly followUp: FollowUp;
  readonly responseStreaming: ResponseStreaming;
  /** Compact long idle Claude threads just before their prompt cache expires. */
  readonly compactIdleThreads: boolean;
  /** The models the picker shows first, by id (`provider/model`), in the order starred. */
  readonly favoriteModels: readonly string[];
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  newThreadModel: null,
  followUp: "steer",
  responseStreaming: "paragraph",
  compactIdleThreads: false,
  favoriteModels: [],
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function modelChoiceOf(value: unknown): ModelChoice | null | undefined {
  if (value === null) return null;
  if (!isObject(value) || typeof value.model !== "string" || value.model === "")
    return undefined;
  return typeof value.thinking === "string" && isThinkingLevel(value.thinking)
    ? { model: value.model, thinking: value.thinking }
    : { model: value.model };
}

/**
 * What of a saved value reads as settings, field by field: a field that is missing or no longer
 * reads is left out, for the caller to fill in. `newThreadModel` is left out where it was never
 * saved (see `AppSettings.newThreadModel`).
 */
export function readAppSettings(saved: unknown): Partial<AppSettings> {
  if (!isObject(saved)) return {};
  const read: { -readonly [K in keyof AppSettings]?: AppSettings[K] } = {};
  const model = modelChoiceOf(saved.newThreadModel);
  if (model !== undefined) read.newThreadModel = model;
  if (saved.followUp === "steer" || saved.followUp === "queue")
    read.followUp = saved.followUp;
  if (
    saved.responseStreaming === "paragraph" ||
    saved.responseStreaming === "turn"
  ) {
    read.responseStreaming = saved.responseStreaming;
  }
  if (typeof saved.compactIdleThreads === "boolean")
    read.compactIdleThreads = saved.compactIdleThreads;
  if (Array.isArray(saved.favoriteModels)) {
    read.favoriteModels = saved.favoriteModels.filter(
      (id, index, all): id is string =>
        typeof id === "string" && id !== "" && all.indexOf(id) === index,
    );
  }
  return read;
}
