// Who pays for a session on a place's thread, and what it says when nobody can: see
// docs/proposals/channels.md, "Who pays" and the section on pausing after it.

import type { ModelSource } from "./agent.ts"
import type { ErrorClass } from "./chat.ts"
import { describeChatError, errorClassOf } from "./chat-error.ts"

/**
 * Why a session came to rest paused, waiting for someone to pay for it:
 * - `sign_in`: its owner has no sign-in for its model's provider any more, nor has the workspace,
 *   nor the deployment;
 * - `limit`: the sign-in it ran on reached a limit of the provider's (a plan's usage, credit);
 * - `refused`: the provider refused the sign-in it ran on (it lapsed, or was revoked);
 * - `spend`: a spend limit of the workspace's or the deployment's stopped it;
 * - `no_sign_in`: whoever mentioned the agent has nothing to pay with, so it never started;
 * - `left`: its owner left the private place it is on, and with it the session.
 */
export type PauseKind = "sign_in" | "limit" | "refused" | "spend" | "no_sign_in" | "left"

/** A session at rest that waits for someone to pay for it ("Continue on mine"). */
export type ThreadPause = {
  kind: PauseKind
  /** One short line that names whose sign-in and which provider: "Lin’s ChatGPT sign-in reached its limit". */
  reason: string
  /** When the limit is over, where the provider said. Milliseconds since the epoch. */
  resetAt?: number
  /** Whose sign-in it ran on when it paused. */
  payerId: string | null
  at: number
}

/**
 * Whether a run that failed with this error failed for want of payment, and how: the payment
 * problems a provider's answer shows. Anything else (an outage, a bad request, words nobody
 * knows) is not one, and the session stays `failed`.
 */
export function pauseKindOf(
  error: string | undefined,
  errorClass?: ErrorClass,
): "sign_in" | "limit" | "refused" | undefined {
  if (error === undefined || error.trim() === "") return undefined
  const known = errorClass ?? errorClassOf(error)
  if (known === "sign_in_missing") return "sign_in"
  if (known === "usage_limit") return "limit"
  return describeChatError(error).kind === "key" ? "refused" : undefined
}

/** A person's first name, or a fallback where none is known. */
export function firstNameOf(name: string | null | undefined, otherwise = "Its owner"): string {
  return name?.trim().split(/\s+/u)[0] || otherwise
}

/**
 * The reason a session paused, in one short line, from whose sign-in it ran on (`source`: the
 * owner's own, the workspace's, the deployment's key; null where there was none) and the
 * provider's name.
 */
export function pauseReason(input: {
  kind: "sign_in" | "limit" | "refused" | "no_sign_in"
  owner: string | null
  provider: string
  source: ModelSource | null
}): string {
  const owner = firstNameOf(input.owner)
  const sign = (what: string) =>
    input.source === "workspace"
      ? `The workspace’s ${input.provider} sign-in ${what}`
      : input.source === "deployment"
        ? `This deployment’s ${input.provider} key ${what}`
        : `${owner}’s ${input.provider} sign-in ${what}`
  switch (input.kind) {
    case "sign_in":
      return `${owner} isn’t signed in to ${input.provider}`
    case "limit":
      return sign("reached its limit")
    case "refused":
      return sign("was refused")
    case "no_sign_in":
      return `${owner} has no sign-in to pay for this`
  }
}

/** The reason a session paused because its owner left its private place. */
export function leftReason(owner: string | null, place: string): string {
  return `Its payer, ${firstNameOf(owner, "its owner")}, left ${place}`
}
