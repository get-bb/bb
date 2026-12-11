// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("../../app"));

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

function renderRow(experiments: string[], calls: unknown[]) {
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
      rpc: {
        "apps.get": (input: unknown) => {
          calls.push(input);
          return { app: null };
        },
      },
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
