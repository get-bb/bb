import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changedMessageLenientSchema,
  pluginSignalLenientSchema,
  pongMessageLenientSchema,
  threadOpenSignalLenientSchema,
  threadPaneActionSignalLenientSchema,
  threadTimelineSignalLenientSchema,
} from "@bb/server-contract";
import { WebSocketManager } from "./ws";

const schemas = {
  changed: changedMessageLenientSchema,
  "plugin-signal": pluginSignalLenientSchema,
  pong: pongMessageLenientSchema,
  "thread-open": threadOpenSignalLenientSchema,
  "thread-pane-action": threadPaneActionSignalLenientSchema,
  "thread-timeline": threadTimelineSignalLenientSchema,
};

describe("WebSocketManager incoming validation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { type: "pong" },
    {
      type: "changed",
      entity: "thread",
      id: "thr_validation",
      changes: ["events-appended"],
    },
    {
      type: "plugin-signal",
      pluginId: "validation",
      channel: "updates",
      payload: { ready: true },
    },
    {
      type: "thread-open",
      projectId: "proj_validation",
      threadId: "thr_validation",
      split: "right",
      file: null,
    },
    {
      type: "thread-pane-action",
      projectId: "proj_validation",
      threadId: "thr_validation",
      action: "restore",
    },
    {
      type: "thread-timeline",
      target: {
        kind: "thread-timeline",
        threadId: "thr_validation",
        segmentLimit: null,
        deferContent: true,
      },
      timeline: null,
    },
  ])("validates $type without probing unrelated message kinds", (message) => {
    const validations = Object.entries(schemas).map(([type, schema]) => ({
      type,
      parse: vi.spyOn(schema, "safeParse"),
    }));
    const manager = new WebSocketManager();
    const deliveries = {
      changed: vi.fn(),
      "plugin-signal": vi.fn(),
      "thread-open": vi.fn(),
      "thread-pane-action": vi.fn(),
      "thread-timeline": vi.fn(),
    };
    manager.onChanged(deliveries.changed);
    manager.onPluginSignal(deliveries["plugin-signal"]);
    manager.onThreadOpen(deliveries["thread-open"]);
    manager.onThreadPaneAction(deliveries["thread-pane-action"]);
    manager.onThreadTimeline(deliveries["thread-timeline"]);

    manager.handleIncomingMessage(JSON.stringify(message));

    for (const [type, delivered] of Object.entries(deliveries)) {
      expect(delivered.mock.calls).toEqual(
        message.type === type ? [[message]] : [],
      );
    }
    for (const validation of validations) {
      expect(validation.parse).toHaveBeenCalledTimes(
        validation.type === message.type ? 1 : 0,
      );
    }
  });

  it.each([
    { type: "plugin-signal", field: "channel" },
    { type: "thread-open", field: "projectId" },
    { type: "thread-pane-action", field: "action" },
    { type: "thread-timeline", field: "target" },
    { type: "changed", field: "entity" },
  ])("reports the invalid $field for $type", ({ type, field }) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    new WebSocketManager().handleIncomingMessage(JSON.stringify({ type }));

    expect(errors).toHaveBeenCalledExactlyOnceWith(
      "Ignored invalid realtime message",
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: [field] }),
        ]),
      }),
    );
  });

  it.each(
    [null, false, 42, "frame", [], {}, { type: 7 }, { type: "future" }].map(
      (message) => ({ message }),
    ),
  )("reports unrecognized JSON directly: $message", ({ message }) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    new WebSocketManager().handleIncomingMessage(JSON.stringify(message));

    expect(errors).toHaveBeenCalledExactlyOnceWith(
      "Ignored invalid realtime message",
      message,
    );
  });
});
