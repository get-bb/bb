import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { ToolActivityNativeAppReference } from "./providerRuntime.ts";

const ASSET_PATH_MAX_LENGTH = 1024;

export const AssetResource = Schema.Union([
  Schema.TaggedStruct("workspace-file", {
    threadId: ThreadId,
    path: TrimmedNonEmptyString.check(
      Schema.isMaxLength(ASSET_PATH_MAX_LENGTH),
    ),
  }),
  Schema.TaggedStruct("media-file", {
    threadId: ThreadId,
    path: TrimmedNonEmptyString.check(
      Schema.isMaxLength(ASSET_PATH_MAX_LENGTH),
    ),
  }),
  Schema.TaggedStruct("draft-workspace-file", {
    cwd: TrimmedNonEmptyString.check(Schema.isMaxLength(ASSET_PATH_MAX_LENGTH)),
    path: TrimmedNonEmptyString.check(
      Schema.isMaxLength(ASSET_PATH_MAX_LENGTH),
    ),
  }),
  Schema.TaggedStruct("attachment", {
    attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    fileName: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
    ),
    mimeType: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
    ),
    /** Generic attachments download by default. Document viewers opt into an
        inline response after deciding the file type is safe to preview. */
    disposition: Schema.optionalKey(Schema.Literals(["inline", "attachment"])),
    renderIntent: Schema.optionalKey(Schema.Literal("mcp-app")),
  }),
  Schema.TaggedStruct("tool-output-image", {
    threadId: ThreadId,
    itemId: TurnItemId,
    index: NonNegativeInt,
  }),
  Schema.TaggedStruct("native-app-icon", {
    app: ToolActivityNativeAppReference,
  }),
  // An upload a pull request body points at on GitHub. A private repository serves these only
  // to a request that carries a credential, which the client has none of, so the server fetches
  // them with the `gh` credential the repository at `cwd` authenticates with.
  Schema.TaggedStruct("github-media", {
    cwd: TrimmedNonEmptyString.check(Schema.isMaxLength(ASSET_PATH_MAX_LENGTH)),
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  }),
]);
export type AssetResource = typeof AssetResource.Type;
