// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderAlone,
  screen,
} from "@testing-library/react";
import type { ThreadQueuedMessage } from "@bb/domain";
import { makeThreadQueuedMessage } from "@bb/test-helpers/domain-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  LazyQueuedMessagesList,
  QueuedMessagesPendingCard,
} from "./LazyQueuedMessagesList";
import { settleLazyModules } from "@/test/lazy-modules";

const render = (ui: ReactElement) =>
  renderAlone(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    ),
  });

const mocks = vi.hoisted(() => ({ imported: vi.fn() }));

vi.mock("./QueuedMessagesList", (importOriginal) => {
  mocks.imported();
  return importOriginal();
});

afterEach(() => {
  cleanup();
});

const noop = () => {};
const noopAsync = async () => {};

function Queue({
  queuedMessages,
  initiallyExpanded = false,
}: {
  queuedMessages: readonly ThreadQueuedMessage[];
  initiallyExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  return (
    <LazyQueuedMessagesList
      attachedToComposer
      queuedMessages={queuedMessages}
      sendAction="send-now"
      threadStatus="active"
      sendDisabled={false}
      actionDisabled={false}
      processingMessageId={null}
      processingAction={null}
      onSend={noop}
      onReorder={noop}
      onSetGroupBoundary={noop}
      onEdit={noop}
      onChangeSendTime={noopAsync}
      onDelete={noop}
      expanded={expanded}
      onExpandedChange={setExpanded}
    />
  );
}

it("downloads the queue only for queued work, warming it from the pending summary without mounting it", async () => {
  const view = render(<Queue queuedMessages={[]} />);
  await act(async () => {});
  expect(view.container.innerHTML).toBe("");
  expect(mocks.imported).not.toHaveBeenCalled();

  view.rerender(<QueuedMessagesPendingCard queuedMessageCount={2} />);
  await vi.waitFor(() => expect(mocks.imported).toHaveBeenCalledOnce());
  view.rerender(
    <Queue
      initiallyExpanded
      queuedMessages={[
        makeThreadQueuedMessage({
          id: "q_1",
          content: [
            { type: "text", text: "Please check the follow-up", mentions: [] },
          ],
        }),
      ]}
    />,
  );
  screen.getByText("Please check the follow-up");
  expect(
    screen.queryByRole("button", { name: "Send queued message 1 now" }),
  ).toBeNull();
  view.rerender(<QueuedMessagesPendingCard queuedMessageCount={2} />);
  await settleLazyModules();
  expect(mocks.imported).toHaveBeenCalledOnce();
  screen.getByRole("status", { name: "Loading queued messages" });
  expect(
    screen.queryByRole("button", { name: "Send queued message 1 now" }),
  ).toBeNull();

  view.rerender(
    <Queue
      queuedMessages={[
        makeThreadQueuedMessage({ id: "q_1" }),
        makeThreadQueuedMessage({ id: "q_2" }),
      ]}
    />,
  );
  expect(
    screen.queryByRole("status", { name: "Loading queued messages" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Toggle queued messages" }),
  );
  screen.getByRole("button", { name: "Send queued message 1 now" });
  screen.getByRole("button", { name: "Reorder queued message 2" });
});
