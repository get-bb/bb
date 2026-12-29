import type { ChangedMessage } from "@bb/domain";
import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { BbHttpError } from "@bb/sdk/browser";
import { threadQueryKey } from "../queries/query-keys";
import { createAccessChangeOwner } from "./access-change-owner";

it("takes away only the threads that are out of reach, and only after a change of rights", async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(threadQueryKey("thr_gone"), {});
  queryClient.setQueryData(threadQueryKey("thr_kept"), {});
  queryClient.setQueryData(threadQueryKey("thr_offline"), {});
  const seen: ChangedMessage[] = [];
  const owner = createAccessChangeOwner({
    queryClient,
    onChanged: (message) => seen.push(message),
    readThread: async (threadId) => {
      if (threadId === "thr_gone")
        throw new BbHttpError({
          status: 404,
          code: "thread_not_found",
          message: "Thread not found",
          body: null,
        });
      if (threadId === "thr_offline") throw new TypeError("Failed to fetch");
    },
  });
  owner.handleConnected({ reconnected: false });
  owner.handleConnected({ reconnected: true, disconnectedAt: 1 });
  expect(seen).toEqual([]);
  owner.handleConnected({
    reconnected: true,
    disconnectedAt: 1,
    accessChanged: true,
  });
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(seen).toMatchObject([
    { entity: "system", changes: ["people-changed"] },
    { entity: "thread", id: "thr_gone", changes: ["thread-deleted"] },
  ]);
});
