import { ThreadId } from "@bb-box/agents-shared/types";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerThreadItems } from "./composerThreadItems.ts";

const shell = (
  id: string,
  title: string,
  overrides: Partial<
    Parameters<typeof matchComposerThreadItems>[0]["shells"][number]
  > = {},
) => ({
  id: ThreadId.make(id),
  title,
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

describe("matchComposerThreadItems", () => {
  it("offers nothing for a bare @ so the picker stays a file picker", () => {
    expect(
      matchComposerThreadItems({
        shells: [shell("t1", "Fix login")],
        excludeThreadId: null,
        query: "  ",
      }),
    ).toEqual([]);
  });

  it("matches titles, newest first, skipping self and archived", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("old", "Login flow", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("new", "Login redesign", {
          updatedAt: "2026-02-01T00:00:00.000Z",
        }),
        shell("self", "Login self"),
        shell("gone", "Login archived", {
          archivedAt: "2026-01-02T00:00:00.000Z",
        }),
        shell("nope", "Unrelated"),
      ],
      excludeThreadId: ThreadId.make("self"),
      query: "LOGIN",
    });
    expect(items.map((item) => item.thread.threadId)).toEqual(["new", "old"]);
    expect(items[0]).toMatchObject({ type: "thread", label: "Login redesign" });
  });
});
