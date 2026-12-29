// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultAppSettings, type MutedMcpSignIn } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import { systemRow } from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

const mocks = vi.hoisted(() => ({
  isMember: false,
  muted: [] as MutedMcpSignIn[],
  mutate: vi.fn(),
}));

vi.mock("@/hooks/queries/system-queries", async (original) => ({
  ...(await original<object>()),
  useSystemConfig: () => ({
    data: {
      generalSettings: { ...defaultAppSettings, mutedMcpSignIns: mocks.muted },
    },
  }),
}));
vi.mock("@/hooks/queries/thread-queries", async (original) => ({
  ...(await original<object>()),
  useThread: () => ({ data: { providerId: "codex" } }),
}));
vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateGeneralSettings: () => ({ mutate: mocks.mutate }),
}));
vi.mock("@/lib/membership", () => ({ useIsMember: () => mocks.isMember }));

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadTimelineRows
          timelineRows={[
            {
              ...systemRow({
                operationKind: "warning",
                title: 'MCP server "linear" needs you to sign in again',
              }),
              mcpSignIn: { server: "linear" },
            } as TimelineRow,
            systemRow({
              id: "other",
              operationKind: "warning",
              title: "Other",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", undefined);
  mocks.isMember = false;
  mocks.muted = [];
  mocks.mutate.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("mutes the server for the thread's provider and keeps the other muted servers", () => {
  mocks.muted = [{ providerId: "claude-code", server: "linear" }];
  show();
  fireEvent.click(
    screen.getByRole("button", { name: "Don't remind me again" }),
  );
  expect(mocks.mutate).toHaveBeenCalledWith({
    mutedMcpSignIns: [
      { providerId: "claude-code", server: "linear" },
      { providerId: "codex", server: "linear" },
    ],
  });
});

it("says where to undo it once the server is muted", () => {
  mocks.muted = [{ providerId: "codex", server: "linear" }];
  show();
  expect(
    screen.queryByRole("button", { name: "Don't remind me again" }),
  ).toBeNull();
  expect(screen.getByText(/Undo in Settings → Providers/u)).toBeTruthy();
});

it("offers nothing to a member, who cannot change these settings", () => {
  mocks.isMember = true;
  show();
  expect(
    screen.queryByRole("button", { name: "Don't remind me again" }),
  ).toBeNull();
});
