// @vitest-environment jsdom
import { Context } from "cordis";
import { it, expect, vi } from "vitest";
import { act, fireEvent, waitFor } from "@testing-library/react";
import * as v from "valibot";
import { mountPanel, settings } from "./panel.js";
import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import entry from "./fixtures/keep-awake/server.js";
import { keepAwakeHostContract } from "./fixtures/keep-awake/contract.js";
import { workerEntry } from "./worker.js";

function worker() {
  const kill = vi.fn();
  const spawn = vi.fn(() => ({
    kill,
    once() {
      return this;
    },
  }));
  const host = experimental_createHostEntryHarness(
    workerEntry({ platform: "darwin", pid: 123, spawn }),
  );
  return { host, spawn, kill };
}

it("does not retire the worker fiber or its retained lease on per-call cancellation", async () => {
  const { host, kill, spawn } = worker();
  try {
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      host.experimental_call(
        "setEnabled",
        { enabled: true },
        { signal: cancelled.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(spawn).not.toHaveBeenCalled();
    await host.experimental_call("setEnabled", { enabled: true });
    await host.experimental_call("setEnabled", { enabled: true });
    expect(spawn).toHaveBeenCalledOnce();
    expect(host.experimental_getRetainedWorkerLeaseCount()).toBe(1);
    await expect(
      host.experimental_call(
        "setEnabled",
        { enabled: false },
        { signal: cancelled.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(kill).not.toHaveBeenCalled();
  } finally {
    await host.experimental_dispose();
  }
  expect(kill).toHaveBeenCalledOnce();
  expect(host.experimental_getRetainedWorkerLeaseCount()).toBe(0);
});

it("uses the existing server as a compatibility peer between a Cordis app and a Cordis host worker", async () => {
  const { host, spawn, kill } = worker();
  const { bb, harness } = createFakePluginHost({
    pluginId: "keep-awake",
    sdk: {
      hosts: {
        list: async () => [
          makeHostResponse({
            id: "machine",
            name: "Machine",
            status: "connected",
          }),
        ],
      },
      subscribe: () => () => {},
    },
    experimental_callHostRpc({ method, input, signal }) {
      if (method !== "setEnabled") throw Error("Unexpected worker method");
      return host.experimental_call(
        method,
        v.parse(keepAwakeHostContract.setEnabled.input, input),
        { signal },
      );
    },
  });
  const controller = new AbortController();
  const app = new Context();
  let owner = app.use(settings);
  const reads = vi.fn();
  const { mount, binding } = mountPanel(app, controller.signal);
  try {
    await testFactory(entry)(bb);
    const running = harness.runService("desired-state-reconciler");
    const frontend = await loadPluginApp(mount, {
      pluginId: "keep-awake",
      remote: {
        signal: controller.signal,
        call(_id, method, input) {
          if (method === "getConfiguration") reads();
          return harness.callRpc(method, input);
        },
        onInvalidate: (_id, notify) =>
          harness.experimental_onRpcInvalidation(() =>
            queueMicrotask(() =>
              notify(harness.experimental_rpcInvalidations.at(-1) ?? null),
            ),
          ),
      },
    });
    await owner;
    expect(owner.isReady).toBe(true);
    expect(reads).not.toHaveBeenCalled();
    const view = renderSlot(frontend.settingsSections[0]!, {});
    try {
      const button = await view.findByRole("button", { name: "Keep awake" });
      expect(button.getAttribute("aria-pressed")).toBe("false");
      await act(async () => {
        await harness.runCli(["enable"]);
      });
      await waitFor(() =>
        expect(button.getAttribute("aria-pressed")).toBe("true"),
      );
      await waitFor(() => expect(spawn).toHaveBeenCalledOnce());
      expect(host.experimental_getRetainedWorkerLeaseCount()).toBe(1);
      fireEvent.click(button);
      await waitFor(() => expect(kill).toHaveBeenCalledOnce());
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(await bb.storage.kv.get("configuration")).toMatchObject({
        enabled: false,
      });
      await act(async () => {
        await owner.dispose();
      });
      expect(view.queryByRole("button")).toBeNull();
      await act(async () => {
        owner = app.use(settings);
        await owner;
        await binding;
      });
      const restored = await view.findByRole("button", { name: "Keep awake" });
      expect(restored.getAttribute("aria-pressed")).toBe("false");
    } finally {
      view.unmount();
    }
    const before = reads.mock.calls.length;
    await harness.runCli(["enable"]);
    expect(reads).toHaveBeenCalledTimes(before);
    controller.abort();
    await owner;
    expect(app.get("model")).toBeUndefined();
    await harness.dispose();
    await running.done;
  } finally {
    controller.abort();
    await binding.dispose();
    await owner.dispose();
    await harness.dispose();
    await host.experimental_dispose();
  }
});
