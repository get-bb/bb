import { afterEach, describe, expect, it } from "vitest";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { startInitialThreadReads } from "./initial-thread-reads";

const { queryClient } = createQueryClientTestHarness();

afterEach(() => {
  queryClient.clear();
});

describe("startInitialThreadReads", () => {
  it.each(["/projects/proj_a/threads/thr_target", "/threads/thr_target"])(
    "starts the thread's detail and timeline reads for %s",
    (pathname) => {
      startInitialThreadReads(queryClient, { pathname, signedIn: true });
      for (const key of [
        threadDetailBootstrapQueryKey("thr_target"),
        threadTimelineQueryKey("thr_target"),
      ]) {
        expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
      }
    },
  );

  it("starts no reads while the pairing screen is showing", () => {
    startInitialThreadReads(queryClient, {
      pathname: "/projects/proj_a/threads/thr_target",
      signedIn: false,
    });
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });

  it("starts no reads for a page that is not a thread", () => {
    startInitialThreadReads(queryClient, {
      pathname: "/projects/proj_a",
      signedIn: true,
    });
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });
});
