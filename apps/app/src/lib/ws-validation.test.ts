import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketManager } from "./ws";

describe("WebSocketManager incoming validation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
