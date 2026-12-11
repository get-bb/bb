import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { NOTES_EXTENSION } from "../testing/fake-server.js";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { ExtensionHandler, JsonObject } from "./extensions.js";
import type { View } from "./gateway.js";
import { exposedUri } from "./names.js";
import type { ConnectionNames } from "./names.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;

const VIEWS: {
  label: string;
  view: View;
  name: (name: string) => string;
  uri: (uri: string) => string;
}[] = [
  {
    label: "aggregate",
    view: { kind: "aggregate" },
    name: (name) => "fake__" + name,
    uri: (uri) => exposedUri("fake", uri),
  },
  {
    label: "one connection",
    view: { kind: "connection", slug: "fake" },
    name: (name) => name,
    uri: (uri) => uri,
  },
];

const renamedUri = (entry: JsonObject, names: ConnectionNames): JsonObject =>
  typeof entry.uri === "string"
    ? { ...entry, uri: names.uri(entry.uri) }
    : entry;

const NOTES: ExtensionHandler = {
  id: NOTES_EXTENSION,
  advertise: (offers) => offers[0] ?? {},
  methods: {
    "notes/list": {
      route: { kind: "every", list: "notes", item: renamedUri },
    },
    "notes/get": {
      route: {
        kind: "uri",
        param: "uri",
        result: (result, names) => {
          const note = z
            .looseObject({ uri: z.string() })
            .safeParse(result.note);
          return note.success
            ? {
                ...result,
                note: { ...note.data, uri: names.uri(note.data.uri) },
              }
            : result;
        },
      },
    },
  },
};

const notesSchema = z.object({
  notes: z.array(z.object({ uri: z.string(), title: z.string() })),
});
const noteSchema = z.object({
  note: z.object({ uri: z.string(), text: z.string() }),
});

function sentExtensions(
  received: { rpcMethod: string | null; body: unknown }[],
  methods: string[],
): boolean {
  return received
    .filter((request) => methods.includes(request.rpcMethod ?? ""))
    .some((request) => JSON.stringify(request.body).includes(NOTES_EXTENSION));
}

