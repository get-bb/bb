// @vitest-environment jsdom

import { GIT_PLUGIN_ID } from "@bb/domain";
import { invalidateTags, pluginTagScope } from "@bb/query-tags";
import {
  createRpcQueryHooks,
  type RpcQueryHost,
} from "@get-bb/plugin-sdk/internal/rpc-query-host";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { gitStatusTag } from "bb-plugin-bb--git/contract";
import { gitRpcContract } from "bb-plugin-bb--git/rpc-contract";
import { makeWorkspaceStatus } from "bb-plugin-bb--git/testing";
import { expect, it, vi } from "vitest";
import { useEnvironmentCheckoutDisplay } from "./git-plugin-queries";

let enabled = true;
let host: RpcQueryHost;
vi.mock("@/lib/plugin-slots", () => ({
  usePluginFrontendRegistered: () => enabled,
  usePluginFrontendSettled: () => true,
}));
vi.mock("@/lib/plugin-sdk-hooks", async () => {
  const { createRpcQueryHooks } =
    await import("@get-bb/plugin-sdk/internal/rpc-query-host");
  return createRpcQueryHooks(() => host);
});

it("batches thread branches, shares Git's existing cache and only rereads the invalidated checkout", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const reads: string[][] = [];
  const release = vi.fn();
  const watch = vi.fn(() => release);
  let branch = "main";
  host = {
    pluginId: null,
    queryClient,
    subscribe: () => () => {},
    watch,
    async call(id, method, input) {
      expect([id, method]).toEqual([GIT_PLUGIN_ID, "status"]);
      const { keys } = gitRpcContract.status.input.parse(input);
      reads.push(keys);
      return Object.fromEntries(
        keys.map((key) => [
          key,
          {
            outcome: "available",
            workspace: makeWorkspaceStatus({
              checkout: {
                kind: "branch",
                branchName: key === "a" ? branch : "stable",
                headSha: null,
              },
            }),
          },
        ]),
      );
    },
  };
  const legacy = createRpcQueryHooks(() => host);
  const probe = renderHook(() => [
    useEnvironmentCheckoutDisplay("a")?.label,
    useEnvironmentCheckoutDisplay("b")?.label,
    legacy.experimental_useRpcKeyedQuery({
      pluginId: GIT_PLUGIN_ID,
      contract: gitRpcContract,
      method: "status",
      keys: enabled ? ["a"] : [],
    }).data?.a?.outcome,
  ]);
  try {
    await waitFor(() =>
      expect(probe.result.current).toEqual(["main", "stable", "available"]),
    );
    expect(reads).toEqual([["a", "b"]]);
    branch = "feature";
    await act(async () => {
      await invalidateTags(queryClient, pluginTagScope(GIT_PLUGIN_ID), [
        gitStatusTag("a"),
      ]);
    });
    await waitFor(() =>
      expect(probe.result.current).toEqual(["feature", "stable", "available"]),
    );
    expect(reads).toEqual([["a", "b"], ["a"]]);
    enabled = false;
    probe.rerender();
    expect(probe.result.current).toEqual([undefined, undefined, undefined]);
    expect(release).toHaveBeenCalledTimes(watch.mock.calls.length);
    expect(watch).toHaveBeenCalledTimes(3);
  } finally {
    probe.unmount();
    queryClient.clear();
    enabled = true;
  }
});
