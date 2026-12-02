/**
 * Failures of the deployment's own storage that say nothing about what was asked: the same
 * question asked again a moment later is answered. D1's are those Cloudflare lists as safe to
 * retry (https://developers.cloudflare.com/d1/best-practices/retry-queries/), and its bare
 * "D1_ERROR: internal error; reference = …", which a blip of a few seconds was seen to give
 * three threads at once on 2026-10-16.
 */
const TRANSIENT_D1 =
  /network connection lost|object to be reset|reset because its code was updated|internal error|overloaded|transient issue/i

/** Whether a failure from D1 is one that a query asked again shortly would not meet. */
export function isTransientD1Error(error: unknown): boolean {
  return TRANSIENT_D1.test(messageOf(error))
}

/**
 * Whether a failure is the deployment's own and passing, and not about what was asked: a store
 * that failed for a moment, or a store or another actor that did not answer in time (the
 * sentences `within` ends a wait with). Only for work that may be done twice: the caller decides
 * that, this only says what kind of failure it was. The message is read, not the class, because
 * a failure that crossed from another actor arrives as its sentence alone.
 */
export function isTransientError(error: unknown): boolean {
  const message = messageOf(error)
  return (
    TRANSIENT_D1.test(message) || /did not answer within|was not answered within/i.test(message)
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Whether a statement only reads. Only such a statement is asked again after a failure: a write
 * that failed may still have been made, and made twice it is not always the same.
 */
export function onlyReads(sql: string): boolean {
  if (/^\s*SELECT\b/i.test(sql)) return !/\bRETURNING\b/i.test(sql)
  if (/^\s*WITH\b/i.test(sql)) return !/\b(?:INSERT|UPDATE|DELETE|REPLACE|RETURNING)\b/i.test(sql)
  return false
}
