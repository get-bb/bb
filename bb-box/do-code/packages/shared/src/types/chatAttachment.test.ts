import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  ChatAttachment,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "./chatAttachment.ts";

const decodeAttachment = Schema.decodeUnknownEffect(ChatAttachment);

it.effect("tolerates attachment types from newer builds", () =>
  Effect.gen(function* () {
    const attachment = yield* decodeAttachment({
      type: "somethingnew",
      id: "thread-1-00000000-0000-4000-8000-000000000003-glb",
      name: "scene.glb",
      mimeType: "model/gltf-binary",
      sizeBytes: 12,
    });
    assert.strictEqual(attachment.type, "somethingnew");
  }),
);

it.effect(
  "rejects malformed known attachment types instead of tolerating them",
  () =>
    Effect.gen(function* () {
      const base = {
        id: "thread-1-00000000-0000-4000-8000-000000000003-pdf",
        name: "report.pdf",
        mimeType: "application/pdf",
      };
      const oversizedFile = yield* Effect.exit(
        decodeAttachment({
          ...base,
          type: "file",
          sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1,
        }),
      );
      assert.strictEqual(Exit.isFailure(oversizedFile), true);
      const badMimeImage = yield* Effect.exit(
        decodeAttachment({
          ...base,
          type: "image",
          mimeType: "application/pdf",
          sizeBytes: 12,
        }),
      );
      assert.strictEqual(Exit.isFailure(badMimeImage), true);
    }),
);

it("isProviderSendTurnSupportedImageMimeType accepts raster formats and rejects svg", () => {
  assert.strictEqual(
    isProviderSendTurnSupportedImageMimeType("image/png"),
    true,
  );
  assert.strictEqual(
    isProviderSendTurnSupportedImageMimeType("IMAGE/JPEG"),
    true,
  );
  assert.strictEqual(
    isProviderSendTurnSupportedImageMimeType("image/svg+xml"),
    false,
  );
});
