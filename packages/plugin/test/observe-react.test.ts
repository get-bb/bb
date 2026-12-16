// @vitest-environment jsdom
import { it, vi, expect } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import * as v from "valibot";
import { defineService, state } from "../src/index.js";
import { projectState, type StateBinding } from "../src/observations.js";
import { useObserve } from "../src/app.js";

it("keeps a rendered observation subscribed across renders and drops the previous generation immediately", async () => {
  const Tasks = defineService("tasks", {
    get: state({ id: v.string(), output: v.string() }),
  });
  const controller = new AbortController();
  const release = vi.fn();
  const read = vi.fn<StateBinding["read"]>(async (queries) =>
    queries.map(({ key }) => ({ key, data: "saved" })),
  );
  const client = projectState(Tasks, {
    signal: controller.signal,
    watch: () => release,
    reconnect: () => () => {},
    read,
  });
  const hook = renderHook(() => useObserve(client.get("task_1")));
  try {
    await waitFor(() =>
      expect(hook.result.current).toEqual({ status: "ready", data: "saved" }),
    );
    hook.rerender();
    expect(read).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    act(() => controller.abort());
    expect(hook.result.current).toEqual({ status: "loading" });
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    hook.unmount();
  }
});
