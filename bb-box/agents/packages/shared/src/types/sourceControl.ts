import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Open on purpose, like `ProviderDriverKind`: a server can report a host this client does not
 * ship a definition for, and clients fall back to a generic presentation instead of failing to
 * decode.
 */
export const SourceControlProviderKind = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9-]*$/),
).pipe(Schema.brand("SourceControlProviderKind"));
export type SourceControlProviderKind = typeof SourceControlProviderKind.Type;
