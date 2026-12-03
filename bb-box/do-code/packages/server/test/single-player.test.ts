import {
  contract,
  definePlugin,
  op,
  type ServerApi,
  SYSTEM_CALLER,
  threads,
  Type,
  users,
} from "@do-code/plugin";
import { MAX_KEPT_BYTES, MAX_KEPT_VALUE_BYTES } from "@do-code/plugin";
import type { ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * What only the creator of a thread may have, where the platform's own tests cannot reach: a
 * picture on the creator's machine, what a page keeps against a removal and its limits when two
 * writes cross, and a thread whose creator is no longer a member. Sawyer and Cy create threads,
 * Maya reads them, and Jon is the server's owner.
 */

/** A machine with one picture on it as it is now, and as the thread kept it when it was shown. */
const pictures = contract("machines", {
  readMedia: op({
    scope: "thread",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      path: Type.String(),
      kept: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({
      data: Type.Union([Type.String(), Type.Null()]),
      mimeType: Type.Optional(Type.String()),
    }),
  }),
});
const machine = definePlugin({
  manifest: { id: "machines", name: "Machines", core: true },
  server(bb: ServerApi) {
    bb.implement(pictures.readMedia, async ({ kept }) => ({
      data: btoa(kept === true ? "as it was shown" : "as it is now on the machine"),
      mimeType: "image/png",
    }));
  },
});

let bb: TestDeployment;
beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [machine] });
  await bb.person("jon", "Jon", "owner");
  for (const id of ["sawyer", "maya", "cy"]) await bb.person(id);
});
afterAll(async () => {
  await bb.close();
});

const rested = (state: { busy: boolean; status: string }) => !state.busy && state.status === "idle";

describe("a picture a reply showed from the creator's machine", () => {
  it("is what the thread kept of it to a reader, and read from the machine only for its creator", async () => {
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "shoot it",
    });
    const served = async (who: string) => {
      const { url } = await bb.op<{ url: string }>(who, "pages.link", {
        kind: "media",
        threadId: thread.id,
        id: "/home/sawyer/shots/one.png",
      });
      const answer = await bb.request(null, "GET", url);
      expect(answer.status).toBe(200);
      return await answer.text();
    };
    expect(await served("maya")).toBe("as it was shown");
    expect(await served("jon")).toBe("as it was shown");
    expect(await served("sawyer")).toBe("as it is now on the machine");
  });
});

describe("what a page keeps", () => {
  const caller = (user: string) => ({
    user,
    role: "member" as const,
    door: "app" as const,
    thread: null,
    person: true,
    via: [],
  });
  const keptOf = async (user: string) =>
    (await bb.app.call(caller(user), users.kept, {})) as { items: { key: string }[] };

  it("takes one of two writes that cross when only one fits, and keeps within its limit", async () => {
    const value = "x".repeat(MAX_KEPT_VALUE_BYTES);
    const fits = Math.floor(MAX_KEPT_BYTES / MAX_KEPT_VALUE_BYTES);
    for (let at = 0; at < fits - 1; at++) {
      await bb.op("maya", "users.keep", { key: `full-${at}`, value });
    }
    const crossing = await Promise.allSettled(
      ["one", "two"].map((key) => bb.op("maya", "users.keep", { key, value })),
    );
    expect(crossing.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      (crossing.find((one) => one.status === "rejected") as PromiseRejectedResult).reason,
    ).toMatchObject({ message: "That is more than a page keeps in all." });
    expect((await keptOf("maya")).items).toHaveLength(fits);
  });

  it("is not written for someone removed while their write was on its way", async () => {
    await bb.op("cy", "users.keep", { key: "draft", value: "before" });
    await bb.remove("cy");
    // A write the platform let through before the removal, arriving after it.
    await expect(
      bb.app.call(caller("cy"), users.keep, { key: "draft", value: "after" }),
    ).rejects.toMatchObject({ message: "You are no longer a member here." });
    expect((await keptOf("cy")).items).toEqual([]);
  });
});

describe("a thread whose creator is no longer a member", () => {
  it("does not run, nor start anything under it, and says why", async () => {
    await bb.person("ann");
    const thread = await bb.api<ThreadSummary>("ann", "POST", "/api/v1/threads", {
      text: "first words",
    });
    await bb.follow("ann", thread.id, rested);
    await bb.remove("ann");
    // The app's own work in it, which runs as its creator, as everything in it does.
    await expect(
      bb.app.call(SYSTEM_CALLER, threads.send, {
        threadId: thread.id,
        text: "carry on",
        requestId: "after-removal",
      }),
    ).rejects.toMatchObject({
      message: "Ann created this thread and is no longer a member here, so it cannot run.",
    });
    await expect(
      bb.app.call(SYSTEM_CALLER, threads.create, { parentId: thread.id, text: "a sub-thread" }),
    ).rejects.toMatchObject({
      message: "Ann is no longer a member here, so nothing more runs as them.",
    });
    const state = await bb.follow("maya", thread.id, rested);
    expect(state.messages.map((one) => one.role)).toEqual(["user", "assistant"]);
  });
});
