// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { pluginLayoutScope, threadHeaderHeights } from "@/lib/plugin-layout";
import { PluginThreadHeaderRows } from "./PluginThreadHeaderRows";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "@/lib/plugin-app-definition";
import * as resize from "@bb/shared-ui/lib/shared-resize-observer";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPluginFrontendBootStateForTest();
  threadHeaderHeights.clear();
});

it("reserves only the current thread's rows and releases stale space after boot", () => {
  const key = threadHeaderHeights.key("crew", ...pluginLayoutScope());
  threadHeaderHeights.write(key, 32);
  const rows = (threadId: string) => (
    <PluginThreadHeaderRows
      threadId={threadId}
      projectId="project"
      environmentId={null}
    />
  );
  const { container, rerender } = render(rows("other"));
  expect(container.childElementCount).toBe(0);
  rerender(rows("crew"));
  expect(
    container.querySelector<HTMLElement>("[data-thread-header-rows]")?.style
      .minHeight,
  ).toBe("32px");
  act(markPluginFrontendsSettled);
  expect(container.childElementCount).toBe(0);
  expect(threadHeaderHeights.read(key)).toBeNull();
});

function pendingRow(dual = false) {
  vi.useFakeTimers();
  const key = threadHeaderHeights.key("crew", ...pluginLayoutScope());
  threadHeaderHeights.write(key, dual ? 64 : 32);
  setPluginSlotRegistrations(
    "rows",
    collectPluginAppRegistrations(
      definePluginApp((app) => {
        if (dual)
          app.slots.experimental_threadHeaderRow({
            id: "immediate",
            component: () => <div style={{ height: 32 }}>Immediate</div>,
          });
        app.slots.experimental_threadHeaderRow({
          id: "crew",
          component: () => null,
        });
      }),
    ),
  );
  const observe = vi
    .spyOn(resize, "observeSharedResize")
    .mockReturnValue(() => {});
  const { container } = render(
    <PluginThreadHeaderRows
      threadId="crew"
      projectId="project"
      environmentId={null}
    />,
  );
  act(markPluginFrontendsSettled);
  const measure = (height: number, width = 960) =>
    act(() => {
      observe.mock.calls.at(-1)![1].write(new DOMRect(0, 0, width, height));
    });
  measure(0);
  return {
    key,
    measure,
    row: container.querySelector<HTMLElement>("[data-thread-header-rows]")!,
  };
}

it("keeps the reservation across a delayed first render and ignores width-only resizes", () => {
  const { key, measure, row } = pendingRow();
  act(() => vi.advanceTimersByTime(30_000));
  expect(row.style.minHeight).toBe("32px");
  expect(threadHeaderHeights.read(key)).toBe(32);
  const write = vi.spyOn(Storage.prototype, "setItem");
  const scan = vi.spyOn(Storage.prototype, "key");
  for (let i = 0; i < 10; i++) measure(32, 960 - i);
  expect(row.style.minHeight).toBe("");
  expect(write).not.toHaveBeenCalled();
  expect(scan).not.toHaveBeenCalled();
  measure(48);
  expect(scan).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(50_000));
  expect(threadHeaderHeights.read(key)).toBe(48);
});

it("releases a reservation if registered rows stay empty", () => {
  const { key, row } = pendingRow();
  act(() => vi.advanceTimersByTime(50_000));
  expect(row.style.minHeight).toBe("");
  expect(threadHeaderHeights.read(key)).toBeNull();
});

it("keeps both rows reserved when only the first row has rendered", () => {
  const { key, measure, row } = pendingRow(true);
  measure(32);
  act(() => vi.advanceTimersByTime(40_000));
  expect(row.style.minHeight).toBe("64px");
  expect(threadHeaderHeights.read(key)).toBe(64);
  measure(64);
  act(() => vi.advanceTimersByTime(6_000));
  expect(row.style.minHeight).toBe("");
  expect(threadHeaderHeights.read(key)).toBe(64);
});

it("keeps the latest partial measurement if the second row stays absent", () => {
  const { key, measure, row } = pendingRow(true);
  measure(32);
  act(() => vi.advanceTimersByTime(50_000));
  expect(row.style.minHeight).toBe("");
  expect(threadHeaderHeights.read(key)).toBe(32);
});
