import { PLUGIN_INTERACTION_MAX_TITLE_LENGTH } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, expect, it, vi } from "vitest";
import type {
  InteractionUiRequest,
  PiExtensionUiResponseFields,
} from "../extension-ui-contract.js";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import {
  EXTENSION_STATUS_FLUSH_INTERVAL_MS,
  createExtensionUiCoordinator,
} from "./extension-ui.js";

function forward(title: string, extra: { timeout?: number } = {}) {
  const sent: InteractionUiRequest[] = [];
  const responses: PiExtensionUiResponseFields[] = [];
  const cancelled: string[] = [];
  const scope = {};
  const coordinator = createExtensionUiCoordinator({
    sendInteractionRequest: (request) => sent.push(request),
    sendThreadDeltas: () => {},
    sendRequestCancelled: (requestId) => cancelled.push(requestId),
  });
  coordinator.handle({
    scope,
    request: {
      id: "ui-1",
      method: "select",
      title,
      options: ["Allow", "Deny"],
      ...extra,
    },
    threadId: "thr_ui",
    providerThreadId: "pi_ui",
    respond: (_id, fields) => responses.push(fields),
  });
  return { cancelled, coordinator, scope, sent, responses };
}

afterEach(() => {
  vi.useRealTimers();
});

it.each([160, 161, 200, 201, 4096])(
  "forwards a %i-character title within core's limit and keeps the full title for the card (#4264)",
  (length) => {
    const title = "x".repeat(length);
    const { sent, responses } = forward(title);

    expect(responses).toEqual([]);
    expect(sent).toHaveLength(1);
    const payload = sent[0]!.params.payload;
    expect(payload.title.length).toBeLessThanOrEqual(
      PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
    );
    if (length <= PLUGIN_INTERACTION_MAX_TITLE_LENGTH) {
      expect(payload.title).toBe(title);
      expect(payload.data.fullTitle).toBeUndefined();
    } else {
      expect(payload.title).toBe(`${"x".repeat(159)}…`);
      expect(payload.data.fullTitle).toBe(title);
    }
  },
);

it("withdraws the card when Pi's dialog timeout elapses", () => {
  vi.useFakeTimers();
  const { cancelled, coordinator, sent, responses } = forward("Continue?", {
    timeout: 5_000,
  });
  const interactionId = sent[0]!.id;

  vi.advanceTimersByTime(4_999);
  expect(cancelled).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(cancelled).toEqual([interactionId]);
  expect(responses).toEqual([]);
  expect(
    coordinator.handleRuntimeResponse({
      id: interactionId,
      result: { kind: "request_answer", value: "Allow" },
    }),
  ).toBe(false);
});

it("keeps an answered card from being withdrawn by its timeout", () => {
  vi.useFakeTimers();
  const { cancelled, coordinator, sent, responses } = forward("Continue?", {
    timeout: 5_000,
  });

  expect(
    coordinator.handleRuntimeResponse({
      id: sent[0]!.id,
      result: { kind: "request_answer", value: "Allow" },
    }),
  ).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(cancelled).toEqual([]);
  expect(responses).toEqual([{ value: "Allow" }]);
});

it("withdraws the card when the Pi session closes", () => {
  const { cancelled, coordinator, scope, sent, responses } =
    forward("Continue?");

  coordinator.closeScope(scope);

  expect(cancelled).toEqual([sent[0]!.id]);
  expect(responses).toEqual([{ cancelled: true }]);
});

function statusCoordinator() {
  const published: unknown[] = [];
  const coordinator = createExtensionUiCoordinator({
    sendInteractionRequest: () => {},
    sendThreadDeltas: (threadId, deltas: ThreadDelta[]) => {
      for (const delta of deltas) {
        expect(threadId).toBe("thr_status");
        expect(delta).toMatchObject({
          kind: "extension.state",
          extensionKind: "provider-pi/extension-status",
        });
        if (delta.kind === "extension.state") published.push(delta.payload);
      }
    },
    sendRequestCancelled: () => {},
  });
  const setStatus = (
    scope: object,
    statusKey: string,
    statusText?: string,
  ) =>
    coordinator.handle({
      scope,
      request: {
        type: "extension_ui_request",
        id: `status-${statusKey}`,
        method: "setStatus",
        statusKey,
        ...(statusText === undefined ? {} : { statusText }),
      },
      threadId: "thr_status",
      providerThreadId: "pi_status",
      respond: () => {
        throw new Error("setStatus must not be answered");
      },
    });
  return { coordinator, published, setStatus };
}

