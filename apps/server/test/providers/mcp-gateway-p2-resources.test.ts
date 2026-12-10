import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Texts = z.object({
  contents: z.array(z.object({ uri: z.string(), text: z.string() })),
});
const Uris = z.object({
  resources: z.array(z.object({ uri: z.string() })),
});
const Templates = z.object({
  resourceTemplates: z.array(z.object({ uriTemplate: z.string() })),
});
const Prompts = z.object({ prompts: z.array(z.object({ name: z.string() })) });
const Completion = z.object({
  completion: z.object({ values: z.array(z.string()) }),
});

it("a native agent reads resources, gets prompts and completes arguments of two connections through bb's one endpoint", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const notes = await rig.addFakeServer("Notes", { notes: true });
  await rig.addFakeServer("Docs");
  const agent = await rig.startNativeAgent();

  const { capabilities } = await agent.server();
  expect(capabilities).toMatchObject({
    tools: expect.any(Object),
    resources: expect.any(Object),
    prompts: expect.any(Object),
    completions: expect.any(Object),
  });

  const resources = Uris.parse(await agent.result("resources/list"));
  expect(resources.resources.map((entry) => entry.uri).sort()).toEqual([
    "docs+fixture://greeting",
    "notes+fixture://greeting",
  ]);
  const templates = Templates.parse(
    await agent.result("resources/templates/list"),
  );
  expect(
    templates.resourceTemplates.map((entry) => entry.uriTemplate).sort(),
  ).toEqual(["docs+fixture://notes/{id}", "notes+fixture://notes/{id}"]);
  expect(
    Texts.parse(
      await agent.result("resources/read", { uri: "docs+fixture://greeting" }),
    ).contents,
  ).toEqual([
    expect.objectContaining({
      uri: "docs+fixture://greeting",
      text: "hello from docs",
    }),
  ]);
  expect(
    Texts.parse(
      await agent.result("resources/read", {
        uri: "notes+fixture://notes/beta",
      }),
    ).contents,
  ).toEqual([
    expect.objectContaining({
      uri: "notes+fixture://notes/beta",
      text: "note beta from notes",
    }),
  ]);
  expect(
    await agent.request("resources/read", {
      uri: "nowhere+fixture://greeting",
    }),
  ).toMatchObject({ error: expect.any(Object) });

  const prompts = Prompts.parse(await agent.result("prompts/list"));
  expect(prompts.prompts.map((prompt) => prompt.name)).toEqual(
    expect.arrayContaining([
      "notes__greet",
      "notes__quote",
      "docs__greet",
      "docs__quote",
    ]),
  );
  expect(
    JSON.stringify(
      await agent.result("prompts/get", {
        name: "docs__greet",
        arguments: { who: "Ada" },
      }),
    ),
  ).toContain("Ada");
  expect(
    JSON.stringify(await agent.result("prompts/get", { name: "notes__quote" })),
  ).toContain('"uri":"notes+fixture://greeting"');

  expect(
    Completion.parse(
      await agent.result("completion/complete", {
        ref: { type: "ref/prompt", name: "notes__greet" },
        argument: { name: "who", value: "A" },
      }),
    ).completion.values,
  ).toEqual(["Ada", "Alan"]);
  expect(
    Completion.parse(
      await agent.result("completion/complete", {
        ref: { type: "ref/resource", uri: "notes+fixture://notes/{id}" },
        argument: { name: "id", value: "b" },
      }),
    ).completion.values,
  ).toEqual(["beta"]);

  const linked = JSON.stringify(
    await agent.result("tools/call", {
      name: "notes__link_note",
      arguments: {},
    }),
  );
  expect(linked).toContain('"uri":"notes+fixture://notes/alpha"');
  expect(linked).toContain('"uri":"notes+fixture://greeting"');

  notes.upstream.setExtraPrompt(true);
  await expect
    .poll(
      async () => (await agent.notifications()).map((entry) => entry.method),
      { timeout: 10000 },
    )
    .toContain("notifications/prompts/list_changed");
  expect(
    Prompts.parse(await agent.result("prompts/list")).prompts.map(
      (prompt) => prompt.name,
    ),
  ).toContain("notes__extra_prompt");
}, 120000);

it("the one endpoint offers a connection's extension to a native agent only when bb can name its items", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const notes = await rig.addFakeServer("Notes", { notes: true });
  const agent = await rig.startNativeAgent({
    capabilities: { extensions: { "com.example/notes": {} } },
  });
  const { capabilities } = await agent.server();
  expect(capabilities?.extensions).toBeUndefined();
  expect(await agent.request("notes/list", {})).toMatchObject({
    error: expect.any(Object),
  });
  expect(
    notes.upstream.received.some(
      (request) => request.rpcMethod === "notes/list",
    ),
  ).toBe(false);
}, 120000);

it("a bb harness thread lists and reads resources and gets prompts of a connection through bb's tools", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes");
  const run = await rig.runHarnessScript(
    [
      "const list = await tools.bb_mcp_list_resources({});",
      'const read = await tools.bb_mcp_read_resource({ uri: "notes+fixture://notes/beta" });',
      'const prompt = await tools.bb_mcp_get_prompt({ name: "notes__greet", arguments: { who: "Ada" } });',
      "return { list, read, prompt };",
    ].join("\n"),
  );
  expect(run.answer).toContain("notes+fixture://greeting");
  expect(run.answer).toContain("notes+fixture://notes/{id}");
  expect(run.answer).toContain("notes__greet");
  expect(run.answer).toContain("note beta from notes");
  expect(run.answer).toContain("Say hello to Ada.");
}, 120000);
