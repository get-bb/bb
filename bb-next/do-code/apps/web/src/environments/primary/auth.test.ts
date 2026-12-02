import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const page = vi.hoisted(() => ({ signedIn: vi.fn<() => Promise<{ id: string } | undefined>>() }));
vi.mock("../../page", () => ({ thisPage: () => page }));

import { __resetServerAuthBootstrapForTests, resolveInitialServerAuthGateState } from "./auth";

afterEach(() => {
  __resetServerAuthBootstrapForTests();
  page.signedIn.mockReset();
});

describe("the routes' sign-in gate", () => {
  it("is open for someone signed in, and keeps that for the life of the page", async () => {
    page.signedIn.mockResolvedValue({ id: "u1" });
    expect(await resolveInitialServerAuthGateState()).toEqual({ status: "authenticated" });
    expect(await resolveInitialServerAuthGateState()).toEqual({ status: "authenticated" });
    expect(page.signedIn).toHaveBeenCalledTimes(1);
  });

  it("asks once for every route loading at the same time, and again for a signed-out page", async () => {
    page.signedIn.mockResolvedValue(undefined);
    const [first, second] = await Promise.all([
      resolveInitialServerAuthGateState(),
      resolveInitialServerAuthGateState(),
    ]);
    expect(first).toEqual({ status: "requires-auth" });
    expect(second).toBe(first);
    expect(page.signedIn).toHaveBeenCalledTimes(1);
    await resolveInitialServerAuthGateState();
    expect(page.signedIn).toHaveBeenCalledTimes(2);
  });

  it("fails as the page fails to say who is signed in", async () => {
    page.signedIn.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(resolveInitialServerAuthGateState()).rejects.toThrow("Failed to fetch");
    page.signedIn.mockResolvedValue({ id: "u1" });
    expect(await resolveInitialServerAuthGateState()).toEqual({ status: "authenticated" });
  });
});
