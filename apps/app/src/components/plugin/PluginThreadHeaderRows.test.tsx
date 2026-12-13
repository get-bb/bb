// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { pluginLayoutScope, threadHeaderHeights } from "@/lib/plugin-layout";
import { PluginThreadHeaderRows } from "./PluginThreadHeaderRows";

afterEach(() => {
  cleanup();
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
