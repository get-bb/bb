// @vitest-environment jsdom

import { globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { Provider } from "jotai";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { getPluginAppContext } from "@/lib/plugin-slots";
import { afterEach, expect, it, vi } from "vitest";
import "../../../.ladle/plugin-runtime";

const { InboxReadStatus } = await import("./PluginThreadList.stories");

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps every Ladle story on the plugin runtime Ladle installs", () => {
  const stories = globSync(
    ["apps/app/{src,.ladle}/**/*.stories.tsx", "plugins/**/*.stories.tsx"],
    { cwd: repoRoot, exclude: (path) => path.includes("node_modules") },
  );
  expect(stories.length).toBeGreaterThan(0);
  const offenders = stories.filter((story) =>
    readFileSync(join(repoRoot, story), "utf8").includes(
      "@get-bb/plugin-sdk/testing/app",
    ),
  );
  expect(offenders).toEqual([]);
});

it("mounts the real sidebar with its layout service and drops the story context", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <RouteNavigationProvider>
          <Provider>
            <TooltipProvider>
              <InboxReadStatus />
            </TooltipProvider>
          </Provider>
        </RouteNavigationProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const read = await view.findByText("Fix flaky composer test");
  const unread = view.getByText("Release notes draft");
  expect(
    unread.compareDocumentPosition(read) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(getPluginAppContext("thread-list")).toBeDefined();
  view.unmount();
  expect(getPluginAppContext("thread-list")).toBeUndefined();
});
