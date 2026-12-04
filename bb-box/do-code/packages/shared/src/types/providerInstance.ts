import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const PROVIDER_SLUG_MAX_CHARS = 64;
const PROVIDER_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

const slugSchema = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROVIDER_SLUG_MAX_CHARS),
  Schema.isPattern(PROVIDER_SLUG_PATTERN),
);

export const ProviderDriverKind = slugSchema.pipe(
  Schema.brand("ProviderDriverKind"),
);
export type ProviderDriverKind = typeof ProviderDriverKind.Type;

export const ProviderInstanceId = slugSchema.pipe(
  Schema.brand("ProviderInstanceId"),
);
export type ProviderInstanceId = typeof ProviderInstanceId.Type;
