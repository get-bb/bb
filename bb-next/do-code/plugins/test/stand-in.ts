import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux"
import type { Provider } from "@earendil-works/pi-ai/models"

/**
 * A provider that stands in for a real one, signed in to with a key: pi's faux provider, which
 * answers without a network. It notes the key each request was made with, and fails each
 * request with `failing` while that is set, the way a provider whose limit was reached does. As
 * the echo model does, a message `/tool <name> <json>` has it call that tool, and then say what
 * the tool returned. No real provider is asked anything.
 */
export function standIn(id: string, name: string) {
  const faux = fauxProvider({
    provider: id,
    models: [{ id: "big-1", name: `${name} Big` }],
    tokensPerSecond: 100_000,
  })
  const seen = { keys: [] as (string | undefined)[], failing: undefined as string | undefined }
  faux.appendResponses(
    Array.from({ length: 400 }, () => (context: Context) => {
      if (seen.failing !== undefined) {
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: seen.failing })
      }
      const last = context.messages.findLast((message) => message.role !== "system")
      if (last?.role === "toolResult") {
        return fauxAssistantMessage(`The tool returned:\n\n${textOf(last.content)}`)
      }
      const asked = TOOL.exec(textOf(last?.content).trim())
      if (last?.role === "user" && asked !== null) {
        return fauxAssistantMessage([fauxToolCall(asked[1]!, JSON.parse(asked[2]!))], {
          stopReason: "toolUse",
        })
      }
      return fauxAssistantMessage(`This is ${name} answering.`)
    }),
  )
  const noting =
    (method: "stream" | "streamSimple") =>
    (model: never, context: never, options?: { apiKey?: string }) => {
      seen.keys.push(options?.apiKey)
      return faux.provider[method](model, context, options as never)
    }
  const provider = {
    ...faux.provider,
    id,
    name,
    getModels: () => faux.provider.getModels(),
    stream: noting("stream"),
    streamSimple: noting("streamSimple"),
    auth: {
      apiKey: {
        name: "API key",
        login: async (ask) => ({
          type: "api_key",
          key: await ask.prompt({ type: "secret", message: "Paste the key" }),
        }),
        resolve: async ({ credential }) =>
          credential?.key === undefined ? undefined : { auth: { apiKey: credential.key } },
      },
    },
  } as Provider
  return { provider, seen }
}

type Context = { messages: readonly { role: string; content: unknown }[] }

const TOOL = /^\/tool\s+(\w+)\s+(\{[\s\S]*\})$/

/** The words of a message's content, without the notes the server adds for the model. */
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { type: string; text?: string }) =>
            block.type === "text" && !block.text?.startsWith("<meta ") ? (block.text ?? "") : "",
          )
          .join("")
      : ""
