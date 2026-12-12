// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import {
  experimental_makeActionContext,
  experimental_makePanelController,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app"));
const { parsePanelParams } = await import("./app");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rpcResponse(result: unknown): Response {
  return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
}

function stubRpcFetch(handler: (method: string, input: unknown) => unknown) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = String(url).split("/rpc/")[1] ?? "";
    const input: unknown = init?.body ? JSON.parse(String(init.body)) : null;
    return rpcResponse(handler(decodeURIComponent(method), input));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function panelStub() {
  return experimental_makePanelController({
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
    data: true,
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
  it.each([
    { archivedAt: null, expected: "message selection" },
    { archivedAt: 123, expected: "" },
  ])(
    "only offers replies for live threads (archivedAt=$archivedAt)",
    ({ archivedAt, expected }) => {
      const action = app.messageActions[0]!;
      const thread = makeThreadResponse({ id: message.threadId, archivedAt });
      function ReplyActions() {
        const input = {
          ...itemInput(panelStub()),
          data: action.experimental_useData?.({ threadId: message.threadId }),
        };
        const whole = action.experimental_item!(input);
        const selection = action.experimental_selectionItem!({
          ...input,
          selection: { text: "part", markdown: "part" },
        });
        return [whole && "message", selection && "selection"]
          .filter(Boolean)
          .join(" ");
      }

      const slot = renderSlot(
        { component: ReplyActions },
        {},
        {
          threads: { [thread.id]: { status: "ready", thread } },
        },
      );
      expect(slot.container.textContent).toBe(expected);
    },
  );

  it("creates the fork then opens the panel tab pointing at it", async () => {
    const inputs: unknown[] = [];
    const fetchMock = stubRpcFetch((method, input) => {
      expect(method).toBe("createSideChat");
      inputs.push(input);
      return { threadId: "thr_fork" };
    });
    const panel = panelStub();

    await reply(panel);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/plugins/side-chat/rpc/createSideChat",
      expect.objectContaining({ method: "POST" }),
    );
    expect(inputs).toEqual([
      {
        sourceThreadId: "thr_src",
        sourceSeqEnd: 42,
        anchorText: "whole message text",
      },
    ]);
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
    const fetchMock = vi.fn(async () => {
      await deferred;
      return rpcResponse({ threadId: "thr_fork" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const panel = panelStub();
    const first = reply(panel);
    const second = reply(panel);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveRpc();
    await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(panel.openTab).toHaveBeenCalledTimes(1);

    await reply(panel);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("anchors on the selection when invoked from the selection menu", async () => {
    stubRpcFetch(() => ({ threadId: "thr_fork" }));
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
