import {
  experimental_makeActionContext,
  experimental_makePanelController,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@get-bb/plugin-sdk/app")>()),
  experimental_useThread: (threadId: string) => ({
    thread: {
      providerId: threadId === "thr_src" ? "capable" : "limited",
      environmentId: "env_1",
      archivedAt: null,
    },
  }),
  experimental_useProviders: () => ({
    providers: [
      { id: "capable", capabilities: { supportsFork: true } },
      { id: "limited", capabilities: { supportsFork: false } },
    ],
  }),
}));

const app = await loadPluginApp(() => import("./app"));
const { parsePanelParams } = await import("./app");

afterEach(() => {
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

function itemInput(
  panel: ReturnType<typeof panelStub>,
  threadId = message.threadId,
) {
  return {
    ...experimental_makeActionContext({ panel }),
    composer: null,
    message: { ...message, threadId },
    requestEdit: null,
    data: app.messageActions[0]!.experimental_useData?.({ threadId }),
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

it.each([
  { threadId: "thr_src", supportsFork: true },
  { threadId: "thr_limited", supportsFork: false },
])(
  "offers side chat only when the source provider supports forks ($threadId)",
  ({ threadId, supportsFork }) => {
    const action = app.messageActions[0]!;
    const input = itemInput(panelStub(), threadId);
    const selection = { text: "part", markdown: "part" };
    const tab = app.tabs[0]!;
    expect({
      message: action.experimental_item!(input) !== null,
      selection:
        action.experimental_selectionItem!({ ...input, selection }) !== null,
      tab:
        tab.useVisible?.({ threadId, environment: null, subPath: "" }) ?? true,
    }).toEqual({
      message: supportsFork,
      selection: supportsFork,
      tab: supportsFork,
    });
  },
);

describe("reply-in-side-chat message action", () => {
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