describe.each(
  ERAS.flatMap((client) =>
    ERAS.flatMap((server) =>
      VIEWS.map((view) => ({ client, server, ...view })),
    ),
  ),
)(
  "$client client, $server server, $label",
  ({ client: clientEra, server, view, name, uri }) => {
    it("lists and reads resources, also through a template", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({ era: clientEra, view });
      expect(client.getServerCapabilities()?.resources).toBeDefined();
      const { resources } = await client.listResources();
      expect(resources.map((entry) => entry.uri)).toEqual([
        uri("fixture://greeting"),
      ]);
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resourceTemplates.map((entry) => entry.uriTemplate)).toEqual([
        uri("fixture://notes/{id}"),
      ]);
      const read = await client.readResource({
        uri: uri("fixture://greeting"),
      });
      expect(read.contents).toMatchObject([
        { uri: uri("fixture://greeting"), text: "hello from fake" },
      ]);
      const note = await client.readResource({
        uri: uri("fixture://notes/beta"),
      });
      expect(note.contents).toMatchObject([
        { uri: uri("fixture://notes/beta"), text: "note beta from fake" },
      ]);
    });

    it("lists and gets prompts, with their resources in this view's terms", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({ era: clientEra, view });
      const { prompts } = await client.listPrompts();
      expect(prompts.map((entry) => entry.name)).toEqual([
        name("greet"),
        name("quote"),
      ]);
      const greeting = await client.getPrompt({
        name: name("greet"),
        arguments: { who: "Ada" },
      });
      expect(greeting.messages[0]?.content).toMatchObject({
        text: "Say hello to Ada.",
      });
      const quote = await client.getPrompt({ name: name("quote") });
      expect(quote.messages[0]?.content).toMatchObject({
        type: "resource",
        resource: { uri: uri("fixture://greeting") },
      });
    });

    it("completes prompt arguments and template variables", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({ era: clientEra, view });
      expect(client.getServerCapabilities()?.completions).toBeDefined();
      const who = await client.complete({
        ref: { type: "ref/prompt", name: name("greet") },
        argument: { name: "who", value: "A" },
      });
      expect(who.completion.values).toEqual(["Ada", "Alan"]);
      const id = await client.complete({
        ref: { type: "ref/resource", uri: uri("fixture://notes/{id}") },
        argument: { name: "id", value: "g" },
      });
      expect(id.completion.values).toEqual(["gamma"]);
    });

    it("names the resources in a tool result so they can be read", async () => {
      rig = createTestRig({ servers: { fake: server } });
      const client = await rig.connect({ era: clientEra, view });
      const result = await client.callTool({
        name: name("link_note"),
        arguments: {},
      });
      expect(result.content).toMatchObject([
        { type: "resource_link", uri: uri("fixture://notes/alpha") },
        { type: "resource", resource: { uri: uri("fixture://greeting") } },
      ]);
      const link = result.content[0];
      const read = await client.readResource({
        uri: link?.type === "resource_link" ? link.uri : "",
      });
      expect(read.contents).toMatchObject([{ text: "note alpha from fake" }]);
    });

    it("offers an extension the connection offers and tells the server only what the client declared", async () => {
      rig = createTestRig({
        servers: { fake: server },
        notes: ["fake"],
        gateway: { extensions: [NOTES] },
      });
      const plain = await rig.connect({ era: clientEra, view });
      expect(plain.getServerCapabilities()?.extensions).toEqual({
        [NOTES_EXTENSION]: { revision: "1" },
      });
      const listed = await plain.request(
        { method: "notes/list", params: {} },
        notesSchema,
      );
      expect(listed.notes).toEqual([
        { uri: uri("fixture://notes/alpha"), title: "alpha of fake" },
      ]);
      const got = await plain.request(
        { method: "notes/get", params: { uri: uri("fixture://notes/alpha") } },
        noteSchema,
      );
      expect(got.note).toEqual({
        uri: uri("fixture://notes/alpha"),
        text: "fixture://notes/alpha on fake",
      });
      const received = rig.servers.fake?.received ?? [];
      expect(
        sentExtensions(received, ["notes/list", "notes/get", "initialize"]),
      ).toBe(false);

      const declaring = await rig.connect({
        era: clientEra,
        view,
        extensions: { [NOTES_EXTENSION]: { revision: "1" } },
      });
      await declaring.request(
        { method: "notes/get", params: { uri: uri("fixture://notes/alpha") } },
        noteSchema,
      );
      expect(sentExtensions(received, ["notes/get", "initialize"])).toBe(true);
    });
  },
);

