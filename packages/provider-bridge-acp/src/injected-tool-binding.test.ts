import { expect, it } from "vitest";
import { ACP_UPDATE_METHOD } from "./bridge-protocol.js";
import { createAcpDeltaTranslator } from "./delta-translation.js";

function harness() {
  const threadId = "binding";
  const translator = createAcpDeltaTranslator();
  translator.configureInjectedTools([{ name: "lookup_note" }]);
  const update = (fields: Record<string, unknown>) =>
    translator.translateAcpEvent(
      {
        jsonrpc: "2.0",
        method: ACP_UPDATE_METHOD,
        params: { threadId, update: fields },
      },
      { threadId },
    );
  return {
    bridgeRuns: (args: Record<string, unknown> = { key: "chapter" }) =>
      translator.noteInjectedToolCall(threadId, "lookup_note", args),
    announce: (fields: Record<string, unknown>) =>
      update({ sessionUpdate: "tool_call", ...fields }).find(
        (delta) => delta.kind === "item.open",
      )?.item,
    finish: (toolCallId: string) =>
      update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
      }).find((delta) => delta.kind === "item.close")?.item,
  };
}

function agyExecuteWrapper(toolCallId: string, args = { key: "chapter" }) {
  return {
    toolCallId,
    kind: "execute",
    status: "in_progress",
    title: "MCP Tool lookup_note",
    rawInput: {
      Arguments: args,
      ServerName: "bb-bridge",
      ToolName: "lookup_note",
    },
  };
}

const sortCall = {
  toolCallId: "sort-call",
  kind: "other",
  name: "sort_list",
  title: "Sort list",
  status: "pending",
  rawInput: { order: "ascending" },
};

const sortItem = { type: "tool", tool: "sort_list" };

const lookupItem = {
  type: "tool",
  server: "bb",
  tool: "lookup_note",
  args: { key: "chapter" },
};

it("shows agy's wrapper as the bb tool it ran and leaves the next call alone", () => {
  const { announce, bridgeRuns, finish } = harness();
  announce(agyExecuteWrapper("wrapper"));
  bridgeRuns();

  expect(finish("wrapper")).toMatchObject(lookupItem);
  expect(announce(sortCall)).toMatchObject(sortItem);
});

it("pairs a bridge call that runs before agy announces its wrapper", () => {
  const { announce, bridgeRuns, finish } = harness();
  bridgeRuns();

  expect(announce(agyExecuteWrapper("wrapper"))).toMatchObject(lookupItem);
  expect(announce(sortCall)).toMatchObject(sortItem);
  expect(finish("wrapper")).toMatchObject(lookupItem);
});

it("does not give a bridge call to an open call that does not carry it", () => {
  const { announce, bridgeRuns, finish } = harness();
  announce(sortCall);
  bridgeRuns();
  announce(agyExecuteWrapper("wrapper"));

  expect(finish("sort-call")).toMatchObject(sortItem);
  expect(finish("wrapper")).toMatchObject(lookupItem);
});

it("pairs parallel calls to the same tool by their arguments", () => {
  const { announce, bridgeRuns, finish } = harness();
  announce(agyExecuteWrapper("first", { key: "one" }));
  announce(agyExecuteWrapper("second", { key: "two" }));
  bridgeRuns({ key: "two" });
  bridgeRuns({ key: "one" });

  expect(finish("first")).toMatchObject({ args: { key: "one" } });
  expect(finish("second")).toMatchObject({ args: { key: "two" } });
});

it("pairs grok's use_tool call, which names the tool in its input", () => {
  const { announce, bridgeRuns, finish } = harness();
  announce({
    toolCallId: "use-tool",
    title: "use_tool",
    rawInput: {
      tool_name: "bb-bridge__lookup_note",
      tool_input: { key: "chapter" },
    },
  });
  bridgeRuns();

  expect(finish("use-tool")).toMatchObject(lookupItem);
});

it("does not carry a bridge call over from a call already named by its title", () => {
  const { announce, bridgeRuns } = harness();
  expect(
    announce({
      toolCallId: "named",
      kind: "other",
      title: "lookup_note (bb-bridge MCP Server)",
      rawInput: { key: "chapter" },
    }),
  ).toMatchObject({ server: "bb", tool: "lookup_note" });
  bridgeRuns();

  expect(announce(sortCall)).toMatchObject(sortItem);
});

it("keeps the agent's presentation for a call with nothing linking it to the bridge", () => {
  const { announce, bridgeRuns } = harness();
  bridgeRuns();

  expect(
    announce({
      toolCallId: "anonymous",
      kind: "other",
      title: "MCP: tool",
      rawInput: {},
    }),
  ).not.toMatchObject({ server: "bb" });
});
