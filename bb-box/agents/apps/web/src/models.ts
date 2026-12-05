// agents: the deployment's models as the composer, the model picker, the thinking picker and a
// new thread's settings read them: Agents' own catalog (`ModelCatalog`, from
// state/appSettings.ts) and a model choice (`ModelChoice`: a model and, where stated, how hard it
// thinks). See docs/backend-for-front.md, "Messages, queue, steer, stop".
import type { ModelCatalog } from "@bb-box/agents-client/appSettings";
import {
  isThinkingLevel,
  type ModelChoice,
  type ModelOption,
  type ThinkingLevel,
} from "@bb-box/agents-protocol";

export type { ModelCatalog, ModelChoice, ModelOption, ThinkingLevel };

/** What a person reads for each thinking level. */
const THINKING_LABELS: Record<string, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
};

/** The thinking picker's name for a level. */
export function thinkingLabel(level: string): string {
  return THINKING_LABELS[level] ?? level;
}

/** The thinking picker's title. */
export const THINKING_TITLE = "Reasoning effort";

const NO_LEVELS: readonly ThinkingLevel[] = [];

/** The catalog's entry for this model id, if it offers it. */
export function modelOf(
  catalog: ModelCatalog | null | undefined,
  id: string | null | undefined,
): ModelOption | undefined {
  if (
    catalog === null ||
    catalog === undefined ||
    id === null ||
    id === undefined
  )
    return undefined;
  return catalog.models.find((model) => model.id === id);
}

/** The thinking levels a model offers, least first; none for a model that does not reason. */
export function thinkingLevelsOf(
  catalog: ModelCatalog | null | undefined,
  model: string | null | undefined,
): readonly ThinkingLevel[] {
  return modelOf(catalog, model)?.thinking ?? NO_LEVELS;
}

/**
 * The level a model thinks at when nobody said: the person's default (Account) where the model
 * offers it, else medium, else the model's least. None for a model that does not reason.
 */
export function defaultThinkingOf(
  catalog: ModelCatalog | null | undefined,
  model: string | null | undefined,
): ThinkingLevel | undefined {
  const levels = thinkingLevelsOf(catalog, model);
  if (levels.length === 0) return undefined;
  const preferred = catalog?.defaultThinking;
  if (preferred !== undefined && levels.includes(preferred)) return preferred;
  return levels.includes("medium") ? "medium" : levels[0];
}

/**
 * The level the model thinks at with `stated` asked for: that one where the model offers it,
 * else its default. None for a model that does not reason.
 */
export function thinkingOf(
  catalog: ModelCatalog | null | undefined,
  model: string | null | undefined,
  stated: string | null | undefined,
): ThinkingLevel | undefined {
  const levels = thinkingLevelsOf(catalog, model);
  if (levels.length === 0) return undefined;
  const wanted = stated?.trim();
  if (wanted && levels.includes(wanted as ThinkingLevel))
    return wanted as ThinkingLevel;
  return defaultThinkingOf(catalog, model);
}

/**
 * The model the catalog offers for `wanted`: the same id (or, written by hand, the same name),
 * else the default model, else the first. Null when it offers none.
 */
/** Whether the catalog offers this model, by its id or its name. */
const offers = (catalog: ModelCatalog, wanted: string): boolean => {
  const trimmed = wanted.trim();
  return catalog.models.some(
    (model) =>
      model.id === trimmed ||
      model.name.toLowerCase() === trimmed.toLowerCase(),
  );
};

export function resolveModel(
  catalog: ModelCatalog | null | undefined,
  wanted: string | null | undefined,
): string | null {
  const models = catalog?.models ?? [];
  const trimmed = wanted?.trim();
  if (trimmed) {
    const found =
      models.find((model) => model.id === trimmed) ??
      models.find(
        (model) => model.name.toLowerCase() === trimmed.toLowerCase(),
      );
    if (found !== undefined) return found.id;
  }
  return (
    models.find((model) => model.id === catalog?.defaultModel)?.id ??
    models[0]?.id ??
    null
  );
}

/**
 * What a message is sent with: the model, and its thinking only where one was stated (the
 * model's own level for it; a model that does not reason has none).
 */
