import { experimental_makeActionContext } from "@get-bb/plugin/bb-only/testing";
import { makePanelController } from "@get-bb/plugin/testing";
import { loadPluginApp } from "@get-bb/plugin/bb-only/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";

const rpc =
  vi.fn<
    (pluginId: string, method: string, input: unknown) => Promise<unknown>
  >();
const app = await loadPluginApp(() => import("./app"), {
  pluginId: "side-chat",
  remote: { signal: new AbortController().signal, call: rpc },
});
const { parsePanelParams } = await import("./app");

afterEach(() => {
  rpc.mockReset();
});

function panelStub() {
  return makePanelController({
    openTab: vi.fn(() => true),
  });
}

const message = {
  id: "msg_1",
  threadId: "thr_src",
  role: "assistant" as const,
  text: "whole message text",
  sourceSeqEnd: 42,
  experimental_messageSeq: 42,
  experimental_settled: true,
  experimental_attachments: [],
  experimental_imageUrls: [],
};

function itemInput(panel: ReturnType<typeof panelStub>) {
  return {
    ...experimental_makeActionContext({ panel }),
    composer: null,
    message,
    requestEdit: null,
    data: undefined,
  };
}

function reply(panel: ReturnType<typeof panelStub>) {
  const action = app.messageActions[0]!.experimental_item!(itemInput(panel));
  return action!.run({ invokedFrom: "button", confirm: () => {} });
}

describe("parsePanelParams", () => {
  it("narrows persisted params and rejects malformed values", () => {
    expect(
      parsePanelParams({
        threadId: "thr_fork",
        sourceThreadId: "thr_src",
        sourceMessageText: "anchor",
        sourceSeqEnd: 5,
      }),
    ).toEqual({
      threadId: "thr_fork",
      sourceThreadId: "thr_src",
      sourceMessageText: "anchor",
      sourceSeqEnd: 5,
    });
    expect(
      parsePanelParams({ threadId: "thr_fork", sourceThreadId: "thr_src" }),
    ).toEqual({
      threadId: "thr_fork",
      sourceThreadId: "thr_src",
      sourceMessageText: "",
      sourceSeqEnd: null,
    });
    expect(parsePanelParams(null)).toBeNull();
    expect(parsePanelParams({ threadId: "thr_fork" })).toBeNull();
  });
});

describe("reply-in-side-chat message action", () => {
  it("creates the fork then opens the panel tab pointing at it", async () => {
    rpc.mockResolvedValue({ threadId: "thr_fork" });
    const panel = panelStub();

    await reply(panel);

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "side-chat",
      "svc.side-chat.createSideChat",
      {
        sourceThreadId: "thr_src",
        sourceSeqEnd: 42,
        anchorText: "whole message text",
      },
      expect.any(AbortSignal),
    );
    expect(panel.openTab).toHaveBeenCalledWith({
      tab: {
        id: "side-chat",
        context: { kind: "thread" },
        availability: "action",
      },
      title: "Side chat",
      params: {
        threadId: "thr_fork",
        sourceThreadId: "thr_src",
        sourceMessageText: "whole message text",
        sourceSeqEnd: 42,
      },
    });
  });

  it("single-flights a double invocation while the first fork RPC is pending", async () => {
    let resolveRpc!: () => void;
    const deferred = new Promise<void>((resolve) => {
      resolveRpc = resolve;
    });
    rpc.mockImplementation(async () => {
      await deferred;
      return { threadId: "thr_fork" };
    });
    const panel = panelStub();
    const first = reply(panel);
    const second = reply(panel);
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));

    resolveRpc();
    await Promise.all([first, second]);

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(panel.openTab).toHaveBeenCalledTimes(1);

    await reply(panel);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("anchors on the selection when invoked from the selection menu", async () => {
    rpc.mockResolvedValue({ threadId: "thr_fork" });
    const panel = panelStub();

    const action = app.messageActions[0]!.experimental_selectionItem!({
      ...itemInput(panel),
      selection: { text: "just this part", markdown: "just *this* part" },
    });
    await action!.run({ invokedFrom: "selection", confirm: () => {} });

    expect(panel.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Side chat",
        params: expect.objectContaining({
          sourceMessageText: "just this part",
        }),
      }),
    );
  });
});
