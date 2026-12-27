// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { HostScopedFilePreviewTabContent } from "./ThreadSecondaryPanelTabContent";

vi.mock("@bb/app-kit/sdk", () => ({ sdk: {} }));

vi.mock("@/hooks/useLocalFileLinkOpener", () => ({
  useLocalFileLinkOpener: () => ({ openLink: () => false }),
  useThreadFileLinkOpener: () => ({ openLink: () => false }),
}));

vi.mock("@/hooks/queries/host-queries", () => {
  const hosts = [
    { id: "host-m4", name: "M4", status: "connected", type: "persistent" },
    { id: "host-m5", name: "M5", status: "connected", type: "persistent" },
  ];
  return {
    selectHosts: (list: unknown[] | undefined) => list ?? [],
    useHosts: () => ({ data: hosts, isLoading: false }),
  };
});

vi.mock("./TerminalHostSelector", () => ({
  TerminalHostSelector: ({
    onChange,
    selectedHostId,
  }: {
    onChange: (hostId: string) => void;
    selectedHostId: string | null;
  }) => (
    <button type="button" onClick={() => onChange("host-m5")}>
      machine:{selectedHostId}
    </button>
  ),
}));

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");
  return {
    File: () => null,
    VirtualizerContext: React.createContext(undefined),
    useWorkerPool: () => null,
  };
});

const fetchMock = vi.fn(
  async () =>
    new Response(JSON.stringify({ error: "not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    }),
);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("HostScopedFilePreviewTabContent machine switching", () => {
  it("names the machine a missing file was looked for on and switches machine", async () => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const onSwitchHost = vi.fn();
    render(
      <Wrapper>
        <HostScopedFilePreviewTabContent
          activePath="/Users/me/report.md"
          hostId="host-m4"
          isPanelOpen
          lineRange={null}
          onSwitchHost={onSwitchHost}
        />
      </Wrapper>,
    );

    expect(
      await screen.findByText("Not found on M4. Pick another machine above."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "machine:host-m4" }));
    expect(onSwitchHost).toHaveBeenCalledWith("host-m5");
  });

  it("shows no machine picker where switching is not offered", async () => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    render(
      <Wrapper>
        <HostScopedFilePreviewTabContent
          activePath="/Users/me/report.md"
          hostId="host-m4"
          isPanelOpen
          lineRange={null}
        />
      </Wrapper>,
    );

    expect(await screen.findByText("File not found.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^machine:/u })).toBeNull();
  });
});