export function choiceOf(
  catalog: ModelCatalog | null | undefined,
  model: string,
  stated: string | null | undefined,
): ModelChoice {
  const thinking =
    stated === undefined || stated === null
      ? undefined
      : thinkingOf(catalog, model, stated);
  return thinking === undefined ? { model } : { model, thinking };
}

/** A stored or typed thinking level, if it is one. */
export function thinkingLevelOf(value: unknown): ThinkingLevel | undefined {
  return typeof value === "string" && isThinkingLevel(value)
    ? value
    : undefined;
}

/** Two choices say the same model and thinking. */
export function sameChoice(
  a: ModelChoice | null | undefined,
  b: ModelChoice | null | undefined,
) {
  return (
    (a?.model ?? null) === (b?.model ?? null) && a?.thinking === b?.thinking
  );
}

/** The composer's model: what it shows and what a message is sent with. */
export type ComposerModel = {
  /** The model the message goes to (the catalog's id; while the catalog is unknown, as stated). */
  readonly model: string;
  /** The thinking level asked for, if any was: the draft's, else the thread's, else a new thread's. */
  readonly stated: ThinkingLevel | undefined;
  /** The level the thinking picker shows; none for a model that does not reason. */
  readonly thinking: ThinkingLevel | undefined;
  /** The levels the thinking picker offers. */
  readonly levels: readonly ThinkingLevel[];
  /** What a message is sent with. */
  readonly choice: ModelChoice;
};

/**
 * The composer's model: the draft's pick, else the thread's model, else a new thread's (Settings),
 * each as the catalog offers it; the thinking stated by the first of them that states one.
 */
export function composerModelOf(input: {
  readonly catalog: ModelCatalog | null;
  readonly draft: ModelChoice | null | undefined;
  readonly thread: ModelChoice | null | undefined;
  readonly project: ModelChoice | null | undefined;
}): ComposerModel {
  const { catalog } = input;
  const wanted =
    input.draft?.model ?? input.thread?.model ?? input.project?.model ?? null;
  // A thread keeps its own model though this person is not offered it (it runs on another
  // member's own sign-in, or is no longer offered at all): what they send goes to it, and the
  // backend says why it cannot run, rather than the thread being moved to another model for
  // everyone in it without anybody choosing that.
  const kept =
    input.draft?.model === undefined &&
    input.thread?.model !== undefined &&
    catalog !== null &&
    catalog.models.length > 0 &&
    !offers(catalog, input.thread.model)
      ? input.thread.model
      : null;
  const model =
    kept ??
    (catalog === null ? null : resolveModel(catalog, wanted)) ??
    wanted ??
    "";
  const stated =
    input.draft?.thinking ?? input.thread?.thinking ?? input.project?.thinking;
  return {
    model,
    stated,
    thinking: thinkingOf(catalog, model, stated),
    levels: thinkingLevelsOf(catalog, model),
    choice: choiceOf(catalog, model, stated),
  };
}

/** Whose initials stand for a model of no known maker (the provider's name). */
export const AGENTS_PROVIDER_NAME = "Agents";

/** The provider a link to a new thread names for this deployment's models. */
export const PROMPT_LINK_PROVIDER = "agents";

/**
 * The model a link to a new thread asks for (`provider`, `model`), as the catalog offers it.
 * `exact` is false when the model is not offered, so the default model stands in. Null when the
 * link names another provider or no models are offered: the person's default applies then.
 */
export function promptLinkModelOf(
  catalog: ModelCatalog | null,
  request: { readonly provider: string; readonly model: string | null },
): { readonly model: ModelChoice; readonly exact: boolean } | null {
  if (request.provider !== PROMPT_LINK_PROVIDER || catalog === null)
    return null;
  const models = catalog.models;
  const trimmed = request.model?.trim();
  const requested = trimmed
    ? (models.find((model) => model.id === trimmed) ??
      models.find(
        (model) => model.name.toLowerCase() === trimmed.toLowerCase(),
      ))
    : undefined;
  const model = resolveModel(catalog, requested?.id ?? null);
  if (model === null) return null;
  return {
    model: { model },
    exact: request.model === null || requested !== undefined,
  };
}
