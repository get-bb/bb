// A call the translator planned, made on the gateway as the signed-in person. Every operation
// answers at `POST /api/v1/ops/<name>` (docs/plugin-api.md, "The REST API is operations"), so
// one door serves them all.
/** One operation of the gateway to call, by name, with its input. */
export type DoCodeCall = { op: string; input: Record<string, unknown> }
import type { Viewer } from "./viewer.ts"

/** A call the gateway refused, with a sentence a person can read. */
export class CallError extends Error {
  readonly status: number
  readonly op: string
  constructor(op: string, status: number, message: string) {
    super(message)
    this.op = op
    this.status = status
  }
}

/**
 * The most a call sent `keepalive` may carry. A browser lets all of a page's such requests in
 * flight together carry 64 KB; a larger call (a message with pictures) goes the ordinary way.
 */
const KEEPALIVE_MAX_CHARS = 16_000

export function requestOf(
  call: DoCodeCall,
  options: { keepalive?: boolean } = {},
): { path: string; init: RequestInit } {
  const body = JSON.stringify(call.input)
  return {
    path: `/api/v1/ops/${encodeURIComponent(call.op)}`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
      ...(options.keepalive === true && body.length <= KEEPALIVE_MAX_CHARS
        ? ({ keepalive: true } as RequestInit)
        : {}),
    },
  }
}

/** A sentence for a refusal: the gateway's own words when it gave some. */
export function sentenceOf(status: number, body: unknown): string {
  const said =
    typeof body === "object" && body !== null
      ? ((body as { error?: unknown; message?: unknown }).error ??
        (body as { message?: unknown }).message)
      : undefined
  if (typeof said === "string" && said.trim() !== "") return said
  if (status === 401) return "You are signed out. Sign in again."
  if (status === 403) return "You may not do that in this thread."
  if (status === 404) return "That thread is no longer there."
  if (status === 409) return "That was already done, or something else changed first."
  return `Do Code could not do that (status ${status}).`
}

/**
 * Calls that land once however often they are sent: the backend takes a thread or a message
 * once by the `requestId` it was sent with. Such a call that did not get an answer (the page's
 * network dropped it on the way there or back) is sent again, a few times; any other is not,
 * since it may have been done.
 */
const LANDS_ONCE = new Set(["threads.create", "threads.send"])
/** How long to wait before each sending again: long enough, all told, for a server to restart. */
const RESEND_AFTER_MS = [500, 1_500, 4_000, 10_000]

const landsOnce = (call: DoCodeCall) =>
  LANDS_ONCE.has(call.op) && typeof (call.input as { requestId?: unknown }).requestId === "string"

/**
 * Make a call on the gateway as the person. `keepalive`: a call the person's command made (a
 * message, a launch, a Stop), which goes on though the page is closed the moment after, as a
 * command written to the server's socket did.
 */
export async function runCall(
  viewer: Viewer,
  call: DoCodeCall,
  options: { keepalive?: boolean } = {},
): Promise<unknown> {
  const { path, init } = requestOf(call, options)
  let response: Response
  for (let attempt = 0; ; attempt++) {
    try {
      response = await viewer.call(path, init)
      break
    } catch (error) {
      // A fetch that rejects never had an answer: refused calls answer with a status.
      const wait = RESEND_AFTER_MS[attempt]
      if (!landsOnce(call) || wait === undefined) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) throw new CallError(call.op, response.status, sentenceOf(response.status, body))
  return body
}
