import { expect, it, vi } from "vitest";
import { createSetup } from "./setup";

function fixture() {
  const endpoint = "https://bee.example/mcp";
  let online = false;
  let mcp = false;
  const state = {
    state: "disconnected" as "disconnected" | "connected" | "pairing",
    paired: true,
    enabled: false,
    url: "https://bee.example",
    handle: "bee",
    dashboardUrl: "https://example",
    lastError: null,
    nextRetryAt: null,
    since: 0,
    remoteClients: 0,
    lastRemoteActivityAt: null,
    shares: [],
  };
  const grant = { remoteUrl: endpoint, authorized: false };
  const connection = vi.fn(async () => grant);
  const setRemoteAccess = vi.fn(async () => {
    state.state = "connected";
    state.enabled = true;
    return state;
  });
  const enable = vi.fn(async (id: string) => {
    if (id === "connect") online = true;
    else if (id === "bb--mcp") mcp = true;
    else throw Error(id);
  });
  const setup = createSetup({
    connect: () =>
      online ? { status: async () => state, setRemoteAccess } : undefined,
    mcp: () => (mcp ? { connection } : undefined),
    enable,
  });
  const register = vi.fn(async (_: string) => ({
    step: "approve" as const,
    authorizationUrl: "https://getbb.app/oauth/authorize?state=private",
  }));
  const linked = vi.fn(async () => true);
  const controller = new AbortController();
  const start = () => setup.start(controller.signal, linked, register);
  return {
    setup,
    grant,
    enable,
    connection,
    state,
    setRemoteAccess,
    start,
    register,
    linked,
    controller,
  };
}

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

it("turns on only the missing services and waits for a real grant before hiding setup", async () => {
  const f = fixture();
  expect(await f.setup.status(f.linked)).toEqual({ status: "disconnected" });
  expect(f.enable).not.toHaveBeenCalled();
  const first = f.start();
  await expect(f.start()).rejects.toThrow(/already in progress/);
  const pending = {
    status: "authorize",
    authorizationUrl: "https://getbb.app/oauth/authorize?state=private",
  };
  expect(await first).toEqual(pending);
  expect(f.enable.mock.calls).toEqual([["connect"], ["bb--mcp"]]);
  expect(f.setRemoteAccess).toHaveBeenCalledWith({ enabled: true });
  expect(f.connection).toHaveBeenCalledWith(
    "https://chatgpt.com/oauth/client.json",
  );
  expect(f.register).toHaveBeenCalledWith(f.grant.remoteUrl);
  expect(await f.setup.status(f.linked)).toEqual({
    status: "pending",
    step: "approve",
    url: f.grant.remoteUrl,
  });
  expect(f.linked).not.toHaveBeenCalled();
  expect(await f.start()).toEqual(pending);
  expect(f.register).toHaveBeenCalledOnce();
  f.grant.authorized = true;
  expect(await f.setup.status(f.linked)).toEqual({ status: "connected" });
  expect(await f.start()).toEqual({ status: "connected" });
  expect(f.enable).toHaveBeenCalledTimes(2);
  expect(f.register).toHaveBeenCalledOnce();
  f.grant.authorized = false;
  expect(await f.setup.status(f.linked)).toEqual({ status: "disconnected" });
});

it("restores services without messaging an already authorized client", async () => {
  const f = fixture();
  f.grant.authorized = true;
  expect(await f.start()).toEqual({ status: "connected" });
  expect(f.register).not.toHaveBeenCalled();
});

it("does not register when not paired, offline or disconnected while checking", async () => {
  const f = fixture();
  f.state.paired = false;
  await expect(f.start()).rejects.toThrow(/Sign in/);
  f.state.paired = true;
  f.state.enabled = true;
  f.state.state = "pairing";
  await expect(f.start()).rejects.toThrow(/come online/);
  expect(f.connection).not.toHaveBeenCalled();
  f.state.state = "connected";
  f.connection.mockImplementationOnce(async () => {
    f.controller.abort();
    return f.grant;
  });
  await expect(f.start()).rejects.toThrow();
  expect(f.register).not.toHaveBeenCalled();
});

it("never forwards private URLs or guesses when grant lookup fails", async () => {
  const f = fixture();
  for (const url of [
    "http://127.0.0.1/mcp",
    "https://other.example/mcp",
    "https://bee.example/mcp?secret=x",
    "https://secret@bee.example/mcp",
  ]) {
    f.grant.remoteUrl = url;
    await expect(f.start()).rejects.toThrow(/address/);
  }
  f.state.url = "https://user@bee.example";
  f.grant.remoteUrl = "https://bee.example/mcp";
  await expect(f.start()).rejects.toThrow(/address/);
  f.connection.mockRejectedValueOnce(Error("secret"));
  await expect(f.start()).rejects.toThrow(/Could not check/);
  expect(f.register).not.toHaveBeenCalled();
});

it("does not mistake another ChatGPT account's grant for this account's active link", async () => {
  const f = fixture();
  f.grant.authorized = true;
  f.linked.mockResolvedValue(false);
  expect(await f.start()).toMatchObject({ status: "authorize" });
  expect(f.register).toHaveBeenCalledOnce();
  f.setup.reset();
  expect(await f.setup.status(f.linked)).toEqual({ status: "disconnected" });
  f.linked.mockRejectedValue(new Error("private"));
  await expect(f.start()).rejects.toThrow(/Could not check/);
  expect(f.register).toHaveBeenCalledOnce();
});

it("expires the short-lived handoff and drops it immediately on logout", async () => {
  const f = fixture();
  const now = vi.spyOn(Date, "now").mockReturnValue(100);
  try {
    await f.start();
    now.mockReturnValue(301000);
    expect(await f.setup.status(f.linked)).toEqual({ status: "disconnected" });
    await f.start();
    f.setup.reset();
    expect(await f.setup.status(f.linked)).toEqual({ status: "disconnected" });
    expect(f.register).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
  }
});