it("publishes one sorted snapshot for a burst of statuses and clears a key on undefined text", () => {
  vi.useFakeTimers();
  const { published, setStatus } = statusCoordinator();
  const scope = {};

  setStatus(scope, "pkgs", "16 pkgs");
  setStatus(scope, "lsp", "LSP Active: typescript");
  setStatus(scope, "timer", "1 hour");
  vi.advanceTimersByTime(0);
  expect(published).toEqual([
    {
      statuses: [
        { key: "lsp", text: "LSP Active: typescript" },
        { key: "pkgs", text: "16 pkgs" },
        { key: "timer", text: "1 hour" },
      ],
    },
  ]);

  setStatus(scope, "timer");
  vi.advanceTimersByTime(EXTENSION_STATUS_FLUSH_INTERVAL_MS);
  expect(published.at(-1)).toEqual({
    statuses: [
      { key: "lsp", text: "LSP Active: typescript" },
      { key: "pkgs", text: "16 pkgs" },
    ],
  });
});

it("publishes a ticking status at most once per interval and skips unchanged snapshots", () => {
  vi.useFakeTimers();
  const { published, setStatus } = statusCoordinator();
  const scope = {};

  setStatus(scope, "timer", "1s");
  vi.advanceTimersByTime(0);
  for (let second = 2; second <= 5; second += 1) {
    setStatus(scope, "timer", `${second}s`);
    vi.advanceTimersByTime(1_000);
  }
  expect(published).toEqual([
    { statuses: [{ key: "timer", text: "1s" }] },
    { statuses: [{ key: "timer", text: "4s" }] },
  ]);

  setStatus(scope, "timer", "6s");
  setStatus(scope, "timer", "4s");
  vi.advanceTimersByTime(EXTENSION_STATUS_FLUSH_INTERVAL_MS);
  setStatus(scope, "timer", "4s");
  vi.advanceTimersByTime(EXTENSION_STATUS_FLUSH_INTERVAL_MS);
  expect(published).toHaveLength(2);
});

it("strips terminal escapes and control characters and ignores blank or malformed statuses", () => {
  vi.useFakeTimers();
  const { coordinator, published, setStatus } = statusCoordinator();
  const scope = {};

  setStatus(scope, "lsp", "\u001b[32mLSP\u001b[0m\nActive\t ok ");
  setStatus(scope, "blank", " \u001b[0m ");
  coordinator.handle({
    scope,
    request: { method: "setStatus", statusKey: 7, statusText: "bad" },
    threadId: "thr_status",
    providerThreadId: "pi_status",
    respond: () => {},
  });
  vi.advanceTimersByTime(0);

  expect(published).toEqual([
    { statuses: [{ key: "lsp", text: "LSP Active ok" }] },
  ]);
});

it("flushes a pending status when the session closes and starts the next session's snapshot fresh", () => {
  vi.useFakeTimers();
  const { coordinator, published, setStatus } = statusCoordinator();
  const first = {};

  setStatus(first, "lsp", "LSP Active");
  setStatus(first, "old", "Only in the first session");
  vi.advanceTimersByTime(0);
  setStatus(first, "lsp", "LSP Stopped");
  coordinator.closeScope(first);
  expect(published.at(-1)).toEqual({
    statuses: [
      { key: "lsp", text: "LSP Stopped" },
      { key: "old", text: "Only in the first session" },
    ],
  });

  vi.advanceTimersByTime(EXTENSION_STATUS_FLUSH_INTERVAL_MS);
  expect(published).toHaveLength(2);

  const second = {};
  setStatus(second, "lsp", "LSP Active");
  vi.advanceTimersByTime(0);
  expect(published.at(-1)).toEqual({
    statuses: [{ key: "lsp", text: "LSP Active" }],
  });
});
