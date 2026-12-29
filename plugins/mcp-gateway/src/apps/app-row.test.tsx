// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp } from "@get-bb/plugin/bb-only/testing/app";
import { renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { gatewayRpc } from "../testing/gateway-app.js";

const app = await loadPluginApp(() => import("../../app"), {
  pluginId: "bb--mcp-gateway",
});

afterEach(cleanup);

function gatewayRenderer() {
  const found = app.timelineRenderers.find(
    (registration) =>
      registration.kind === "tool" && registration.ownsTool !== undefined,
  );
  if (found === undefined) throw new Error("no gateway tool renderer");
  return found;
}

function claims(toolName: string): boolean {
  return gatewayRenderer().ownsTool?.(toolName) === true;
}

function Original() {
  return <p>The board has 3 cards.</p>;
}

function renderRow(
  experiments: string[],
  calls: unknown[],
  snapshot: unknown = null,
) {
  return renderSlot(
    gatewayRenderer(),
    {
      row: {
        id: "item_1",
        threadId: "thr_1",
        turnId: "turn_1",
        kind: "tool",
        toolName: "bb_mcp_call_tool",
        callId: "item_1",
        status: "completed",
        startedAt: 0,
        completedAt: 1,
      },
      payload: { arguments: { name: "notes__search" }, output: "found" },
      presentation: null,
      thread: { id: "thr_1", providerId: "claude-code" },
      Original,
    },
    {
      experiments,
      rpc: gatewayRpc({
        appsGet: (input: unknown) => {
          calls.push(input);
          return { app: snapshot };
        },
      }),
    },
  );
}

describe("which tool rows the gateway's app renderer claims", () => {
  it("claims only its own bb_mcp_call_tool", () => {
    expect(claims("bb_mcp_call_tool")).toBe(true);
  });

  it("leaves other MCP servers' rows, other plugins' tools and namespaced names to their own renderers", () => {
    expect(claims("mcp__github__create_issue")).toBe(false);
    expect(claims("mcp__bb__bb_mcp_call_tool")).toBe(false);
    expect(claims("foo__bar")).toBe(false);
    expect(claims("board__show_board")).toBe(false);
    expect(claims("bb_mcp_search_tools")).toBe(false);
    expect(claims("Bash")).toBe(false);
  });
});

describe("a claimed row without an app", () => {
  it("shows only the ordinary body", async () => {
    const calls: unknown[] = [];
    const { container } = renderRow(["mcpGateway"], calls);
    await waitFor(() =>
      expect(calls).toEqual([{ threadId: "thr_1", callId: "item_1" }]),
    );
    expect(screen.getByText("The board has 3 cards.")).toBeTruthy();
    expect(container.querySelector("[data-mcp-app-row]")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).toBe("The board has 3 cards.");
  });

  it("does not ask for an app with the experiment off", () => {
    const calls: unknown[] = [];
    const { container } = renderRow([], calls);
    expect(container.textContent).toBe("The board has 3 cards.");
    expect(calls).toEqual([]);
  });
});

describe("a mounted app", () => {
  it("binds only the original document's port and closes on pagehide without another load", async () => {
    renderRow(["mcpGateway"], [], {
      appId: "board",
      connection: { slug: "board", name: "Board" },
      tool: { name: "show_board", title: null },
      html: "<p>Board</p>",
      digest: "d",
      ui: {},
      input: {},
      result: null,
    });
    const frame = await screen.findByTitle<HTMLIFrameElement>("Board app");
    const source = frame.contentWindow!;
    const posted = vi.spyOn(source, "postMessage");
    const doc = new DOMParser().parseFromString(frame.srcdoc, "text/html");
    const token = doc.querySelector("script")!.dataset.token;
    expect(token).toMatch(/^[a-f0-9]{32}$/u);
    const channel = new MessageChannel();
    const other = new MessageChannel();
    const received: unknown[] = [];
    channel.port1.onmessage = (event) => received.push(event.data);
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const send = (data: unknown, ports: MessagePort[] = [], from = source) =>
      window.dispatchEvent(
        new MessageEvent("message", { data, source: from, ports }),
      );
    try {
      send(ping);
      send("different", [other.port2]);
      send(token, [other.port2], window);
      send(token, [channel.port2]);
      send(token, [other.port2]);
      send(ping);
      channel.port1.postMessage(ping);
      await waitFor(() =>
        expect(received).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]),
      );
      expect(posted).not.toHaveBeenCalled();
      channel.port1.postMessage(null);
      await screen.findByText(/bb closed it/);
      expect(frame.isConnected).toBe(false);
    } finally {
      channel.port1.close();
      channel.port2.close();
      other.port1.close();
      other.port2.close();
    }
  });
});
