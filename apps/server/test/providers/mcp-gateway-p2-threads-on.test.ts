import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor, waitForStatus } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const Choice = z
  .object({ projects: z.string(), threads: z.string(), digest: z.string() })
  .loose();
const Card = z.object({
  id: z.string(),
  status: z.string(),
  payload: z.object({
    title: z.string(),
    data: z
      .object({
        proposalId: z.string(),
        digest: z.string(),
        audience: z
          .object({ choices: z.array(Choice) })
          .loose()
          .nullable(),
      })
      .loose(),
  }),
});
type Card = z.infer<typeof Card>;
const ThreadOn = z.object({ id: z.string(), title: z.string() });
const Listed = z.object({
  connections: z.array(
    z
      .object({ id: z.string(), slug: z.string(), enabled: z.boolean() })
      .loose(),
  ),
  threadsOn: z.record(z.string(), z.array(ThreadOn)).optional(),
});
const Cli = z.object({ exitCode: z.number(), stdout: z.string() }).loose();

async function api(
  rig: Rig,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const response = await fetch(new URL("/api/v1" + path, rig.server.baseUrl), {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      authorization: rig.server.localAuthorization,
      "x-bb-app-surface": "web",
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!response.ok) throw new Error(path + ": " + (await response.text()));
  return response.json();
}

async function pendingCard(rig: Rig, threadId: string): Promise<Card> {
  return waitFor(
    "a pending card",
    async () => {
      const rows = z
        .array(z.unknown())
        .parse(await api(rig, "/threads/" + threadId + "/interactions"));
      for (const row of rows) {
        const card = Card.safeParse(row);
        if (card.success && card.data.status === "pending") return card.data;
      }
      return null;
    },
    20000,
  );
}

async function approve(
  rig: Rig,
  threadId: string,
  digest?: (card: Card) => string,
) {
  const card = await pendingCard(rig, threadId);
  await api(
    rig,
    "/threads/" + threadId + "/interactions/" + card.id + "/respond",
    {
      method: "POST",
      body: {
        value: {
          decision: "approve",
          proposalId: card.payload.data.proposalId,
          digest:
            digest === undefined ? card.payload.data.digest : digest(card),
        },
      },
    },
  );
  await waitForStatus(rig.server, threadId, "idle", 60000);
  return card;
}

async function listed(rig: Rig) {
  const answer = Listed.parse(await rig.rpc("connections.list", null));
  const notes = answer.connections.find((each) => each.slug === "notes");
  if (notes === undefined) throw new Error("notes is not listed");
  return { notes, threads: answer.threadsOn?.[notes.id] ?? [] };
}

it("a connection approved for this thread only in two threads lists as on in 2 threads over RPC and CLI, and as on in 1 thread once one is archived", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { url } = await rig.startFakeUpstream("Notes");

  const first = await rig.runHarnessScript(
    `return await tools.bb_mcp_add_connection({ name: "Notes", url: "${url}", thisThreadOnly: true, reason: "test" });`,
  );
  const added = await approve(rig, first.threadId, (card) => {
    const choice = card.payload.data.audience?.choices.find(
      (each) => each.projects === "all" && each.threads === "thread",
    );
    if (choice === undefined) throw new Error("no this-thread-only choice");
    return choice.digest;
  });
  expect(added.payload.title).toContain("Notes");

  const second = await rig.runHarnessScript("return 1;");
  await rig.runHarnessScript(
    'return await tools.bb_mcp_update_connection({ connection: "notes", enabledForThread: true, reason: "test" });',
    second.threadId,
  );
  await approve(rig, second.threadId);

  const both = await listed(rig);
  expect(both.notes.enabled).toBe(false);
  expect(both.threads.map((thread) => thread.id).sort()).toEqual(
    [first.threadId, second.threadId].sort(),
  );
  const text = Cli.parse(await rig.cli(["list"])).stdout;
  expect(text).toMatch(/^notes\s+off\s+Notes .*on in 2 threads: /mu);
  const json = z
    .object({
      connections: z.array(z.object({ id: z.string() }).loose()),
      threadsOn: z.record(z.string(), z.array(ThreadOn)),
    })
    .parse(JSON.parse(Cli.parse(await rig.cli(["list", "--json"])).stdout));
  expect(json.threadsOn[both.notes.id]).toHaveLength(2);

  await api(rig, "/threads/" + first.threadId + "/archive-all", {
    method: "POST",
  });
  await waitFor(
    "the archived thread to leave the list",
    async () => ((await listed(rig)).threads.length === 1 ? true : null),
    20000,
  );
  expect((await listed(rig)).threads.map((thread) => thread.id)).toEqual([
    second.threadId,
  ]);
  const after = Cli.parse(await rig.cli(["list"])).stdout;
  expect(after).toContain("on in 1 thread: ");
  expect(after).not.toContain("on in 2 threads");
}, 180000);
