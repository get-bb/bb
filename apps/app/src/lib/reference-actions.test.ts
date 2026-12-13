import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentalPluginActionContext,
  ExperimentalReferenceActionRegistration,
} from "@get-bb/plugin-sdk";
import {
  CORE_REFERENCE_ACTION_SLOTS,
  resolveReferenceActions,
  toExperimentalReference,
} from "./reference-actions";
import type { PluginReferenceActionSlot } from "./plugin-slots";

function slot(
  pluginId: string,
  registration: ExperimentalReferenceActionRegistration,
): PluginReferenceActionSlot {
  return { ...registration, pluginId, generation: 1 };
}

const actionContext = () => ({}) as ExperimentalPluginActionContext;
const urlTarget = {
  reference: { kind: "url" as const, url: "https://a.dev/" },
  surface: "chat-link" as const,
  threadId: "thr_1",
  messageId: "msg_1",
  label: "A docs",
};
const fileTarget = {
  reference: { kind: "file" as const, hostId: "host_1", path: "/r/a.md" },
  surface: "file-preview" as const,
  threadId: "thr_1",
  messageId: null,
  label: null,
};

function labels(groups: ReturnType<typeof resolveReferenceActions>) {
  return groups.map((group) => group.map((item) => item.label));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveReferenceActions", () => {
  it("puts bb's Open and Copy first and sorts plugin items by group, then order", () => {
    const groups = resolveReferenceActions({
      slots: [
        ...CORE_REFERENCE_ACTION_SLOTS,
        slot("p", {
          id: "late",
          title: "Late",
          item: () => ({ label: "Ungrouped", run() {} }),
        }),
        slot("p", {
          id: "pin",
          title: "Pin",
          group: "3_save",
          order: 20,
          item: () => ({ label: "Pin", run() {} }),
        }),
        slot("p", {
          id: "add",
          title: "Add",
          group: "3_save",
          order: 10,
          item: () => ({ label: "Add", run() {} }),
        }),
        slot("q", {
          id: "copyMarkdown",
          title: "Copy as Markdown",
          group: "2_copy",
          item: () => ({ label: "Copy as Markdown", run() {} }),
        }),
      ],
      target: urlTarget,
      actionContext,
    });
    expect(labels(groups)).toEqual([
      ["Open link"],
      ["Copy link", "Copy as Markdown"],
      ["Add", "Pin"],
      ["Ungrouped"],
    ]);
  });

  it("keeps registration order for items with the same group and order", () => {
    const groups = resolveReferenceActions({
      slots: [
        slot("a", {
          id: "x",
          title: "X",
          item: () => ({ label: "A", run() {} }),
        }),
        slot("b", {
          id: "x",
          title: "X",
          item: () => ({ label: "B", run() {} }),
        }),
      ],
      target: urlTarget,
      actionContext,
    });
    expect(labels(groups)).toEqual([["A", "B"]]);
    expect(groups[0]?.map((item) => item.key)).toEqual(["a:x", "b:x"]);
  });

  it("leaves out bb's link items on files and items that return null", () => {
    const groups = resolveReferenceActions({
      slots: [
        ...CORE_REFERENCE_ACTION_SLOTS,
        slot("p", {
          id: "urls",
          title: "URLs only",
          item: ({ reference }) =>
            reference.kind === "url" ? { label: "URL only", run() {} } : null,
        }),
        slot("p", {
          id: "files",
          title: "Files",
          icon: "Pin",
          item: ({ reference }) => ({
            label: `Save ${reference.kind}`,
            run() {},
          }),
        }),
      ],
      target: fileTarget,
      actionContext,
    });
    expect(labels(groups)).toEqual([["Save file"]]);
    expect(groups[0]?.[0]?.icon).toBe("Pin");
  });

  it("hides an item that throws or returns a malformed action, keeps the rest, and logs once per registration", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const throwing = slot("p", {
      id: "boom",
      title: "Boom",
      item: () => {
        throw new Error("boom");
      },
    });
    const malformed = slot("p", {
      id: "bad",
      title: "Bad",
      item: () => ({ label: "" }) as never,
    });
    const healthy = slot("p", {
      id: "ok",
      title: "OK",
      item: () => ({ label: "OK", run() {} }),
    });
    const resolve = () =>
      resolveReferenceActions({
        slots: [throwing, malformed, healthy],
        target: urlTarget,
        actionContext,
      });
    expect(labels(resolve())).toEqual([["OK"]]);
    expect(labels(resolve())).toEqual([["OK"]]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toContain('referenceAction "boom"');
  });

  it("contains a run that throws or rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const groups = resolveReferenceActions({
      slots: [
        slot("p", {
          id: "sync",
          title: "Sync",
          item: () => ({
            label: "Sync",
            run() {
              throw new Error("sync");
            },
          }),
        }),
        slot("p", {
          id: "async",
          title: "Async",
          item: () => ({
            label: "Async",
            run: () => Promise.reject(new Error("async")),
          }),
        }),
      ],
      target: urlTarget,
      actionContext,
    });
    for (const item of groups.flat()) expect(() => item.run()).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  });

  it("passes the reference, surface, thread, message and plugin context to the item", () => {
    const run = vi.fn();
    const context = {
      marker: "ctx",
    } as unknown as ExperimentalPluginActionContext;
    const item = vi.fn(() => ({ label: "Go", disabled: true, run }));
    const groups = resolveReferenceActions({
      slots: [slot("p", { id: "go", title: "Go", item })],
      target: urlTarget,
      actionContext: (pluginId) => {
        expect(pluginId).toBe("p");
        return context;
      },
    });
    expect(item).toHaveBeenCalledWith({ marker: "ctx", ...urlTarget });
    const action = groups[0]?.[0];
    expect(action?.disabled).toBe(true);
    action?.run();
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("toExperimentalReference", () => {
  it("converts bb's line range to one-based start and end lines, and omits a missing one", () => {
    expect(
      toExperimentalReference({
        hostId: "host_1",
        path: "/r/a.ts",
        lineRange: { startLineNumber: 3, endLineNumber: 7 },
      }),
    ).toEqual({
      kind: "file",
      hostId: "host_1",
      path: "/r/a.ts",
      lineRange: { startLine: 3, endLine: 7 },
    });
    expect(
      toExperimentalReference({
        hostId: "host_1",
        path: "/r/a.ts",
        lineRange: null,
      }),
    ).toEqual({ kind: "file", hostId: "host_1", path: "/r/a.ts" });
  });
});
