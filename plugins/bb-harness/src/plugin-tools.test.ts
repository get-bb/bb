import type { ConversationId, Extension } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
  createPluginTools,
  PLUGIN_TOOLS_NAMESPACE,
  pluginToolExtensionName,
  pluginToolNamespaceExtensionName,
  toolResultOf,
  type OfferedPluginTool,
} from "./plugin-tools.js";

const ONE = 1 as ConversationId;
const TWO = 2 as ConversationId;

function offered(
  name: string,
  more: Partial<OfferedPluginTool> = {},
): OfferedPluginTool {
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: "object", properties: {} },
    ...more,
  };
}

function make() {
  const installed: Extension[] = [];
  const logged: string[] = [];
  const tools = createPluginTools({
    callTool: () => Promise.resolve({ success: true, contentItems: [] }),
    threadOf: () => Promise.resolve("thr_test"),
    install: (extension) => {
      installed.push(extension);
    },
    ownToolNames: new Set(["bash", "codemode"]),
    log: (message) => {
      logged.push(message);
    },
  });
  return { installed, logged, tools };
}

describe("the tools other plugins add to bb harness", () => {
  it("installs one extension per definition and shares it between conversations", () => {
    const { installed, tools } = make();
    const first = tools.use(ONE, [offered("note"), offered("ask")]);
    const second = tools.use(TWO, [offered("note")]);
    expect(first.map((extension) => extension.name)).toEqual([
      pluginToolExtensionName(offered("ask")),
      pluginToolExtensionName(offered("note")),
    ]);
    expect(second[0]).toBe(first[1]);
    expect(installed).toHaveLength(2);
  });

  it("gives a tool whose description or parameters differ for one thread an extension of its own", () => {
    const { installed, tools } = make();
    const plain = offered("result");
    const narrowed = offered("result", {
      inputSchema: {
        type: "object",
        properties: { value: { type: "number" } },
        required: ["value"],
      },
    });
    const [first] = tools.use(ONE, [plain]);
    const [second] = tools.use(TWO, [narrowed]);
    expect(first?.name).not.toBe(second?.name);
    expect(first?.name.startsWith("bb.plugin-tool/result/")).toBe(true);
    expect(installed).toHaveLength(2);
    expect(tools.use(ONE, [plain])[0]).toBe(first);
    expect(installed).toHaveLength(2);
  });

  it("groups a tool under the namespace it was sent with, and the rest under plugins", () => {
    const { tools } = make();
    const docs = { name: "docs", description: "The docs server." };
    const [grouped, plain] = tools.use(ONE, [
      offered("note"),
      offered("docs__echo", { namespace: docs }),
    ]);
    expect(plain?.namespace).toEqual(PLUGIN_TOOLS_NAMESPACE);
    expect(grouped?.namespace).toEqual(docs);
    const [regrouped] = tools.use(TWO, [
      offered("docs__echo", {
        namespace: { name: "docs2", description: "Another server." },
      }),
    ]);
    expect(regrouped).not.toBe(grouped);
    expect(pluginToolExtensionName(offered("note"))).toBe(plain?.name);
  });

  it("keeps a namespace that has no tool right now, and lets a tool take its place", () => {
    const { installed, tools } = make();
    const docs = { name: "docs", description: "The docs server." };
    const notes = { name: "notes", description: "The notes server." };
    const empty = tools.use(ONE, [offered("note")], [notes, docs, notes]);
    expect(empty.map((extension) => extension.namespace?.name)).toEqual([
      "plugins",
      "docs",
      "notes",
    ]);
    expect(empty[1]?.tools ?? []).toEqual([]);
    expect(empty[1]?.name).toBe(pluginToolNamespaceExtensionName(docs));
    const filled = tools.use(
      ONE,
      [offered("note"), offered("docs__echo", { namespace: docs })],
      [docs, notes],
    );
    expect(filled.map((extension) => extension.namespace?.name)).toEqual([
      "docs",
      "plugins",
      "notes",
    ]);
    expect(tools.use(TWO, [], [notes])[0]).toBe(empty[2]);
    expect(
      tools
        .use(TWO, [], [PLUGIN_TOOLS_NAMESPACE, notes])
        .map((extension) => extension.name),
    ).toEqual([pluginToolNamespaceExtensionName(notes)]);
    expect(installed).toHaveLength(4);
  });

  it("leaves out a tool named like one of the agent's own, and one sent twice, and reports each once", () => {
    const { logged, tools } = make();
    for (let turn = 0; turn < 3; turn += 1) {
      const extensions = tools.use(ONE, [
        offered("bash"),
        offered("note"),
        offered("note", { description: "Another note tool." }),
        offered("codemode"),
      ]);
      expect(extensions.map((extension) => extension.name)).toEqual([
        pluginToolExtensionName(offered("note")),
      ]);
    }
    tools.use(TWO, [offered("bash")]);
    expect(logged).toEqual([
      'a plugin\'s tool named "bash" is not offered to bb harness: the agent has a tool of its own with that name',
      'a plugin\'s tool named "note" was sent twice for one thread: the first one is offered',
      'a plugin\'s tool named "codemode" is not offered to bb harness: the agent has a tool of its own with that name',
    ]);
  });

  it("presents a tool as its plugin asked, for the conversations that have it", () => {
    const { tools } = make();
    const presentation = {
      label: { pending: "Taking a note", completed: "Took a note" },
      icon: { glyph: "Bookmark" },
    } as NonNullable<OfferedPluginTool["presentation"]>;
    tools.use(ONE, [offered("note", { presentation }), offered("plain")]);
    tools.use(TWO, []);
    expect(
      tools
        .presenterFor(ONE, "note")
        ?.presentation?.({ callId: "call", name: "note", arguments: {} }),
    ).toEqual(presentation);
    expect(tools.presenterFor(ONE, "plain")).toBeDefined();
    expect(tools.presenterFor(ONE, "plain")?.presentation).toBeUndefined();
    expect(tools.presenterFor(TWO, "note")).toBeUndefined();
    tools.forget(ONE);
    expect(tools.presenterFor(ONE, "note")).toBeUndefined();
  });

  it("turns what bb returns for a call into the model's tool result", () => {
    expect(
      toolResultOf({
        success: true,
        contentItems: [
          { type: "inputText", text: "noted" },
          { type: "inputImage", imageUrl: "data:image/png;base64,AAAA" },
          { type: "inputImage", imageUrl: "https://example.test/a.png" },
        ],
      }),
    ).toEqual({
      isError: false,
      output: [
        { type: "text", text: "noted" },
        { type: "image", mimeType: "image/png", data: "AAAA" },
        { type: "text", text: "[image: https://example.test/a.png]" },
      ],
    });
    expect(
      toolResultOf({
        success: false,
        contentItems: [{ type: "inputText", text: "no" }],
      }).isError,
    ).toBe(true);
  });
});
