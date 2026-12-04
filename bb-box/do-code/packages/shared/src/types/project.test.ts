import { assert, it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { OrchestrationProjectShell } from "./orchestrationProject.ts";

import { ReceivedProjectIcon } from "./project.ts";
const decodeReceivedIcon = Schema.decodeUnknownEffect(ReceivedProjectIcon);
const encodeReceivedIcon = Schema.encodeEffect(ReceivedProjectIcon);
const decodeProjectShell = Schema.decodeUnknownEffect(
  OrchestrationProjectShell,
);

effectIt.effect("sends and stores icons in their plain shape", () =>
  Effect.gen(function* () {
    for (const icon of [
      { kind: "monogram", text: "क्ष्म", color: "violet" },
      { kind: "lucide", name: "alarm-clock", color: "blue" },
      { kind: "emoji", emoji: "🚀" },
    ] as const) {
      assert.deepEqual(yield* encodeReceivedIcon(icon), icon);
      assert.deepEqual(yield* decodeReceivedIcon(icon), icon);
    }
  }),
);

effectIt.effect("reads monograms stored in the pre-v2 fallback shape", () =>
  Effect.gen(function* () {
    const monogram = { kind: "monogram", text: "DC", color: "violet" } as const;
    const fallback = {
      kind: "lucide",
      name: "folder-code",
      color: "violet",
    } as const;
    for (const legacy of [
      { ...fallback, monogramText: "DC" },
      { ...fallback, monogram: "DC" },
    ]) {
      assert.deepEqual(yield* decodeReceivedIcon(legacy), monogram);
    }
  }),
);

effectIt.effect("an icon kind from a newer server shows the default icon", () =>
  Effect.gen(function* () {
    assert.isNull(
      yield* decodeReceivedIcon({
        kind: "image",
        url: "https://example.com/a.png",
      }),
    );
    const shell = yield* decodeProjectShell({
      id: "project-1",
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      projectIcon: { kind: "image", url: "https://example.com/a.png" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.isNull(shell.projectIcon);
    const broken = yield* Effect.exit(decodeReceivedIcon({ kind: "emoji" }));
    assert.strictEqual(broken._tag, "Failure");
  }),
);
