import type { EntryRecord } from "@earendil-works/pi-durable"
import { DEFAULT_HITS, type Hit, MAX_HITS } from "./contract.ts"

const MAX_TERMS = 24
const SNIPPET_BEFORE = 80
const SNIPPET_LENGTH = 280

/** The words of a query, lowercased. Quotes keep a phrase together. */
export function searchTerms(query: string): string[] {
  const terms: string[] = []
  for (const match of query.toLowerCase().matchAll(/"([^"]+)"|(\S+)/g)) {
    const term = (match[1] ?? match[2] ?? "").trim()
    if (term !== "" && !terms.includes(term)) terms.push(term)
  }
  return terms.slice(0, MAX_TERMS)
}

/** Common words that say nothing about which message is meant. */
const FILLER = new Set(
  "a about an and are as at be by can did do does for from had has have how i in is it me my of on or our that the this to was we were what when where which who why with you your".split(
    " ",
  ),
)

/** The part of `text` around its first match, on one line. */
export function snippet(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase()
  const first = Math.min(...terms.map((term) => lower.indexOf(term)).filter((at) => at !== -1))
  const start = Math.max(0, first - SNIPPET_BEFORE)
  const end = Math.min(text.length, start + SNIPPET_LENGTH)
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`
}

/**
 * The words of `terms` a message is found by: all of them when it has them all, and otherwise the
 * telling ones it has. A question is seldom phrased in the words of the answer, so a message with
 * some of the words is kept in case none has them all. Empty when the message does not match.
 */
export function matchedTerms(text: string, terms: readonly string[]): readonly string[] {
  const lower = text.toLowerCase()
  if (terms.every((term) => lower.includes(term))) return terms
  // Words worth matching on their own when no message has them all.
  return terms.filter((term) => !FILLER.has(term) && term.length > 1 && lower.includes(term))
}

/** The words of a query worth looking for on their own: all of them, when none is telling. */
export function tellingTerms(terms: readonly string[]): string[] {
  const telling = terms.filter((term) => !FILLER.has(term) && term.length > 1)
  return telling.length === 0 ? [...terms] : telling
}

export const hitLimit = (limit: number | undefined) =>
  Math.max(1, Math.min(Math.trunc(limit ?? DEFAULT_HITS), MAX_HITS))

/**
 * The hits worth returning, best first. `words` is how many words the query has: a hit that
 * matched that many has them all. Used on one thread's hits and again on the hits of many, which
 * gives the same answer as ranking them all at once: whatever one thread drops here, the whole
 * would have dropped too.
 */
export function rank<H extends Pick<Hit, "matched" | "at">>(
  hits: readonly H[],
  words: number,
  limit: number,
): { hits: H[]; complete: boolean; partial: boolean } {
  const best = Math.max(0, ...hits.map((hit) => hit.matched))
  const partial = hits.length > 0 && best < words
  // With every word found somewhere, only those messages count. Otherwise the closest ones do:
  // those with as many of the telling words as the best has, or one fewer.
  const kept = hits
    .filter((hit) => hit.matched >= (partial ? Math.max(1, best - 1) : best))
    .sort((a, b) => b.matched - a.matched || (b.at ?? 0) - (a.at ?? 0))
  return { hits: kept.slice(0, limit), complete: kept.length <= limit, partial }
}

type Content = string | readonly { type: string; text?: string }[]

/**
 * The words of an entry that a person wrote or read, for searching. Undefined for the rest.
 *
 * A copy of `entryText` in `packages/server/src/thread/project.ts`, which that package does not
 * export. Keep the two alike.
 */
export function entryText(
  entry: EntryRecord,
): { role: "user" | "assistant"; text: string; at: number | undefined } | undefined {
  const first = entry.model?.[0]
  switch (entry.kind) {
    case "pi.user":
    // A message a person sent through `threads.send`, which carries its id and how it was delivered.
    case "docode.message":
      return first?.role === "user"
        ? { role: "user", text: contentText(first.content), at: first.timestamp }
        : undefined
    case "pi.assistant": {
      if (first?.role !== "assistant") return undefined
      const text = first.content
        .flatMap((block) =>
          block.type === "text"
            ? [block.text]
            : block.type === "toolCall"
              ? [progressText(block) ?? ""]
              : [],
        )
        .filter((said) => said !== "")
        .join("\n")
      return { role: "assistant", text, at: first.timestamp }
    }
    default:
      return undefined
  }
}

function contentText(content: Content): string {
  if (typeof content === "string") return content
  // The last block may be the server's note about who sent the message, which nobody wrote.
  const last = content.at(-1)
  const written =
    last?.type === "text" && last.text?.startsWith("<meta ") ? content.slice(0, -1) : content
  return written
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("")
}

/** What a call to the progress tool says: the agent's own words to its user. */
function progressText(block: { name: string; arguments?: unknown }): string | undefined {
  if (block.name !== "progress") return undefined
  const message = (block.arguments as { message?: unknown } | undefined)?.message
  return typeof message === "string" ? message : ""
}
