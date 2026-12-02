// The frame's host (frame.ts): the backend's refusals come through the platform as 422, by name,
// and the page is given them with the statuses Do Code's server gave them, so that "gone or not
// theirs" (404, 403) is told apart from "try again".
import { describe, expect, it } from "vitest";
import { BbError, type Session } from "@bb-next/app-kit/frontend";
import { CallError, Unreached } from "../../src/page/calls.ts";
import { frameHost } from "../../src/page/frame.ts";

const sessionRefusing = (error: unknown) =>
  ({
    me: { id: "user_1", name: "Ada", email: "ada@example.com" },
    home: "ws_1",
    workspaces: [
      { id: "ws_1", name: "Ada's", apis: { "app.bb.docode": { operations: ["threads.state"] } } },
    ],
    api: () => ({
      call: async () => {
        throw error;
      },
    }),
    onState: () => () => {},
  }) as unknown as Session;

const refusal = async (error: unknown) =>
  frameHost(sessionRefusing(error))
    .call("threads.state", { threadId: "t1" })
    .then(
      () => undefined,
      (refused: unknown) => refused,
    );

describe("the frame's host", () => {
  it("gives the backend's refusals the statuses its server gave them", async () => {
    for (const [name, status] of [
      ["NotFound", 404],
      ["Denied", 403],
      ["Conflict", 409],
      ["Invalid", 400],
      ["Unavailable", 422],
    ] as const) {
      const refused = await refusal(new BbError(name, "Said.", 422, "app"));
      expect(refused).toBeInstanceOf(CallError);
      expect([(refused as CallError).status, (refused as CallError).code]).toEqual([status, name]);
    }
  });

  it("keeps the platform's own refusals as the platform gave them", async () => {
    const forbidden = await refusal(new BbError("Forbidden", "No.", 403, "platform"));
    expect([(forbidden as CallError).status, (forbidden as CallError).code]).toEqual([
      403,
      "Forbidden",
    ]);
    // Not reached at all: the backend is starting again.
    expect(
      await refusal(new BbError("BackendUnavailable", "Away.", 503, "platform")),
    ).toBeInstanceOf(Unreached);
  });
});
