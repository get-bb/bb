import { expect, it, vi } from "vitest";
import { browserTool } from "./agent-actions.js";
import type { Session } from "bb-plugin-browser-automation/contract";
import type { Machine } from "./machines.js";

function fixture() {
  const threadId = "thr_one";
  const sessionId = "f64aa82d-f76c-41db-b994-88d70bbc1304";
  const session: Session = {
    threadId,
    id: sessionId,
    hostId: "host_one",
    backend: "local",
    state: "ready",
    createdAt: 1,
    expiresAt: 99999,
  };
  const machine: Machine = {
    id: session.hostId,
    name: "orchard",
    online: true,
    permissionCeiling: "full",
    sandbox: false,
    ownerThreadId: null,
  };
  const service = {
    open: vi.fn(async () => session),
    list: vi.fn(async () => [session]),
    run: vi.fn(async () => ({ text: "done", exitCode: 0, images: [] })),
    close: vi.fn(async () => ({ ...session, state: "closed" as const })),
  };
  const machines = {
    listFor: async () => ({ shown: [machine], hidden: 0 }),
    resolve: vi.fn(async () => machine),
  };
  const tool = browserTool(() => service, machines);
  async function invoke(request: unknown, enabled = true) {
    return (enabled ? tool : browserTool(() => undefined, machines)).execute(
      { request },
      {
        threadId,
        signal: new AbortController().signal,
        model: { provider: "test", modelId: "test" },
        callId: "call",
        documents: {
          read: async () => {
            throw Error();
          },
          update: async () => {
            throw Error();
          },
        },
        output: () => {},
      },
    );
  }
  return { service, session, machine, invoke, threadId, sessionId };
}

it("uses the selected machine and limits browser scripts to this headless session", async () => {
  const { service, session, invoke, threadId, sessionId } = fixture();
  const opened = await invoke({ action: "open", machine: "orchard" });
  expect(opened).toContain(sessionId);
  expect(opened).toContain("previewDirective");
  expect(service.open).toHaveBeenCalledWith({
    threadId,
    selection: { backend: "local", hostId: session.hostId },
  });
  expect(
    await invoke({ action: "run", sessionId, script: "1+1" }),
  ).toMatchObject({ isError: false });
  expect(service.run).toHaveBeenCalledWith({
    threadId,
    sessionId,
    script: "1+1",
    timeoutMs: 30000,
  });
  await invoke({ action: "close", sessionId });
  expect(service.close).toHaveBeenCalledWith({ threadId, sessionId });
});

it("rejects disabled service, desktop, cross-thread and permission downgrade", async () => {
  const { service, session, machine, invoke, sessionId } = fixture();
  const open = { action: "open", machine: "orchard" };
  const run = { action: "run", sessionId, script: "1+1" };
  await expect(invoke(open, false)).rejects.toThrow(/Enable Browser/);
  service.list.mockResolvedValueOnce([{ ...session, threadId: "thr_other" }]);
  await expect(invoke(run)).rejects.toThrow(/Not a headless/);
  service.list.mockResolvedValueOnce([{ ...session, backend: "desktop" }]);
  await expect(invoke(run)).rejects.toThrow(/Not a headless/);
  await expect(invoke({ ...open, backend: "desktop" })).rejects.toThrow();
  machine.permissionCeiling = "auto";
  await expect(invoke(open)).rejects.toThrow(/full access/);
  await expect(invoke(run)).rejects.toThrow(/full access/);
  expect(service.open).not.toHaveBeenCalled();
  expect(service.run).not.toHaveBeenCalled();
});
