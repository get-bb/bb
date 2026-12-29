// @vitest-environment jsdom

import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { experimental_makeActionContext } from "@get-bb/plugin/bb-only/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";

afterEach(cleanup);

it("runs the workspace script from the command palette in a new terminal", async () => {
  const actionContext = experimental_makeActionContext();
  const openTerminal = vi.fn(async () => true);
  const app = await loadPluginApp(() => import("./app"), {
    navigate: {
      ...actionContext.navigate,
      experimental_openTerminal: openTerminal,
    },
  });
  const command = app.commands.find(({ id }) => id === "run")!;
  const context = {
    ...actionContext,
    threadId: "thr_1",
    projectId: null,
  };
  expect(command.isAvailable?.(context)).toBe(true);
  expect(command.isAvailable?.({ ...context, threadId: null })).toBe(false);

  const create = vi.fn(async () => ({ id: "term_1" }));
  const input = vi.fn(async () => ({ id: "term_1" }));
  renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      sdk: {
        threads: { get: async () => ({ environmentId: "env_1" }) },
        environments: {
          get: async () => ({ id: "env_1", hostId: "host_1", path: "/repo" }),
        },
        files: {
          read: async () => ({
            content: '[scripts]\nrun = "pnpm dev"\nrunMode = "concurrent"\n',
            contentEncoding: "utf8",
          }),
        },
        terminals: { create, input },
      } as never,
    },
  );
  await command.run(context);

  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ scope: { kind: "thread", threadId: "thr_1" } }),
  );
  expect(input).toHaveBeenCalledWith({
    terminalId: "term_1",
    dataBase64: btoa("pnpm dev\n"),
  });
  expect(openTerminal).toHaveBeenCalledWith({ terminalId: "term_1" });
});

it("offers the fork only on a surface with a composer, and opens the new thread", async () => {
  const actionContext = experimental_makeActionContext();
  const toThread = vi.fn();
  const app = await loadPluginApp(() => import("./app"), {
    navigate: { ...actionContext.navigate, toThread },
  });
  const fork = vi.fn(async () => ({ id: "thr_fork" }));
  renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      sdk: {
        threads: {
          get: async () => ({
            id: "thr_1",
            title: "Fix it",
            environmentId: "env_1",
          }),
          fork,
        },
        environments: { get: async () => ({ id: "env_1", hostId: "host_1" }) },
      } as never,
    },
  );
  const item = app.messageActions[0]!.experimental_item!;
  const input = {
    ...actionContext,
    message: { role: "assistant", threadId: "thr_1", sourceSeqEnd: 7 },
    requestEdit: null,
    data: true,
  };
  expect(item(input as never)).toBeNull();
  expect(item({ ...input, composer: {}, data: false } as never)).toBeNull();
  const action = item({ ...input, composer: {} } as never)!;
  expect(action.label).toBe("Fork to new workspace");
  await action.run({} as never);
  expect(fork).toHaveBeenCalledWith({
    sourceThreadId: "thr_1",
    sourceSeqEnd: 7,
    title: "Fix it",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_1" },
      inputs: {},
    },
  });
  expect(toThread).toHaveBeenCalledWith("thr_fork");
});
