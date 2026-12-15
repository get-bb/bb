// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { HostScopedFilePreviewTabContent } from "./ThreadSecondaryPanelTabContent";

vi.mock("@/lib/sdk", () => ({ sdk: {} }));

vi.mock("@/hooks/useLocalFileLinkOpener", () => ({
  useLocalFileLinkOpener: () => ({ openLink: () => false }),
  useThreadFileLinkOpener: () => ({ openLink: () => false }),
}));

vi.mock("@/hooks/queries/host-queries", () => {
  const hosts = [
    { id: "host-m4", name: "M4", status: "connected", type: "persistent" },
    { id: "host-m5", name: "M5", status: "connected", type: "persistent" },
    { id: "host-lab", name: "Lab", status: "disconnected", type: "persistent" },
  ];
  return {
    selectHosts: (list: unknown[] | undefined) => list ?? [],
    useHosts: () => ({ data: hosts, isLoading: false }),
  };
});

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
  it.each([false, true])(
    "switches the machine for a missing file (compact: %s)",
    async (compact) => {
      const { wrapper: Wrapper } = createQueryClientTestHarness();
      const onSwitchHost = vi.fn();
      render(
        <Wrapper>
          <CompactViewportOverrideProvider isCompactViewport={compact}>
            <HostScopedFilePreviewTabContent
              activePath="/Users/me/report.md"
              hostId="host-m4"
              isPanelOpen
              lineRange={null}
              onSwitchHost={onSwitchHost}
            />
          </CompactViewportOverrideProvider>
        </Wrapper>,
      );

      expect(
        await screen.findByText("Not found on M4. Pick another machine above."),
      ).toBeTruthy();
      if (compact) {
        expect(screen.queryByRole("button", { name: "Machine" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "File actions" }));
        expect(
          await screen.findByRole("menuitemradio", {
            name: "M4",
            checked: true,
          }),
        ).toBeTruthy();
        const offline = screen.getByRole("menuitemradio", {
          name: /Lab\s*Offline/u,
        });
        expect(offline.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(offline);
        expect(onSwitchHost).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("menuitemradio", { name: "M5" }));
      } else {
        fireEvent.keyDown(screen.getByRole("button", { name: "Machine" }), {
          key: "Enter",
        });
        fireEvent.click(await screen.findByRole("menuitem", { name: "M5" }));
      }
      expect(onSwitchHost).toHaveBeenCalledWith("host-m5");
    },
  );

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
    expect(screen.queryByRole("button", { name: "Machine" })).toBeNull();
  });
});
