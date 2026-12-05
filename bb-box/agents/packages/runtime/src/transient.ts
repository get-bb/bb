/**
 * Whether a failure is the deployment's own and passing, and not about what was asked: a store or
 * another actor that did not answer in time (the sentences `within` ends a wait with). Only for
 * work that may be done twice: the caller decides that, this only says what kind of failure it
 * was. The message is read, not the class, because a failure that crossed from another actor
 * arrives as its sentence alone.
 */
export function isTransientError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /did not answer within|was not answered within/i.test(message);
}
