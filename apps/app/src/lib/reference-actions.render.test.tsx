// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://127.0.0.1:19425/"}

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalReferenceActionItemInput } from "@get-bb/plugin-sdk";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import { MarkdownPreview } from "@/components/ui/markdown-preview";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  ChatLinkReferenceActions,
  ReferenceActionsProvider,
} from "./reference-actions";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "./plugin-slots";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

function registerRecorder() {
  const seen: Omit<
    ExperimentalReferenceActionItemInput,
    "sdk" | "navigate" | "panel" | "composer" | "threadRequests"
  >[] = [];
  const run = vi.fn();
  setPluginSlotRegistrations(
    "recorder",
    makePluginRegistrationSet({
      referenceActions: [
        {
          id: "keep",
          title: "Keep",
          group: "3_save",
          item: ({ reference, surface, threadId, messageId, label }) => {
            seen.push({ reference, surface, threadId, messageId, label });
            return { label: `Keep ${reference.kind}`, run };
          },
        },
      ],
    }),
  );
  return { run, seen };
}

const DEFAULT_CONTENT =
  "Read [the docs](https://a.dev/guide) and [notes](/Users/me/notes.md#L3-L5).";

function renderChat(
  messageId: string | null,
  {
    content = DEFAULT_CONTENT,
    openUrl = () => true,
  }: { content?: string; openUrl?: (intent: { url: string }) => boolean } = {},
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PluginActionContextProvider>
          <AppNavigationHostProvider capabilities={{ openUrl }}>
            <ThreadTimelineNavigationProvider
              environmentId={null}
              hostId={null}
              onOpenLocalFileLink={() => true}
              resolveLocalFileReference={(link) => ({
                hostId: "host_primary",
                path: link.path,
                lineRange: link.lineRange,
              })}
              resolveMentionLink={() => null}
              threadId="thr_1"
              workspaceRootPath={undefined}
            >
              <ReferenceActionsProvider threadId="thr_1">
                <ChatLinkReferenceActions messageId={messageId}>
                  <MarkdownPreview
                    content={content}
                    linkRouting={{
                      localFile: {
                        absoluteLinks: { kind: "trusted-host" },
                        hostId: null,
                        onOpenLink: () => true,
                      },
                    }}
                  />
                </ChatLinkReferenceActions>
              </ReferenceActionsProvider>
            </ThreadTimelineNavigationProvider>
          </AppNavigationHostProvider>
        </PluginActionContextProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("chat link reference actions", () => {
  it("asks plugins about a web link beside bb's Open and Copy, and runs the picked item", () => {
    const { run, seen } = registerRecorder();
    renderChat("msg_1");

    fireEvent.contextMenu(screen.getByRole("link", { name: /the docs/ }));

    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["Open link", "Copy link", "Keep url"]);
    expect(seen).toEqual([
      {
        reference: { kind: "url", url: "https://a.dev/guide" },
        surface: "chat-link",
        threadId: "thr_1",
        messageId: "msg_1",
        label: "the docs",
      },
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Keep url" }));
    expect(run).toHaveBeenCalledOnce();
  });

  it("gives a file link the machine the timeline resolves it to", () => {
    const { seen } = registerRecorder();
    renderChat(null);

    fireEvent.contextMenu(screen.getByRole("link", { name: /notes/ }));

    expect(screen.getByRole("menuitem", { name: "Keep file" })).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Copy link" })).toBeNull();
    expect(seen).toEqual([
      {
        reference: {
          kind: "file",
          hostId: "host_primary",
          path: "/Users/me/notes.md",
          lineRange: { startLine: 3, endLine: 5 },
        },
        surface: "chat-link",
        threadId: "thr_1",
        messageId: null,
        label: "notes",
      },
    ]);
  });

  it("gives plugins a localhost link as written while bb opens the rewritten address", () => {
    const { seen } = registerRecorder();
    const openUrl = vi.fn(() => true);
    renderChat("msg_1", {
      content: "Open [the app](http://localhost:5173/app).",
      openUrl,
    });

    const link = screen.getByRole("link", { name: /the app/ });
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:5173/app");
    fireEvent.click(link);
    expect(openUrl).toHaveBeenLastCalledWith({
      url: "http://127.0.0.1:5173/app",
    });
    openUrl.mockClear();
    fireEvent.contextMenu(link);

    expect(seen.map(({ reference }) => reference)).toEqual([
      { kind: "url", url: "http://localhost:5173/app" },
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open link" }));
    expect(openUrl).toHaveBeenCalledWith({
      url: "http://127.0.0.1:5173/app",
    });
  });

  it("keeps links plain outside a thread", () => {
    registerRecorder();
    render(<MarkdownPreview content="[the docs](https://a.dev/guide)" />);

    fireEvent.contextMenu(screen.getByRole("link", { name: /the docs/ }));

    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});
