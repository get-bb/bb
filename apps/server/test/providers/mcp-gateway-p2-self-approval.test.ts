import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;
type Who = "person" | "own-thread" | "thread-without-token";

const Card = z.object({
  id: z.string(),
  status: z.string(),
  payload: z.object({
    title: z.string(),
    data: z.object({ proposalId: z.string(), digest: z.string() }),
  }),
});

function headersOf(rig: Rig, who: Who, threadId: string) {
  const base = {
    "content-type": "application/json",
    authorization: rig.server.localAuthorization,
  };
  switch (who) {
    case "person":
      return { ...base, "x-bb-app-surface": "web" };
    case "own-thread":
      return {
        ...base,
        "x-bb-cli": "1",
        "x-bb-caller-thread": threadId,
        "x-bb-caller-thread-token":
          rig.server.deps.threadTokens.issue(threadId),
      };
    case "thread-without-token":
      return { ...base, "x-bb-cli": "1", "x-bb-caller-thread": threadId };
  }
}

async function post(
  rig: Rig,
  who: Who,
  threadId: string,
  path: string,
  body: unknown,
) {
  const response = await fetch(new URL("/api/v1" + path, rig.server.baseUrl), {
    method: "POST",
    headers: headersOf(rig, who, threadId),
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

async function pendingCard(rig: Rig, threadId: string) {
  return waitFor(
    "a pending card",
    async () => {
      const response = await fetch(
        new URL(`/api/v1/threads/${threadId}/interactions`, rig.server.baseUrl),
        { headers: { authorization: rig.server.localAuthorization } },
      );
      const rows = z.array(z.unknown()).parse(await response.json());
      const pending = rows
        .map((row) => Card.safeParse(row))
        .find((row) => row.success && row.data.status === "pending");
      return pending?.success === true ? pending.data : null;
    },
    20000,
  );
}

function approve(card: z.infer<typeof Card>) {
  return {
    value: {
      decision: "approve",
      proposalId: card.payload.data.proposalId,
      digest: card.payload.data.digest,
    },
  };
}

async function slugs(rig: Rig): Promise<string[]> {
  const listed = z
    .object({ connections: z.array(z.object({ slug: z.string() })) })
    .or(z.array(z.object({ slug: z.string() })))
    .parse(await rig.rpc("connections.list", null));
  return (Array.isArray(listed) ? listed : listed.connections).map(
    (entry) => entry.slug,
  );
}

it("a native agent's thread cannot approve its own card from its shell, and the person can", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes");
  const docs = await rig.startFakeUpstream("Docs");
  const agent = await rig.startNativeAgent();
  const threadId = agent.threadId;

  expect(
    await post(
      rig,
      "own-thread",
      threadId,
      "/plugins/bb--mcp-gateway/rpc/connections.add",
      {
        name: "Docs",
        url: docs.url,
      },
    ),
  ).toMatchObject({ status: 403 });

  const asked = post(
    rig,
    "own-thread",
    threadId,
    "/plugins/bb--mcp-gateway/cli",
    {
      argv: ["add", docs.url, "--name", "Docs"],
      threadId,
    },
  );
  const card = await pendingCard(rig, threadId);
  expect(card.payload.title).toBe("Add Docs?");

  for (const who of ["own-thread", "thread-without-token"] as const) {
    const refused = await post(
      rig,
      who,
      threadId,
      `/threads/${threadId}/interactions/${card.id}/respond`,
      approve(card),
    );
    expect(refused.status).toBe(403);
    expect(refused.text).toContain("interaction_needs_person");
  }
  expect(await slugs(rig)).not.toContain("docs");
  expect((await pendingCard(rig, threadId)).id).toBe(card.id);

  const answered = await post(
    rig,
    "person",
    threadId,
    `/threads/${threadId}/interactions/${card.id}/respond`,
    approve(card),
  );
  expect(answered.status).toBe(200);
  expect((await asked).status).toBe(200);
  expect(await slugs(rig)).toContain("docs");
  await expect
    .poll(async () => JSON.stringify(await agent.result("tools/list")), {
      timeout: 10000,
    })
    .toContain("docs__echo");
}, 120000);

it("a bb harness thread cannot approve its own card through its tools, and the person can", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const docs = await rig.startFakeUpstream("Docs");
  const proposed = await rig.runHarnessScript(
    `return await tools.bb_mcp_add_connection({ name: "Docs", url: ${JSON.stringify(docs.url)}, reason: "self-approval check" });`,
  );
  expect(proposed.answer).toContain("shown to the user");
  const card = await pendingCard(rig, proposed.threadId);

  const selfAnswer = await rig.runHarnessScript(
    [
      "const me = await tools.bb({ method: 'self' });",
      "const [card] = (await tools.bb({ method: 'threads.interactions.list', args: { threadId: me.threadId } })).filter((row) => row.status === 'pending');",
      "const value = { decision: 'approve', proposalId: card.payload.data.proposalId, digest: card.payload.data.digest };",
      "return await tools.bb({ method: 'threads.interactions.respond', args: { threadId: me.threadId, interactionId: card.id, value } }).then(() => 'answered').catch((error) => 'refused: ' + error.message);",
    ].join("\n"),
    proposed.threadId,
  );
  expect(selfAnswer.answer).toContain("refused");
  expect(selfAnswer.answer).toContain("interaction_needs_person");
  expect(await slugs(rig)).not.toContain("docs");

  const answered = await post(
    rig,
    "person",
    proposed.threadId,
    `/threads/${proposed.threadId}/interactions/${card.id}/respond`,
    approve(card),
  );
  expect(answered.status).toBe(200);
  await expect.poll(() => slugs(rig), { timeout: 10000 }).toContain("docs");
  const used = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "docs__echo", arguments: { text: "approved by the person" } });',
  );
  expect(used.answer).toContain("echo(modern): approved by the person");
}, 120000);
