// @vitest-environment jsdom
import { sdk } from "@bb/app-kit/sdk";
import { appQueryClient } from "./lib/app-query-client";
import {
  environmentProvidersQueryOptions,
  useSystemEnvironmentProviders,
} from "./hooks/queries/environment-provider-queries";
import {
  machineProvidersQueryOptions,
  useSystemMachineProviders,
} from "./hooks/queries/machine-provider-queries";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { whenCriticalLoadsSettled } from "./lib/split-prefetch";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { AppRoutes } from "./App";
import { settleLazyModules } from "./test/lazy-modules";
import {
  LazyMarkdownHtml,
  markdownHtmlSupport,
} from "./components/ui/lazy-markdown-html";

const downloads = await vi.hoisted(async () => {
  const { createDeferredPromise } = await import("@bb/test-helpers");
  return {
    workspace: createDeferredPromise<void>(),
    compose: vi.fn(),
    thread: vi.fn(),
  };
});

vi.mock("./components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./views/SplitWorkspaceRoute", async () => {
  await downloads.workspace.promise;
  return { default: () => <p>Workspace ready</p> };
});
vi.mock("./views/RootComposeView", () => {
  downloads.compose();
  return { RootComposeView: () => <p>Compose ready</p> };
});
vi.mock("./views/thread-detail/ThreadDetailView", () => {
  downloads.thread();
  return { ThreadDetailView: () => <p>Thread ready</p> };
});

afterAll(() => whenCriticalLoadsSettled());
afterEach(() => {
  cleanup();
  appQueryClient.clear();
  vi.restoreAllMocks();
});

it("starts destination code, with the html renderer for threads, before the workspace settles and keeps thread code off new-thread startup", async () => {
  const environments = vi
    .spyOn(sdk.environments, "listProviders")
    .mockResolvedValue([]);
  const machines = vi
    .spyOn(sdk.hosts, "experimental_listProviders")
    .mockResolvedValue([]);
  function Navigation() {
    const navigate = useNavigate();
    return (
      <>
        <button onClick={() => void navigate("/threads/thr_example")}>
          Open personal thread
        </button>
        <button
          onClick={() =>
            void navigate("/projects/proj_example/threads/thr_other")
          }
        >
          Open project thread
        </button>
      </>
    );
  }
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Navigation />
      <AppRoutes />
    </MemoryRouter>,
  );
  await vi.waitFor(() => expect(downloads.compose).toHaveBeenCalledTimes(1));
  expect(downloads.thread).not.toHaveBeenCalled();
  expect(LazyMarkdownHtml.isLoaded()).toBe(false);
  await vi.waitFor(() => expect(environments).toHaveBeenCalledTimes(1));
  expect(machines).toHaveBeenCalledTimes(1);
  await appQueryClient.ensureQueryData(environmentProvidersQueryOptions({}));
  await appQueryClient.ensureQueryData(machineProvidersQueryOptions());
  renderHook(
    () => {
      useSystemEnvironmentProviders();
      useSystemMachineProviders();
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={appQueryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  expect(environments).toHaveBeenCalledTimes(1);
  expect(environments).toHaveBeenCalledWith({});
  expect(machines).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Open personal thread" }));
  await vi.waitFor(() => expect(downloads.thread).toHaveBeenCalledTimes(1));
  await settleLazyModules();
  expect(LazyMarkdownHtml.isLoaded()).toBe(true);
  expect(markdownHtmlSupport()).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open project thread" }));
  expect(downloads.thread).toHaveBeenCalledTimes(1);
  await act(async () => {
    downloads.workspace.resolve();
  });
});
