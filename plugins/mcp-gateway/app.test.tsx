// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { addressLabel, nameFromAddress } from "./src/settings-text.js";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

const linear = {
  id: "mcpc_linear",
  slug: "linear",
  name: "Linear",
  url: "https://mcp.linear.app/mcp",
  era: "auto" as const,
  enabled: true,
  headerNames: ["Authorization"],
  createdAt: 1,
  updatedAt: 1,
};
const figma = {
  ...linear,
  id: "mcpc_figma",
  slug: "figma",
  name: "Figma",
  url: "http://127.0.0.1:3845/mcp",
  enabled: false,
  headerNames: [],
};
const reached = {
  ok: true as const,
  era: "modern" as const,
  protocolVersion: "2026-07-28",
  serverName: "linear-mcp",
  serverVersion: "1.4.0",
  toolCount: 2,
};

function section() {
  const found = app.settingsSections.find(
    (candidate) => candidate.id === "connections",
  );
  if (found === undefined) throw new Error("no connections section");
  return found;
}

describe("the names bb suggests", () => {
  it("reads a name and a short address out of a server address", () => {
    expect(nameFromAddress("https://mcp.linear.app/mcp")).toBe("Linear");
    expect(nameFromAddress("https://api.githubcopilot.com/mcp/")).toBe(
      "Githubcopilot",
    );
    expect(nameFromAddress("http://127.0.0.1:3845/mcp")).toBe("127.0.0.1:3845");
    expect(nameFromAddress("not a url")).toBe("");
    expect(addressLabel("https://mcp.linear.app/mcp")).toBe(
      "mcp.linear.app/mcp",
    );
    expect(addressLabel("https://example.com/")).toBe("example.com");
  });
});

describe("Settings: connections", () => {
  it("says so when there are none", async () => {
    const slot = renderSlot(
      section(),
      {},
      { rpc: { "connections.list": () => ({ connections: [] }) } },
    );
    await slot.findByText(/No connections yet/u);
  });

  it("lists connections with whether each can be reached", async () => {
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [linear, figma] }),
          "connections.test": () => ({ ok: false, error: "fetch failed" }),
        },
      },
    );
    await slot.findByText("Linear");
    slot.getByText("mcp.linear.app/mcp");
    slot.getByText("127.0.0.1:3845/mcp");
    await slot.findByText("Can't reach");
    slot.getByText("Off");
  });

  it("adds a server with a sealed header and opens its page", async () => {
    const added: unknown[] = [];
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [] }),
          "connections.add": (input) => {
            added.push(input);
            return { connection: linear, probe: reached };
          },
          "tools.list": () => ({
            tools: [
              {
                name: "linear__create_issue",
                connection: "linear",
                title: null,
                description: "Create an issue in a team.",
                inputSchema: {},
              },
            ],
            failed: [],
          }),
        },
      },
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Add connection" }),
    );
    fireEvent.change(slot.getByLabelText("Server address"), {
      target: { value: "https://mcp.linear.app/mcp" },
    });
    expect(slot.getByLabelText("Name").getAttribute("placeholder")).toBe(
      "Linear",
    );
    fireEvent.click(slot.getByText("Use an API key or header"));
    fireEvent.change(await slot.findByLabelText("Value"), {
      target: { value: "Bearer s3cret" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Add connection" }));

    await slot.findByText("linear-mcp 1.4.0 · protocol 2026-07-28 · 2 tools");
    expect(added).toEqual([
      {
        url: "https://mcp.linear.app/mcp",
        name: "Linear",
        headers: { Authorization: "Bearer s3cret" },
      },
    ]);
    expect(slot.container.textContent).not.toContain("s3cret");
    slot.getByText("Authorization");

    fireEvent.mouseDown(slot.getByRole("tab", { name: "Tools" }));
    fireEvent.click(slot.getByRole("tab", { name: "Tools" }));
    await slot.findByText("linear__create_issue");
  });

  it("shows why a server could not be added", async () => {
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [] }),
          "connections.add": () => {
            throw new Error('a connection named "linear" already exists');
          },
        },
      },
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Add connection" }),
    );
    fireEvent.change(slot.getByLabelText("Server address"), {
      target: { value: "https://mcp.linear.app/mcp" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Add connection" }));
    expect((await slot.findByRole("alert")).textContent).toContain(
      "already exists",
    );
  });

  it("turns a connection off and removes it after asking", async () => {
    const calls: [string, unknown][] = [];
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [linear] }),
          "connections.test": () => reached,
          "tools.list": () => ({ tools: [], failed: [] }),
          "connections.update": (input) => {
            calls.push(["update", input]);
            return { connection: { ...linear, enabled: false } };
          },
          "connections.remove": (input) => {
            calls.push(["remove", input]);
            return { removed: linear.id };
          },
        },
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Open Linear" }));
    await slot.findByText("Every agent in bb can use it.");
    fireEvent.click(slot.getByRole("switch", { name: "Linear on for agents" }));
    await slot.findByText("No agent can use it.");

    fireEvent.click(slot.getByRole("button", { name: "Remove" }));
    await slot.findByText("Remove Linear?");
    const confirm = slot.getAllByRole("button", { name: "Remove" }).at(-1);
    if (confirm === undefined) throw new Error("no confirm button");
    fireEvent.click(confirm);
    await slot.findByText(/No connections yet/u);
    await waitFor(() =>
      expect(calls).toEqual([
        ["update", { connection: "mcpc_linear", update: { enabled: false } }],
        ["remove", { connection: "mcpc_linear" }],
      ]),
    );
  });
});
