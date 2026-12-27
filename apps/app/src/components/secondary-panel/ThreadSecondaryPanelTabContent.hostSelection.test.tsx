// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TextFilePreview } from "@bb/client-core";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { HostScopedFilePreviewTabContent } from "./ThreadSecondaryPanelTabContent";

vi.mock("@bb/app-kit/sdk", () => ({ sdk: {} }));

vi.mock("@/hooks/useLocalFileLinkOpener", () => ({
  useLocalFileLinkOpener: () => ({ openLink: () => false }),
  useThreadFileLinkOpener: () => ({ openLink: () => false }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  selectHosts: (list: unknown[] | undefined) => list ?? [],
  useHosts: () => ({
    data: [
      { id: "host-m4", name: "M4", status: "connected", type: "persistent" },
    ],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/host-file-preview-query", () => ({
  useHostFilePreview: (_hostId: string, path: string) => ({
    data: {
      kind: "text",
      content: "Selectable host notes",
      mimeType: "text/markdown",
      name: "notes.md",
      path,
      url: "/api/v1/hosts/host-m4/files/Users/me/notes.md",
    } satisfies TextFilePreview,
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  cleanup();
});

async function selectPreviewText() {
  const text = await screen.findByText("Selectable host notes");
  const range = document.createRange();
  range.selectNodeContents(text);
  const rect = new DOMRect(10, 30, 100, 20);
  Object.defineProperties(range, {
    getBoundingClientRect: { value: () => rect },
    getClientRects: { value: () => ({ length: 1, item: () => rect }) },
  });
  window.getSelection()!.addRange(range);
  fireEvent(document, new Event("selectionchange"));
}

describe("HostScopedFilePreviewTabContent selection", () => {
  it.each([
    ["with a machine picker", { onSwitchHost: vi.fn() }],
    ["without a machine picker", {}],
  ])("adds selected text to chat %s", async (_name, switchProps) => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const onSelectionAddToChat = vi.fn();
    render(
      <Wrapper>
        <HostScopedFilePreviewTabContent
          activePath="/Users/me/notes.md"
          hostId="host-m4"
          isPanelOpen
          lineRange={null}
          onSelectionAddToChat={onSelectionAddToChat}
          {...switchProps}
        />
      </Wrapper>,
    );

    await selectPreviewText();
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));
    expect(onSelectionAddToChat).toHaveBeenCalledWith("Selectable host notes");
  });
});
