// The frame's host (frame.ts): the backend's refusals come through the platform as 422, by name,
// and the page is given them with the statuses Do Code's server gave them, so that "gone or not
// theirs" (404, 403) is told apart from "try again".
import { describe, expect, it } from "vitest";
import { BbError, type Session } from "@bb-box/app-kit/frontend";
import {
  CallError,
  GivenUp,
  isNotServed,
  NotServed,
  Unreached,
} from "../../src/page/calls.ts";
import { frameHost, NOT_AVAILABLE_YET } from "../../src/page/frame.ts";

const sessionRefusing = (error: unknown) =>
  ({
    me: { id: "user_1", name: "Ada", email: "ada@example.com" },
    home: "ws_1",
    workspaces: [
      {
        id: "ws_1",
        name: "Ada's",
        apis: { "app.bb.docode": { operations: ["threads.state"] } },
      },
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
      expect([
        (refused as CallError).status,
        (refused as CallError).code,
      ]).toEqual([status, name]);
    }
  });

  it("refuses an operation the backend does not serve as not served, never as not found", async () => {
    // Not in what the platform said the backend serves: refused here, without asking.
    const host = frameHost(sessionRefusing(new Error("not asked")));
    const refused = await host.call("machines.pairing", { code: "ABCD" }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(NotServed);
    expect(isNotServed(refused)).toBe(true);
    expect([
      (refused as CallError).status,
      (refused as CallError).code,
    ]).toEqual([501, "NotServed"]);
    expect((refused as CallError).message).toBe(NOT_AVAILABLE_YET);
    // Nor when the platform says the backend does not know it.
    const unknown = await refusal(
      new BbError("UnknownOperation", "No.", 404, "platform"),
    );
    expect([
      (unknown as CallError).status,
      (unknown as CallError).code,
    ]).toEqual([501, "NotServed"]);
  });

  it("calls an operation whose name has a dash by its name in the catalog", async () => {
    const asked: string[] = [];
    const host = frameHost({
      ...sessionRefusing(undefined),
      workspaces: [
        {
          id: "ws_1",
          name: "Ada's",
          apis: {
            "app.bb.docode": {
              operations: ["modelAccess.list", "threads.state"],
            },
          },
        },
      ],
      api: () => ({
        call: async (op: string) => {
          asked.push(op);
          return { ok: true };
        },
      }),
    } as unknown as Session);
    const serves = (op: string) => host.serves?.(op);
    expect([serves("model-access.list"), serves("threads.state")]).toEqual([
      true,
      true,
    ]);
    expect(serves("model-access.startSignIn")).toBe(false);
    await host.call("model-access.list", { scope: "personal" });
    await host.call("threads.state", { threadId: "t1" });
    expect(asked).toEqual(["modelAccess.list", "threads.state"]);
  });

  it("passes a call's signal and keepalive to app-kit, and gives up one called off", async () => {
    const asked: unknown[] = [];
    const host = frameHost({
      ...sessionRefusing(undefined),
      api: () => ({
        call: (
          _op: string,
          _input: unknown,
          options: { signal?: AbortSignal },
        ) => {
          asked.push(options);
          return new Promise((_, reject) =>
            options.signal?.addEventListener("abort", () =>
              reject(options.signal?.reason),
            ),
          );
        },
      }),
    } as unknown as Session);
    // A command the person made: sent so that it still leaves if the page goes now.
    void host.call("threads.state", { threadId: "t1" }, { keepalive: true });
    expect(asked).toEqual([{ keepalive: true }]);
    // Called off on its way: given up, which is not "cannot be reached" (the page's connection
    // is not dropped for it).
    const callOff = new AbortController();
    const read = host
      .call("threads.state", { threadId: "t1" }, { signal: callOff.signal })
      .catch((error: unknown) => error);
    expect(asked[1]).toEqual({ signal: callOff.signal });
    callOff.abort();
    expect(await read).toBeInstanceOf(GivenUp);
  });

  it("keeps the platform's own refusals as the platform gave them", async () => {
    const forbidden = await refusal(
      new BbError("Forbidden", "No.", 403, "platform"),
    );
    expect([
      (forbidden as CallError).status,
      (forbidden as CallError).code,
    ]).toEqual([403, "Forbidden"]);
    // Not reached at all: the backend is starting again.
    expect(
      await refusal(
        new BbError("BackendUnavailable", "Away.", 503, "platform"),
      ),
    ).toBeInstanceOf(Unreached);
  });

  it("follows the person's computers on Machines' topic, on their own key, where Machines has it", async () => {
    const asked: Array<[string, string, string]> = [];
    let handler: ((event: unknown) => void) | undefined;
    let onGone: (() => void) | undefined;
    const session = (topics: string[] | undefined) =>
      ({
        ...sessionRefusing(undefined),
        workspaces: [
          {
            id: "ws_1",
            name: "Ada's",
            apis: {
              "app.bb.docode": {
                operations: ["threads.state"],
                topics: ["member", "thread"],
              },
              ...(topics === undefined
                ? {}
                : { "app.bb.machines": { operations: ["list"], topics } }),
            },
          },
        ],
        api: (name: string) => ({
          subscribe: async (
            topic: string,
            key: string,
            given: (event: unknown) => void,
            options: { onGone: () => void },
          ) => {
            asked.push([name, topic, key]);
            handler = given;
            onGone = options.onGone;
            return () => {};
          },
        }),
      }) as unknown as Session;
    const told: string[] = [];
    const host = frameHost(session(["computers", "jobs"]));
    await host.followComputers!({
      changed: (machine) => told.push(`changed ${machine}`),
      gone: () => told.push("gone"),
    });
    expect(asked).toEqual([["app.bb.machines", "computers", "user_1"]]);
    handler!({ machine: "m_lab" }); // `changed`, or `removed`: both say which
    onGone!();
    expect(told).toEqual(["changed m_lab", "gone"]);
    // Machines not installed here, or without the topic: nothing to follow.
    expect(frameHost(session(undefined)).followComputers).toBeUndefined();
    expect(frameHost(session(["jobs"])).followComputers).toBeUndefined();
  });
});
