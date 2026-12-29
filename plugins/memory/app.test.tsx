// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { Memory, type MemoryRecord } from "./contract";

const app = await loadPluginApp(() => import("./app"));

const memory: MemoryRecord = {
  id: "mem_1",
  scope: "project",
  projectId: "proj_1",
  name: "validation",
  summary: "Run focused tests.",
  details: "Use the repository test command.",
  kind: "procedure",
  tags: ["testing"],
  importance: 60,
  pinned: false,
  sourceThreadId: null,
  writeReason: "Durable repository convention",
  version: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("memory settings", () => {
  it("lists all memories and saves an inline edit", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        services: [
          fakeService(Memory, {
            listMemories: () => ({ memories: [memory] }),
            updateMemory: () => ({
              memory: {
                ...memory,
                summary: "Run all focused tests.",
                version: 2,
              },
            }),
          }),
        ],
      },
    );

    expect(await slot.findByText("validation")).toBeTruthy();
    expect(slot.getByText("project")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Edit" }));
    fireEvent.change(slot.getByLabelText("Memory summary"), {
      target: { value: "Run all focused tests." },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "svc.memory.updateMemory",
        input: expect.objectContaining({
          id: memory.id,
          expectedVersion: 1,
          summary: "Run all focused tests.",
        }),
      }),
    );
    await slot.findByText("Run all focused tests.");
  });

  it("confirms and deletes a memory", async () => {
    const confirm = vi
      .fn<(message: string) => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        services: [
          fakeService(Memory, {
            listMemories: () => ({ memories: [memory] }),
            deleteMemory: () => ({ deleted: { id: memory.id, version: 2 } }),
          }),
        ],
      },
    );

    expect(await slot.findByText("validation")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Delete" }));
    expect(confirm).toHaveBeenCalledWith("Delete memory “validation”?");
    expect(
      slot.rpcCalls.filter((call) => call.method === "svc.memory.deleteMemory"),
    ).toEqual([]);
    expect(slot.getByText("validation")).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "svc.memory.deleteMemory",
        input: { id: memory.id, expectedVersion: 1 },
      }),
    );
    await waitFor(() => expect(slot.queryByText("validation")).toBeNull());
  });
});
