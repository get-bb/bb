/**
 * A plugin's question to a model, made with pi-ai: one request, not streamed, with no tools of
 * the plugin's. The sandbox has checked and capped the request before it gets here; this knows
 * which model to ask only through what it is handed.
 */
import type {
  CheckedDecideRequest,
  CheckedModelRequest,
  DecideAnswer,
  ModelAnswer,
} from "@do-code/isolate"
import { withTimeout } from "@do-code/runtime"
import type {
  Api,
  AssistantMessage,
  AuthContext,
  ClassifierModel,
  ClassifierQuestion,
  Context,
  Credential,
  CredentialStore,
  JsonObject,
  Message,
  Model,
  Tool,
  Usage,
} from "@earendil-works/pi-ai"
import { createModels, isModelType, type Models, type Provider } from "@earendil-works/pi-ai/models"

/** How long a plugin's question to a model is waited for, where the caller sets no limit. */
export const MODEL_TIMEOUT_MS = 45_000

/** The tool a model is given to answer in the shape a schema asks for. */
const ANSWER_TOOL = "answer"

type Spent = ModelAnswer["usage"]
const NOTHING: Spent = { inputTokens: 0, outputTokens: 0, cost: 0 }

/** pi-ai's count of a request, as a plugin is told it. */
function spentOf(usage: Usage | undefined): Spent {
  if (usage === undefined) return NOTHING
  return {
    inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
    outputTokens: usage.output,
    cost: usage.cost.total,
  }
}

/** `provider/model` taken apart at the first slash. */
export function splitModel(model: string): { provider: string; id: string } {
  const slash = model.indexOf("/")
  if (slash <= 0) throw new Error(`The model "${model}" is not of the form provider/model`)
  return { provider: model.slice(0, slash), id: model.slice(slash + 1) }
}

/**
 * The models a plugin's request may be made with: every provider, each asked for its sign-in
 * through `credential`, and the deployment's own OpenRouter key where nobody signed in to it.
 */
export function pluginModelsWith(options: {
  providers: readonly Provider[]
  /** The sign-in a request to a provider is made with; undefined: none, so the deployment's. */
  credential: (providerId: string, signal?: AbortSignal) => Promise<Credential | undefined>
  /** The deployment's OpenRouter key, if it has one. */
  openrouterApiKey?: string
}): Models {
  const resolved = new Map<string, Promise<Credential | undefined>>()
  const read = (providerId: string, signal?: AbortSignal) => {
    let found = resolved.get(providerId)
    if (found === undefined) {
      found = options.credential(providerId, signal)
      resolved.set(providerId, found)
    }
    return found
  }
  const credentials: CredentialStore = {
    read: (providerId, opts) => read(providerId, opts?.signal),
    list: async () => [],
    // Whoever holds the sign-in exchanges a token running out before handing it over.
    modify: async (providerId, _change, opts) => {
      resolved.delete(providerId)
      return read(providerId, opts?.signal)
    },
    delete: async () => {
      throw new Error("A plugin cannot sign anyone out of a model provider.")
    },
  }
  const key = options.openrouterApiKey
  // The key comes from the deployment's settings, never from the process environment or disk.
  const authContext: AuthContext = {
    env: async (name) => (name === "OPENROUTER_API_KEY" && key ? key : undefined),
    fileExists: async () => false,
  }
  const models = createModels({ credentials, authContext })
  for (const provider of options.providers) models.setProvider(provider)
  return models
}

/** The decision model a `provider/model` id names, if it is one. */
export function decisionModelOf(
  models: Models,
  model: string,
): ClassifierModel<string> | undefined {
  const { provider, id } = splitModel(model)
  const found = models.getModelOfType("classifier", provider, id)
  return found !== undefined && isModelType(found, "classifier") ? found : undefined
}

