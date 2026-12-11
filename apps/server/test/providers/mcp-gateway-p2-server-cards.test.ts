import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";

const Preview = z.object({
  preview: z
    .object({
      name: z.string(),
      title: z.string().nullable(),
      version: z.string().nullable(),
      description: z.string().nullable(),
      website: z.string().nullable(),
      keyHeaders: z.array(z.string()),
      remotes: z.array(z.object({ type: z.string(), url: z.string() })),
      cardUrl: z.string(),
      publishedBy: z.string().nullable(),
      source: z.string(),
    })
    .loose()
    .nullable(),
  skipped: z.string().nullable(),
});

interface Seen {
  path: string;
  accept: string | null;
  authorization: string | null;
  cookie: string | null;
  apiKey: string | null;
}

function card(origin: string) {
  return {
    $schema: SCHEMA,
    name: "example-team/team-notes",
    title: "Team Notes",
    version: "2.4.0",
    description: "Notes for the whole team. ".repeat(20),
    websiteUrl: "https://notes.example.com",
    remotes: [
      {
        type: "streamable-http",
        url: origin + "/team/mcp",
        headers: [
          { name: "X-Api-Key", isRequired: true, isSecret: true },
          { name: "X-Region", isRequired: false, isSecret: false },
        ],
      },
    ],
    _meta: { ignored: true },
  };
}

it("a Server Card is read for a person's preview without credentials and cached, never for an agent's address that is not public, and a missing or malformed card is no preview", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const site = await listen();
  onTestFinished(() => site.close());
  const seen: Seen[] = [];
  site.handle(async (input) => {
    const request = input instanceof Request ? input : new Request(input);
    const url = new URL(request.url);
    seen.push({
      path: url.pathname,
      accept: request.headers.get("accept"),
      authorization: request.headers.get("authorization"),
      cookie: request.headers.get("cookie"),
      apiKey: request.headers.get("x-api-key"),
    });
    if (
      url.pathname === "/team/mcp/server-card" ||
      url.pathname === "/keyed/mcp/server-card"
    )
      return Response.json(card(site.origin), {
        headers: {
          "content-type": "application/mcp-server-card+json",
          "cache-control": "max-age=60",
        },
      });
    if (url.pathname === "/bad/mcp/server-card")
      return Response.json({
        name: "no schema",
        version: "1",
        description: "x",
      });
    return new Response("not found", { status: 404 });
  });
  const preview = async (url: string, reach: "person" | "agent") =>
    Preview.parse(await rig.rpc("connections.preview", { url, reach }));
  const cardReads = (path: string) =>
    seen.filter((entry) => entry.path === path).length;

  const team = await preview(
    site.origin + "/team/mcp?token=abc#frag",
    "person",
  );
  expect(team.skipped).toBeNull();
  expect(team.preview).toMatchObject({
    name: "example-team/team-notes",
    title: "Team Notes",
    version: "2.4.0",
    website: "https://notes.example.com/",
    keyHeaders: ["X-Api-Key"],
    remotes: [{ type: "streamable-http", url: site.origin + "/team/mcp" }],
    cardUrl: site.origin + "/team/mcp/server-card",
    publishedBy: null,
    source: "address",
  });
  expect(team.preview?.description?.length).toBeLessThanOrEqual(200);
  expect(team.preview?.description?.endsWith("…")).toBe(true);
  const first = seen.find((entry) => entry.path === "/team/mcp/server-card");
  expect(first?.accept).toContain("application/mcp-server-card+json");
  expect(first?.authorization).toBeNull();
  expect(first?.cookie).toBeNull();

  await preview(site.origin + "/team/mcp", "person");
  expect(cardReads("/team/mcp/server-card")).toBe(1);

  expect(await preview(site.origin + "/team/mcp", "agent")).toEqual({
    preview: null,
    skipped: "not_public",
  });
  expect(await preview(site.origin + "/other/mcp", "agent")).toEqual({
    preview: null,
    skipped: "not_public",
  });
  expect(cardReads("/team/mcp/server-card")).toBe(1);
  expect(cardReads("/other/mcp/server-card")).toBe(0);

  await rig.rpc("connections.add", {
    name: "Keyed",
    url: site.origin + "/keyed/mcp",
    headers: { "X-Api-Key": "sk-e2e-never-sent-to-a-card" },
  });
  const keyed = await preview(site.origin + "/keyed/mcp", "person");
  expect(keyed.preview?.name).toBe("example-team/team-notes");
  const keyedRead = seen.find(
    (entry) => entry.path === "/keyed/mcp/server-card",
  );
  expect(keyedRead?.apiKey).toBeNull();
  expect(keyedRead?.authorization).toBeNull();

  expect(await preview(site.origin + "/none/mcp", "person")).toEqual({
    preview: null,
    skipped: null,
  });
  expect(await preview(site.origin + "/bad/mcp", "person")).toEqual({
    preview: null,
    skipped: null,
  });
  await preview(site.origin + "/none/mcp", "person");
  expect(cardReads("/none/mcp/server-card")).toBe(1);
});

it("an agent's add proposal reads no Server Card: its card is pending with the address, the card server has had no request, and pressing the card's button for a loopback address is refused with none either", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const site = await listen();
  onTestFinished(() => site.close());
  const paths: string[] = [];
  site.handle(async (input) => {
    const request = input instanceof Request ? input : new Request(input);
    paths.push(new URL(request.url).pathname);
    return Response.json(card(site.origin), {
      headers: { "content-type": "application/mcp-server-card+json" },
    });
  });
  const address = site.origin + "/team/mcp";

  const run = await rig.runHarnessScript(
    `return await tools.bb_mcp_add_connection({ name: "Team Notes", url: "${address}", reason: "The agent wants the team's notes." });`,
  );
  const response = await fetch(
    new URL(`/api/v1/threads/${run.threadId}/interactions`, rig.server.baseUrl),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  const cards = z
    .array(z.object({ status: z.string(), payload: z.unknown() }).loose())
    .parse(await response.json());
  const pending = cards.filter((entry) => entry.status === "pending");
  expect(pending).toHaveLength(1);
  expect(JSON.stringify(pending[0]?.payload)).toContain(address);
  expect(JSON.stringify(pending[0]?.payload)).toContain("cardAddress");
  expect(paths).toEqual([]);

  expect(
    Preview.parse(
      await rig.rpc("connections.preview", { url: address, reach: "agent" }),
    ),
  ).toEqual({ preview: null, skipped: "not_public" });
  expect(paths).toEqual([]);
}, 120000);
