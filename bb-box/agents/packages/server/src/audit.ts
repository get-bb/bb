import { audit, type AuditRecord } from "@bb-box/agents-plugin";
import type { RealmHost } from "./realm.ts";

/** What a line keeps in place of what could not be masked. */
export const WITHHELD =
  "[not kept: the stored values in it could not be masked]";

/**
 * A line of the audit log as it may be kept: with the values of stored credentials replaced by
 * their names in its input and its detail. This is the one place that is done, for a call of
 * any scope: the thread's actor passes what its realm recorded through here before handing it
 * to the server's store, and a store's actor passes every line through here before writing
 * it, its own and the ones the gateway and its threads hand it. The masker is whatever the
 * realm's plugins provide as `audit.mask`; a realm with none keeps the line as it is.
 *
 * If the masker fails, the line is still kept, since who did what is the point of the log,
 * but without its input and detail: a line that may hold a stored value is not written.
 */
export async function maskedRecord(
  entry: AuditRecord,
  realm: RealmHost | undefined,
  report: (error: unknown) => void,
): Promise<AuditRecord> {
  if (entry.input === null && entry.detail === null) return entry;
  const provider = realm?.kernel.pick(audit.mask) ?? null;
  if (provider === null) return entry;
  try {
    const mask = await provider();
    return {
      ...entry,
      input: entry.input === null ? null : mask(entry.input),
      detail: entry.detail === null ? null : mask(entry.detail),
    };
  } catch (error) {
    report(error);
    return {
      ...entry,
      input: entry.input === null ? null : WITHHELD,
      detail: entry.detail === null ? null : WITHHELD,
    };
  }
}