const chatModelOf = (models: Models, model: string): Model<Api> => {
  const { provider, id } = splitModel(model)
  const found = models.getModel(provider, id)
  if (found === undefined) {
    if (models.getModelOfType("classifier", provider, id) !== undefined) {
      throw new Error(
        `${model} only answers decisions: ask it with bb.models.decide, or name a chat model`,
      )
    }
    throw new Error(`There is no model ${model} to ask`)
  }
  return found
}

/** What a model wrote: its text, without what it thought on the way. */
const textOf = (message: AssistantMessage) =>
  message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim()

/** JSON a model wrote as text: the whole of it, else what is between ``` fences or braces. */
export function parseJson(text: string): unknown {
  const tries = [text.trim()]
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fenced?.[1] !== undefined) tries.push(fenced[1].trim())
  const first = text.indexOf("{")
  const last = text.lastIndexOf("}")
  if (first !== -1 && last > first) tries.push(text.slice(first, last + 1))
  for (const one of tries) {
    try {
      return JSON.parse(one)
    } catch {
      // The next way of reading it.
    }
  }
  return undefined
}

/**
 * Ask a chat model once. With a schema, the model is given one tool whose parameters are the
 * schema, held to it where the provider can (pi-ai's constrained sampling), and told to answer
 * through it; a model that writes its JSON as text instead is read too.
 */
export async function askModel(
  models: Models,
  model: string,
  request: CheckedModelRequest,
  signal?: AbortSignal,
): Promise<ModelAnswer & { error?: string }> {
  if (signal === undefined) {
    return withTimeout(MODEL_TIMEOUT_MS, (limited) => askModel(models, model, request, limited))
  }
  const chosen = chatModelOf(models, model)
  const schema = request.schema
  const messages: Message[] = request.messages.map((message) =>
    message.role === "user"
      ? { role: "user", content: message.content, timestamp: 0 }
      : {
          role: "assistant",
          content: [{ type: "text", text: message.content }],
          api: chosen.api,
          provider: chosen.provider,
          model: chosen.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 0,
        },
  )
  const instruction =
    schema === undefined
      ? undefined
      : `Answer by calling the tool "${ANSWER_TOOL}" once, with arguments that match its schema. Write nothing else.`
  const context: Context = {
    ...(request.system === undefined && instruction === undefined
      ? {}
      : {
          systemPrompt: [request.system, instruction]
            .filter((part) => part !== undefined)
            .join("\n\n"),
        }),
    messages,
    ...(schema === undefined
      ? {}
      : {
          tools: [
            {
              name: ANSWER_TOOL,
              description: "Give your answer, in the shape asked for.",
              parameters: schema as unknown as Tool["parameters"],
              constrainedSampling: { type: "json_schema", strict: "prefer" },
            },
          ],
        }),
  }
  const answer = await models.completeSimple(chosen, context, {
    maxTokens: request.maxTokens,
    signal,
    // A plugin's question is a short one: a model that thinks is asked to think little, except
    // the strong one, which is asked for when thinking is wanted.
    ...(chosen.reasoning && request.tier !== "large" ? { reasoning: "minimal" as const } : {}),
  })
  const usage = spentOf(answer.usage)
  const text = textOf(answer)
  if (answer.stopReason === "error" || answer.stopReason === "aborted") {
    return {
      text,
      usage,
      error: `The model could not be asked: ${answer.errorMessage ?? "no reason given"}`,
    }
  }
  if (schema === undefined) return { text, usage }
  const call = answer.content.find(
    (block) => block.type === "toolCall" && block.name === ANSWER_TOOL,
  )
  const json = call?.type === "toolCall" ? call.arguments : parseJson(text)
  return {
    text: text === "" && json !== undefined ? JSON.stringify(json) : text,
    usage,
    ...(json === undefined ? {} : { json: json as ModelAnswer["json"] }),
  }
}

/**
 * Ask how likely each answer is. A decision model (one pi-ai lists as a classifier, such as
 * OpenRouter's) is asked natively, through pi-ai's `classify`; any other model is asked once
 * for a probability per question, as JSON.
 */
