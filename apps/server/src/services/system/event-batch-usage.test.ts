import { afterEach, expect, it, vi } from "vitest";
import { createEventBatchCounter } from "./event-batch-usage.js";

afterEach(() => vi.useRealTimers());

it("reports one total per window, and nothing while the switch is off", () => {
  vi.useFakeTimers();
  let enabled = true;
  const logger = { info: vi.fn() };
  const telemetry = { capture: vi.fn() };
  const count = createEventBatchCounter({
    logger,
    telemetry,
    isEnabled: () => enabled,
  });
  count("socket_batches");
  count("socket_batches");
  count("http_retries");
  vi.advanceTimersByTime(10 * 60_000);
  const properties = { socket_batches: 2, http_retries: 1 };
  expect(telemetry.capture.mock.calls).toEqual([
    [{ name: "connect_event_socket_usage", properties }],
  ]);
  expect(logger.info).toHaveBeenCalledWith(properties, expect.any(String));
  enabled = false;
  count("http_batches");
  vi.advanceTimersByTime(10 * 60_000);
  enabled = true;
  count("http_batches");
  vi.advanceTimersByTime(10 * 60_000);
  expect(telemetry.capture).toHaveBeenCalledTimes(2);
  expect(telemetry.capture).toHaveBeenLastCalledWith({
    name: "connect_event_socket_usage",
    properties: { http_batches: 1 },
  });
});
