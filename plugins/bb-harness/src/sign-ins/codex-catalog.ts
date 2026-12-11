import type {
  Api,
  Credential,
  Model,
  ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import type { RefreshModelsContext } from "@earendil-works/pi-ai/models";
import { z } from "zod";
import { chatgptAccountIdOf } from "./accounts.js";
import type { CodexClientVersion } from "./codex-client-version.js";

export const CHATGPT_BASE_URL = "https://chatgpt.com/backend-api";
const FETCH_TIMEOUT_MS = 15_000;
const LISTED = "list";

type CodexApi = "openai-codex-responses";
type CodexModel = Model<CodexApi>;

const liveModelSchema = z.object({
  slug: z.string().min(1),
  display_name: z.string().min(1),
  visibility: z.string(),
  supported_in_api: z.boolean().optional(),
  context_window: z.number().int().positive().nullable().optional(),
  input_modalities: z.array(z.string()).optional(),
  supported_reasoning_levels: z
    .array(z.object({ effort: z.string() }))
    .optional(),
});

export type LiveCodexModel = z.infer<typeof liveModelSchema>;

const listSchema = z.object({ models: z.array(z.unknown()) });

export function parseCodexModels(body: unknown): LiveCodexModel[] {
  const list = listSchema.parse(body);
  const parsed: LiveCodexModel[] = [];
  for (const entry of list.models) {
    const model = liveModelSchema.safeParse(entry);
    if (model.success) {
      parsed.push(model.data);
    }
  }
  return parsed;
}

interface Generation {
  family: string;
  major: number;
  minor: number;
  version: string;
}

const GENERATION = /^gpt-(\d+)(?:\.(\d+))?-(.+)$/u;

function generationOf(id: string): Generation | undefined {
  const match = GENERATION.exec(id);
  if (match === null || match[1] === undefined || match[3] === undefined) {
    return undefined;
  }
  return {
    family: match[3],
    major: Number(match[1]),
    minor: match[2] === undefined ? 0 : Number(match[2]),
    version: match[2] === undefined ? match[1] : `${match[1]}.${match[2]}`,
  };
}

function newestFirst(a: Generation, b: Generation): number {
  return b.major - a.major || b.minor - a.minor;
}

function templateFor(
  id: string,
  known: readonly CodexModel[],
): CodexModel | undefined {
  const exact = known.find((model) => model.id === id);
  if (exact !== undefined) {
    return exact;
  }
  const wanted = generationOf(id);
  const versioned = known
    .map((model) => ({ model, generation: generationOf(model.id) }))
    .filter(
      (entry): entry is { model: CodexModel; generation: Generation } =>
        entry.generation !== undefined,
    )
    .sort((a, b) => newestFirst(a.generation, b.generation));
  const sameFamily = versioned.find(
    (entry) => entry.generation.family === wanted?.family,
  );
  return sameFamily?.model ?? versioned[0]?.model ?? known[0];
}

function nameFor(live: LiveCodexModel, template: CodexModel): string {
  if (template.id === live.slug) {
    return template.name;
  }
  const from = generationOf(template.id);
  const to = generationOf(live.slug);
  if (
    from !== undefined &&
    to !== undefined &&
    from.family === to.family &&
    template.name.includes(from.version)
  ) {
    return template.name.replace(from.version, to.version);
  }
  return live.display_name;
}

function levelsFor(
  live: LiveCodexModel,
  template: CodexModel,
): ThinkingLevelMap | undefined {
  const map = template.thinkingLevelMap;
  const offered = live.supported_reasoning_levels;
  if (map === undefined || offered === undefined) {
    return map;
  }
  const efforts = new Set(offered.map((level) => level.effort));
  const narrowed: ThinkingLevelMap = {};
  for (const [level, value] of Object.entries(map)) {
    narrowed[level as keyof ThinkingLevelMap] =
      typeof value === "string" && level !== "off" && !efforts.has(value)
        ? null
        : value;
  }
  return narrowed;
}

function inputFor(
  live: LiveCodexModel,
  template: CodexModel,
): CodexModel["input"] {
  const modalities = live.input_modalities;
  if (modalities === undefined) {
    return template.input;
  }
  return modalities.includes("image") ? ["text", "image"] : ["text"];
}

export function codexCatalogModels(
  live: readonly LiveCodexModel[],
  known: readonly CodexModel[],
): CodexModel[] {
  const models: CodexModel[] = [];
  for (const entry of live) {
    if (entry.visibility !== LISTED || entry.supported_in_api === false) {
      continue;
    }
    const template = templateFor(entry.slug, known);
    if (template === undefined) {
      continue;
    }
    const thinkingLevelMap = levelsFor(entry, template);
    models.push({
      ...template,
      id: entry.slug,
      name: nameFor(entry, template),
      input: inputFor(entry, template),
      contextWindow: entry.context_window ?? template.contextWindow,
      ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
    });
  }
  return models;
}

export interface CodexModelsRequest {
  url: string;
  headers: Record<string, string>;
}

export type CodexModelsRequestFor = (
  credential: Credential,
  context: RefreshModelsContext,
) => CodexModelsRequest | undefined;

export function signedInRequest(
  credential: Credential,
  context: RefreshModelsContext,
): CodexModelsRequest | undefined {
  if (credential.type !== "oauth") {
    return undefined;
  }
  const accountId = chatgptAccountIdOf(credential.access);
  const base = (context.baseUrl ?? CHATGPT_BASE_URL).replace(/\/+$/u, "");
  return {
    url: `${base}/codex/models`,
    headers: {
      authorization: `Bearer ${credential.access}`,
      originator: "pi",
      ...(accountId === undefined ? {} : { "chatgpt-account-id": accountId }),
    },
  };
}

export interface FetchCodexModelsArgs {
  known: () => readonly CodexModel[];
  request: CodexModelsRequestFor;
  clientVersion: CodexClientVersion;
  fetch: typeof fetch;
}

export function fetchCodexModels(
  args: FetchCodexModelsArgs,
): (context: RefreshModelsContext) => Promise<CodexModel[]> {
  return async (context) => {
    const credential = context.credential;
    const request =
      credential === undefined ? undefined : args.request(credential, context);
    if (request === undefined) {
      throw new Error("There is no ChatGPT sign-in to ask for its models.");
    }
    const version = await args.clientVersion(context.signal);
    const url = new URL(request.url);
    url.searchParams.set("client_version", version);
    const response = await args.fetch(url, {
      headers: { accept: "application/json", ...request.headers },
      signal: AbortSignal.any([
        context.signal,
        AbortSignal.timeout(FETCH_TIMEOUT_MS),
      ]),
    });
    if (!response.ok) {
      throw new Error(
        `ChatGPT answered ${response.status} when asked for its models.`,
      );
    }
    return codexCatalogModels(
      parseCodexModels(await response.json()),
      args.known(),
    );
  };
}

export function isCodexModel(model: Model<Api>): model is CodexModel {
  return model.api === "openai-codex-responses";
}
