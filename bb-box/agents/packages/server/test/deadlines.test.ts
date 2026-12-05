import { DeadlineError, within, type ActorStub } from "@bb-box/agents-runtime";
import { describe, expect, it } from "vitest";
import { remoteDoc } from "../src/docs.ts";
import { doc } from "@bb-box/agents-plugin";

/** Any document of a store's will do. */
const SomeDoc = doc<{ items: string[] }>("test.items", () => ({ items: [] }));

const never = <T>() => new Promise<T>(() => {});

describe("a wait with a limit", () => {
  it("ends in an error that can be read when what was waited for never comes", async () => {
    const began = Date.now();
    const late = "The store did not answer within 0 s.";
    await expect(within(40, late, never())).rejects.toThrow(late);
    await expect(within(40, late, never())).rejects.toBeInstanceOf(
      DeadlineError,
    );
    expect(Date.now() - began).toBeLessThan(2_000);
  });

  it("hands on what came in time, and tells the work when it is given up on", async () => {
    expect(await within(1_000, "late", Promise.resolve("here"))).toBe("here");
    await expect(
      within(1_000, "late", Promise.reject(new Error("its own"))),
    ).rejects.toThrow("its own");
    let told: AbortSignal | undefined;
    await expect(
      within(20, "late", (signal) => {
        told = signal;
        return never();
      }),
    ).rejects.toThrow("late");
    expect(told?.aborted).toBe(true);
  });
});

describe("a document read from another actor", () => {
  it("is given up on, in a sentence that says so, when the actor never answers", async () => {
    // A store that takes the request and says nothing, as one was seen to for 55 s.
    const silent = { fetch: () => never<Response>() } as unknown as ActorStub;
    const doc = remoteDoc(() => silent, SomeDoc, 50);
    const began = Date.now();
    await expect(doc.get()).rejects.toThrow(/was not answered within/);
    expect(Date.now() - began).toBeLessThan(2_000);
  });
});