describe.each(
  ERAS.flatMap((server) => VIEWS.map((view) => ({ server, ...view }))),
)("a missing resource, $server server, $label", ({ server, view, uri }) => {
  it("is invalid params to a modern client, never an empty read", async () => {
    rig = createTestRig({ servers: { fake: server } });
    const client = await rig.connect({ era: "modern", view });
    await expect(
      client.readResource({ uri: uri("fixture://missing") }),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });
});

describe("the aggregate view of resources, prompts and extensions", () => {
  const aggregate: View = { kind: "aggregate" };

  it("keeps the same address of two connections apart", async () => {
    rig = createTestRig({ servers: { one: "modern", two: "legacy" } });
    const client = await rig.connect({ era: "modern", view: aggregate });
    const { resources } = await client.listResources();
    expect(resources.map((entry) => entry.uri)).toEqual([
      "one+fixture://greeting",
      "two+fixture://greeting",
    ]);
    const texts = await Promise.all(
      resources.map(async (entry) =>
        JSON.stringify(
          (await client.readResource({ uri: entry.uri })).contents,
        ),
      ),
    );
    expect(texts[0]).toContain("hello from one");
    expect(texts[1]).toContain("hello from two");
    const { prompts } = await client.listPrompts();
    expect(prompts.map((entry) => [entry.name, entry.title])).toEqual([
      ["one__greet", "one server: greet"],
      ["one__quote", "one server: quote"],
      ["two__greet", "two server: greet"],
      ["two__quote", "two server: quote"],
    ]);
  });

  it("refuses an address, prompt or reference that names no connection", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const client = await rig.connect({ era: "modern", view: aggregate });
    for (const missing of [
      "fixture://greeting",
      "nope+fixture://greeting",
      "ui://fake/x",
    ]) {
      await expect(client.readResource({ uri: missing })).rejects.toMatchObject(
        {
          code: ProtocolErrorCode.InvalidParams,
        },
      );
    }
    await expect(
      client.getPrompt({ name: "nope__greet" }),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
    await expect(
      client.complete({
        ref: { type: "ref/prompt", name: "fake__nope" },
        argument: { name: "who", value: "" },
      }),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
    await expect(
      client.listResources({ cursor: "next" }),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });

  it("offers an extension only when a connection offers it and bb can name its items", async () => {
    rig = createTestRig({
      servers: { fake: "modern", other: "modern" },
      notes: ["fake"],
    });
    const unhandled = await rig.connect({ era: "modern", view: aggregate });
    expect(unhandled.getServerCapabilities()?.extensions).toBeUndefined();
    const refused = await modernRequest(rig.gateway, {
      view: aggregate,
      principal: ANONYMOUS,
      method: "notes/list",
      params: {},
    });
    expect(refused.error?.code).toBe(ProtocolErrorCode.MethodNotFound);
    const passthrough = await rig.connect({
      era: "modern",
      view: { kind: "connection", slug: "fake" },
    });
    expect(passthrough.getServerCapabilities()?.extensions).toEqual({
      [NOTES_EXTENSION]: { revision: "1" },
    });
    expect(
      (
        await passthrough.request(
          { method: "notes/list", params: {} },
          notesSchema,
        )
      ).notes.map((note) => note.uri),
    ).toEqual(["fixture://notes/alpha"]);
    await rig.close();

    rig = createTestRig({
      servers: { fake: "modern", other: "modern" },
      gateway: { extensions: [NOTES] },
    });
    const none = await rig.connect({ era: "modern", view: aggregate });
    expect(none.getServerCapabilities()?.extensions).toBeUndefined();
  });

  it("routes an extension request to the one connection its address names", async () => {
    rig = createTestRig({
      servers: { fake: "modern", other: "legacy", plain: "modern" },
      notes: ["fake", "other"],
      gateway: { extensions: [NOTES] },
    });
    const client = await rig.connect({ era: "legacy", view: aggregate });
    const { notes } = await client.request(
      { method: "notes/list", params: {} },
      notesSchema,
    );
    expect(notes.map((note) => note.uri)).toEqual([
      "fake+fixture://notes/alpha",
      "other+fixture://notes/alpha",
    ]);
    const got = await client.request(
      { method: "notes/get", params: { uri: "other+fixture://notes/alpha" } },
      noteSchema,
    );
    expect(got.note.text).toBe("fixture://notes/alpha on other");
    await expect(
      client.request(
        { method: "notes/get", params: { uri: "plain+fixture://notes/alpha" } },
        noteSchema,
      ),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.MethodNotFound });
    await expect(
      client.request(
        { method: "notes/get", params: { uri: "fixture://notes/alpha" } },
        noteSchema,
      ),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });

  for (const era of ERAS) {
    it(`advertises resources, prompts and completion to a ${era} session that starts before any connection serves them`, async () => {
      rig = createTestRig({
        servers: { plain: "modern" },
        toolsOnly: ["plain"],
      });
      let resourceChanges = 0;
      let promptChanges = 0;
      const client = await rig.connect({
        era,
        view: aggregate,
        onResourcesChanged: () => {
          resourceChanges += 1;
        },
        onPromptsChanged: () => {
          promptChanges += 1;
        },
      });
      expect(client.getServerCapabilities()).toMatchObject({
        resources: { listChanged: true },
        prompts: { listChanged: true },
        completions: {},
      });
      expect((await client.listResources()).resources).toEqual([]);
      expect((await client.listResourceTemplates()).resourceTemplates).toEqual(
        [],
      );
      expect((await client.listPrompts()).prompts).toEqual([]);
      await expect(
        client.readResource({ uri: "docs+fixture://greeting" }),
      ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
      await expect(
        client.complete({
          ref: { type: "ref/prompt", name: "docs__greet" },
          argument: { name: "who", value: "" },
        }),
      ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });

      rig.add("docs", "dual");
      await expect.poll(() => resourceChanges).toBeGreaterThan(0);
      await expect.poll(() => promptChanges).toBeGreaterThan(0);
      expect(
        (await client.listResources()).resources.map((entry) => entry.uri),
      ).toEqual(["docs+fixture://greeting"]);
      expect(
        (await client.readResource({ uri: "docs+fixture://greeting" }))
          .contents,
      ).toMatchObject([{ text: "hello from docs" }]);
      expect(
        (await client.listPrompts()).prompts.map((entry) => entry.name),
      ).toEqual(["docs__greet", "docs__quote"]);
      expect(
        (
          await client.complete({
            ref: { type: "ref/prompt", name: "docs__greet" },
            argument: { name: "who", value: "A" },
          })
        ).completion.values,
      ).toEqual(["Ada", "Alan"]);
    });
  }

  it("tells clients of both eras when a server's prompts change", async () => {
    rig = createTestRig({ servers: { fake: "dual" } });
    let modernChanges = 0;
    let legacyChanges = 0;
    const modern = await rig.connect({
      era: "modern",
      view: aggregate,
      onPromptsChanged: () => {
        modernChanges += 1;
      },
    });
    const legacy = await rig.connect({
      era: "legacy",
      view: aggregate,
      onPromptsChanged: () => {
        legacyChanges += 1;
      },
    });
    await modern.listPrompts();
    await legacy.listPrompts();
    rig.servers.fake?.setExtraPrompt(true);
    await expect.poll(() => modernChanges).toBeGreaterThan(0);
    await expect.poll(() => legacyChanges).toBeGreaterThan(0);
    expect(
      (await legacy.listPrompts()).prompts.map((entry) => entry.name),
    ).toContain("fake__extra_prompt");
  });

  it("refuses the methods of an era or extension the connection does not serve in the one-connection view", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const reply = await modernRequest(rig.gateway, {
      view: { kind: "connection", slug: "fake" },
      principal: ANONYMOUS,
      method: "notes/list",
      params: {},
    });
    expect(reply.error?.code).toBe(ProtocolErrorCode.MethodNotFound);
    expect(reply.status).toBe(404);
    const unknown = await modernRequest(rig.gateway, {
      view: aggregate,
      principal: ANONYMOUS,
      method: "unknown/method",
      params: {},
    });
    expect(unknown).toMatchObject({
      status: 404,
      error: { code: ProtocolErrorCode.MethodNotFound },
    });
  });
});

describe("resources and prompts from inside bb", () => {
  const principal = {
    tokenId: "direct",
    threadId: null,
    projectId: null,
    hostId: null,
  };

  it("lists, reads and gets them without an MCP client", async () => {
    rig = createTestRig({ servers: { fake: "legacy", other: "modern" } });
    const listing = await rig.gateway.listResources(null);
    expect(listing.resources.map((entry) => entry.item.uri)).toEqual([
      "fake+fixture://greeting",
      "other+fixture://greeting",
    ]);
    expect(listing.templates.map((entry) => entry.connection.slug)).toEqual([
      "fake",
      "other",
    ]);
    const read = await rig.gateway.readResource({
      uri: "other+fixture://notes/beta",
      principal,
      signal: new AbortController().signal,
    });
    expect(read.contents).toMatchObject([
      { uri: "other+fixture://notes/beta", text: "note beta from other" },
    ]);
    await expect(
      rig.gateway.readResource({
        uri: "fixture://greeting",
        principal,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Resource not found");
    const { prompts } = await rig.gateway.listPrompts(null);
    expect(prompts.map((entry) => entry.item.name)).toContain("fake__quote");
    const quote = await rig.gateway.getPrompt({
      name: "fake__quote",
      arguments: {},
      principal,
      signal: new AbortController().signal,
    });
    expect(quote.messages[0]?.content).toMatchObject({
      resource: { uri: "fake+fixture://greeting" },
    });
    const linked = await rig.gateway.callTool({
      name: "fake__link_note",
      arguments: {},
      principal,
      signal: new AbortController().signal,
    });
    expect(firstText(linked)).toContain("fake+fixture://notes/alpha");
  });
});
