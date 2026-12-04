import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  useWorkspaceMutationRefresh,
  workspaceMutationRefreshToken,
} from "./useWorkspaceMutationRefresh";

type Input = Parameters<typeof useWorkspaceMutationRefresh>[0];
function Probe(props: Input) {
  useWorkspaceMutationRefresh(props);
  return null;
}
let renderer: ReactTestRenderer | null = null;
const render = (props: Input) =>
  act(() => {
    if (renderer) renderer.update(<Probe {...props} />);
    else renderer = create(<Probe {...props} />);
  });
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

describe("workspace mutation refresh", () => {
  it("scopes the same mutation to each preview resource", () => {
    expect(
      workspaceMutationRefreshToken("file:/repo/README.md", "event-1"),
    ).not.toBe(workspaceMutationRefreshToken("diff:/repo", "event-1"));
    expect(
      workspaceMutationRefreshToken("file:/repo/README.md", null),
    ).toBeNull();
  });

  it("refreshes what it already shows once for the mutation it mounts with, and once for each one after", () => {
    const refresh = vi.fn();
    render({ mutationId: "event-1", refresh, resourceKey: "file:a" });
    expect(refresh).toHaveBeenCalledTimes(1);
    render({ mutationId: "event-1", refresh, resourceKey: "file:a" });
    expect(refresh).toHaveBeenCalledTimes(1);
    render({ mutationId: "event-2", refresh, resourceKey: "file:a" });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not ask a second time for a resource whose first load began as it arrived", () => {
    const refresh = vi.fn();
    // Mounted with a mutation already known, its first read in flight: that read holds it.
    render({
      loadingAfresh: true,
      mutationId: "event-1",
      refresh,
      resourceKey: "file:a",
    });
    expect(refresh).not.toHaveBeenCalled();
    // The read lands: nothing is asked for.
    render({
      loadingAfresh: false,
      mutationId: "event-1",
      refresh,
      resourceKey: "file:a",
    });
    expect(refresh).not.toHaveBeenCalled();
    // Another file in the same panel, read for the first time: again one read only.
    render({
      loadingAfresh: true,
      mutationId: "event-1",
      refresh,
      resourceKey: "file:b",
    });
    expect(refresh).not.toHaveBeenCalled();
    // A mutation that comes while that first read is still in flight may be newer than what
    // the read saw: it is asked for again.
    render({
      loadingAfresh: true,
      mutationId: "event-2",
      refresh,
      resourceKey: "file:b",
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    // Back to a file already shown from what was kept: refreshed as before.
    render({
      loadingAfresh: false,
      mutationId: "event-2",
      refresh,
      resourceKey: "file:a",
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
