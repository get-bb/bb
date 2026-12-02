import type { ChatMessage } from "@do-code/protocol"

/**
 * What a session on a place's thread writes there: the agent's words, and only those. Each
 * finished reply of the agent's (one model response: `ChatMessage` of role `assistant`, status
 * `done`) is one reply in the thread, made of its text parts; its thinking, its tool calls and
 * their output are not written, nor is a reply that failed, was stopped or is still being
 * written. See docs/proposals/channels.md, "A session on a thread, as built".
 */

/** The longest reply a place takes (`channels.post`'s `text`). */
const MOST_CHARS = 40_000

/** Kept in the thread's own store: the id of the last of its replies written into the place. */
export const SPOKEN_NOTE = "channel.spoken"

/** The words of a finished reply as the place is given them; empty when it said nothing. */
export function agentWords(message: ChatMessage): string {
  const text = message.parts
    .flatMap((part) => (part.type === "text" ? [part.text.trim()] : []))
    .filter((one) => one !== "")
    .join("\n\n")
  return text.length <= MOST_CHARS ? text : `${text.slice(0, MOST_CHARS - 1)}…`
}

/**
 * The agent's replies that are still to be written into the place, oldest first, after the one
 * written last (`spoken`; all of them where it is not among the messages, as after the context
 * was compacted: the place keeps each once by its id, so none is written twice). It stops at a
 * reply that is still being written, so a later one is never written before it.
 */
export function unspoken(
  messages: readonly ChatMessage[],
  spoken: string | undefined,
): { message: ChatMessage; words: string }[] {
  const after = spoken === undefined ? -1 : messages.findIndex((one) => one.id === spoken)
  const found: { message: ChatMessage; words: string }[] = []
  for (const message of messages.slice(after + 1)) {
    if (message.role !== "assistant") continue
    if (message.status === "streaming" || message.id.startsWith("live:")) break
    found.push({ message, words: message.status === "done" ? agentWords(message) : "" })
  }
  return found
}

/**
 * The id a reply of the agent's is written into the place under: the same for the same reply
 * of the same session every time, so that writing it again (after the session's actor was
 * unloaded mid-way) is answered with the reply written before.
 */
export async function agentMessageId(threadId: string, messageId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${threadId}\n${messageId}`),
  )
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"))
  return `agent_${hex.join("").slice(0, 40)}`
}

/** The entry that says who took a session over and pays for it from then on. */
export const PAYER_ENTRY = "docode.payer"

export type PayerEntryData = { by: string; name: string; model: string; at: number }

/** The row it is in the session's timeline: "Ben took this over". */
export function payerRow(data: PayerEntryData): { title: string; detail: string; status: "done" } {
  return {
    title: `${data.name} took this over`,
    detail: `It runs on ${data.name}’s own sign-in from here, on ${data.model}.`,
    status: "done",
  }
}