export async function decideWith(
  models: Models,
  model: string,
  request: CheckedDecideRequest,
  signal?: AbortSignal,
): Promise<DecideAnswer & { error?: string }> {
  if (signal === undefined) {
    return withTimeout(MODEL_TIMEOUT_MS, (limited) => decideWith(models, model, request, limited))
  }
  const classifier = decisionModelOf(models, model)
  if (classifier !== undefined) {
    const questions: Record<string, ClassifierQuestion> = {}
    for (const [name, question] of Object.entries(request.questions)) {
      questions[name] =
        question.type === "yes-no"
          ? {
              type: "bool",
              instructions: question.instructions,
              criteria: { true: "Yes.", false: "No." },
            }
          : {
              type: "choice",
              instructions: question.instructions,
              criteria: Object.fromEntries(question.choices.map((choice) => [choice, choice])),
            }
    }
    const result = await models.classify(
      classifier,
      { state: { input: request.input } as JsonObject, questions },
      { signal },
    )
    const usage = spentOf(result.usage)
    if (result.stopReason !== "stop") {
      return {
        answers: {},
        usage,
        error: `The decision model could not be asked: ${result.errorMessage ?? "no reason given"}`,
      }
    }
    const answers: DecideAnswer["answers"] = {}
    for (const [name, answer] of Object.entries(result.answers)) {
      if (answer.type === "bool") answers[name] = { yes: answer.probability }
      else if (answer.type === "choice") {
        answers[name] = { choice: answer.choice, probabilities: answer.probabilities }
      }
    }
    return { answers, usage }
  }

  // A chat model stands in: it is asked for the chances themselves, in one answer.
  const properties: Record<string, unknown> = {}
  const lines: string[] = []
  for (const [name, question] of Object.entries(request.questions)) {
    if (question.type === "yes-no") {
      properties[name] = {
        type: "object",
        properties: { yes: { type: "number", minimum: 0, maximum: 1 } },
        required: ["yes"],
        additionalProperties: false,
      }
      lines.push(`- ${name} (yes or no): ${question.instructions}`)
    } else {
      properties[name] = {
        type: "object",
        properties: {
          probabilities: {
            type: "object",
            properties: Object.fromEntries(
              question.choices.map((choice) => [
                choice,
                { type: "number", minimum: 0, maximum: 1 },
              ]),
            ),
            required: question.choices,
            additionalProperties: false,
          },
        },
        required: ["probabilities"],
        additionalProperties: false,
      }
      lines.push(
        `- ${name} (one of ${question.choices.map((choice) => JSON.stringify(choice)).join(", ")}): ${question.instructions}`,
      )
    }
  }
  const names = Object.keys(request.questions)
  const asked = await askModel(
    models,
    model,
    {
      tier: request.tier,
      system:
        "You make decisions about an input. For each question, give how likely each answer is, from 0 to 1: for a yes-or-no question, the probability that the answer is yes (`yes`); for a choice, a probability for every choice, adding up to 1 (`probabilities`). Be calibrated: be sure only where the input makes it plain.",
      messages: [
        {
          role: "user",
          content: `<input>\n${request.input}\n</input>\n\nQuestions:\n${lines.join("\n")}`,
        },
      ],
      maxTokens: Math.min(2_000, 200 + 80 * names.length),
      schema: {
        type: "object",
        properties,
        required: names,
        additionalProperties: false,
      } as never,
    },
    signal,
  )
  if (asked.error !== undefined) return { answers: {}, usage: asked.usage, error: asked.error }
  if (typeof asked.json !== "object" || asked.json === null) {
    return {
      answers: {},
      usage: asked.usage,
      error: "The model did not answer the decision in the shape asked for",
    }
  }
  // Checked and made to add up by the host, which refuses what is missing.
  return { answers: asked.json as DecideAnswer["answers"], usage: asked.usage }
}
