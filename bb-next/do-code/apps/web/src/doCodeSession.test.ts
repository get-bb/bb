import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const resolveInitialServerAuthGateState = vi.fn();
vi.mock("./environments/primary/auth", () => ({ resolveInitialServerAuthGateState }));

const { __resetDoCodeSessionForTests, doCodeSignedIn } = await import("./doCodeSession");

describe("doCodeSignedIn", () => {
  beforeEach(() => {
    resolveInitialServerAuthGateState.mockReset();
    __resetDoCodeSessionForTests();
  });

  it("is true for a session the server accepts, asking each time", async () => {
    resolveInitialServerAuthGateState.mockResolvedValue({ status: "authenticated" });
    expect(await doCodeSignedIn()).toBe(true);
    expect(await doCodeSignedIn()).toBe(true);
    expect(resolveInitialServerAuthGateState).toHaveBeenCalledTimes(2);
  });

  it("is false once the server says to sign in, and does not ask again", async () => {
    resolveInitialServerAuthGateState.mockResolvedValue({ status: "requires-auth", auth: {} });
    expect(await doCodeSignedIn()).toBe(false);
    resolveInitialServerAuthGateState.mockResolvedValue({ status: "authenticated" });
    expect(await doCodeSignedIn()).toBe(false);
    expect(resolveInitialServerAuthGateState).toHaveBeenCalledTimes(1);
  });

  it("is true when the session could not be read, and asks again", async () => {
    resolveInitialServerAuthGateState.mockRejectedValue(new Error("offline"));
    expect(await doCodeSignedIn()).toBe(true);
    resolveInitialServerAuthGateState.mockResolvedValue({ status: "requires-auth", auth: {} });
    expect(await doCodeSignedIn()).toBe(false);
  });
});
