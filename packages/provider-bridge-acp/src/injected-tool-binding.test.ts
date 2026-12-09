import { expect, it } from "vitest";
import { ACP_UPDATE_METHOD } from "./bridge-protocol.js";
import { createAcpDeltaTranslator } from "./delta-translation.js";
import { ANTIGRAVITY_ACP_DIALECT } from "./dialect.js";

function harness() {
  const threadId = "binding-repro";
  const translator = createAcpDeltaTranslator({
    dialect: ANTIGRAVITY_ACP_DIALECT,
  });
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
    invokeNoteLookup: () =>
      translator.noteInjectedToolCall(threadId, "lookup_note"),
    announce: (fields: Record<string, unknown>) =>
      update({ sessionUpdate: "tool_call", ...fields }),
    progress: (toolCallId: string) =>
      update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
      }),
    finish: (toolCallId: string) =>
      update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
      }),
  };
}

function noteCall(serverName = "bb-bridge") {
  return {
    toolCallId: "note-call",
    kind: "execute",
    status: "in_progress",
    title: "Call lookup_note via MCP",
    rawInput: {
      ServerName: serverName,
      ToolName: "lookup_note",
      Arguments: { key: "chapter" },
    },
  };
}

const listCall = {
  toolCallId: "list-call",
  kind: "other",
  name: "sort_list",
  title: "Sort list",
  status: "pending",
  rawInput: { order: "ascending" },
};

const listItem = {
  type: "tool",
  tool: "sort_list",
  args: { order: "ascending" },
};

it("does not queue the name of an execute-kind call already announced by the agent", () => {
  const { announce, invokeNoteLookup } = harness();
  announce(noteCall());
  invokeNoteLookup();

  const next = announce(listCall).find((delta) => delta.kind === "item.open");

  expect(next?.item).toEqual(listItem);
});

it("does not bind the execute-kind call's notification to an already open generic call", () => {
  const { announce, invokeNoteLookup, finish } = harness();
  announce(listCall);
  announce(noteCall());
  invokeNoteLookup();

  const completed = finish("list-call").find(
    (delta) => delta.kind === "item.close",
  );

  expect(completed?.item).toEqual(listItem);
});

it("still binds a late generic announcement when the execute-kind call is from another server", () => {
  const { announce, invokeNoteLookup } = harness();
  announce(noteCall("another-server"));
  invokeNoteLookup();

  const next = announce({ toolCallId: "late-call", status: "pending" }).find(
    (delta) => delta.kind === "item.open",
  );

  expect(next?.item).toMatchObject({ server: "bb", tool: "lookup_note" });
});

it("matches each open execute announcement to at most one bridge notification", () => {
  const { announce, invokeNoteLookup, progress } = harness();
  announce(noteCall());
  invokeNoteLookup();
  progress("note-call");
  invokeNoteLookup();

  const late = announce({ toolCallId: "late-call", status: "pending" }).find(
    (delta) => delta.kind === "item.open",
  );

  expect(late?.item).toMatchObject({ server: "bb", tool: "lookup_note" });
});

it("does not queue the name when the execute-kind call is announced after its notification", () => {
  const { announce, invokeNoteLookup } = harness();
  invokeNoteLookup();
  announce(noteCall());

  const next = announce(listCall).find((delta) => delta.kind === "item.open");

  expect(next?.item).toEqual(listItem);
});
