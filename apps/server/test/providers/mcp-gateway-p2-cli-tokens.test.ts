import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Minted = z.object({
  token: z.string(),
  header: z.string(),
  url: z.url(),
  id: z.string(),
  name: z.string().nullable(),
});
const Listed = z.object({
  tokens: z.array(
    z
      .object({
        id: z.string(),
        name: z.string(),
        lastUsedAt: z.string().nullable(),
        revokedAt: z.string().nullable(),
      })
      .loose(),
  ),
});
const CliReply = z.object({
  exitCode: z.number(),
  stdout: z.string().nullish(),
  stderr: z.string().nullish(),
});

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

async function cli(rig: Rig, argv: string[], threadId?: string) {
  const reply = await fetch(
    new URL("/api/v1/plugins/bb--mcp-gateway/cli", rig.server.baseUrl),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: rig.server.localAuthorization,
      },
      body: JSON.stringify({
        argv,
        ...(threadId === undefined ? {} : { threadId }),
      }),
    },
  );
  return CliReply.parse(await reply.json());
}

async function mint(rig: Rig, name?: string) {
  const reply = await cli(rig, [
    "token",
    ...(name === undefined ? [] : ["--name", name]),
    "--json",
  ]);
  expect(reply.exitCode).toBe(0);
  return Minted.parse(JSON.parse(reply.stdout ?? ""));
}

async function listed(rig: Rig) {
  const reply = await cli(rig, ["tokens", "--json"]);
  return Listed.parse(JSON.parse(reply.stdout ?? "")).tokens;
}

function outsideClient(minted: z.infer<typeof Minted>) {
  let session: string | null = null;
  let id = 0;
  const post = (method: string, params: unknown, notify = false) =>
    fetch(minted.url, {
      method: "POST",
      headers: {
        [minted.header]: minted.token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-11-25",
        ...(session === null ? {} : { "mcp-session-id": session }),
      },
      body: JSON.stringify(
        notify
          ? { jsonrpc: "2.0", method, params }
          : { jsonrpc: "2.0", id: ++id, method, params },
      ),
    });
  return {
    async open(): Promise<number> {
      session = null;
      const opened = await post("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "outside", version: "1" },
      });
      if (opened.status !== 200) return opened.status;
      session = opened.headers.get("mcp-session-id");
      await opened.text();
      await (await post("notifications/initialized", {}, true)).text();
      return 200;
    },
    async call(name: string, args: Record<string, unknown>) {
      const reply = await post("tools/call", { name, arguments: args });
      return { status: reply.status, body: await reply.text() };
    },
  };
}

it("a token bb mcp-gateway token prints is listed, used by an outside MCP client, and revoked from a terminal only: revoking ends its running call and its session, leaves other tokens alone, and holds across a restart", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { upstream } = await rig.addFakeServer("Notes");
  const agent = await rig.startNativeAgent();

  const cursor = await mint(rig, "Cursor");
  const plain = await mint(rig);
  expect(cursor.name).toBe("Cursor");
  expect(plain.name).toBeNull();

  const revoked = outsideClient(cursor);
  const kept = outsideClient(plain);
  expect(await revoked.open()).toBe(200);
  expect(await kept.open()).toBe(200);
  expect((await revoked.call("notes__echo", { text: "a" })).body).toContain(
    "echo(modern): a",
  );

  const tokens = await listed(rig);
  expect(tokens.map((token) => [token.id, token.name])).toEqual(
    expect.arrayContaining([
      [cursor.id, "Cursor"],
      [plain.id, "CLI"],
    ]),
  );
  expect(tokens.find((token) => token.id === cursor.id)).toMatchObject({
    lastUsedAt: expect.any(String),
    revokedAt: null,
  });
  const listedText = (await cli(rig, ["tokens"])).stdout ?? "";
  for (const secret of [cursor.token, plain.token]) {
    expect(listedText).not.toContain(secret);
    expect(JSON.stringify(tokens)).not.toContain(secret);
  }

  const fromThread = await cli(
    rig,
    ["revoke-token", cursor.id],
    agent.threadId,
  );
  expect(fromThread.exitCode).not.toBe(0);
  expect((await revoked.call("notes__echo", { text: "b" })).body).toContain(
    "echo(modern): b",
  );

  const running = revoked.call("notes__slow_count", {
    steps: 200,
    delayMs: 100,
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const done = await cli(rig, ["revoke-token", cursor.id, "--json"]);
  expect(done.exitCode).toBe(0);
  expect(JSON.parse(done.stdout ?? "")).toMatchObject({
    id: cursor.id,
    outcome: "revoked",
  });
  const ended = await running;
  expect(ended.body).not.toContain("counted to 200");
  expect(ended.body).toContain('"code":-32001');
  expect(ended.body).toContain(
    "The call was cancelled because its gateway token was revoked.",
  );
  await expect.poll(() => upstream.cancelled).toContain("slow_count");

  const after = await revoked.call("notes__echo", { text: "c" });
  expect(after.body).not.toContain("echo(modern): c");
  expect(await revoked.open()).toBe(401);
  expect((await kept.call("notes__echo", { text: "d" })).body).toContain(
    "echo(modern): d",
  );
  expect(
    (await listed(rig)).find((token) => token.id === cursor.id)?.revokedAt,
  ).toEqual(expect.any(String));

  await rig.restart();
  expect(
    (await listed(rig)).find((token) => token.id === cursor.id)?.revokedAt,
  ).toEqual(expect.any(String));
  expect(await outsideClient(cursor).open()).toBe(401);
  const again = outsideClient(plain);
  expect(await again.open()).toBe(200);
  expect((await again.call("notes__echo", { text: "e" })).body).toContain(
    "echo(modern): e",
  );
  expect((await cli(rig, ["revoke-token", cursor.id])).stdout).toBe(
    `Token ${cursor.id} was already revoked.`,
  );
}, 180000);

it("token ids printed by bb mcp-gateway token never start with '-', and revoke-token takes an id after '--'", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes");
  const minted: z.infer<typeof Minted>[] = [];
  for (let index = 0; index < 64; index += 1) minted.push(await mint(rig));
  expect(minted.filter((token) => token.id.startsWith("-"))).toEqual([]);
  const [target, other] = minted;
  if (target === undefined || other === undefined) throw new Error("no tokens");
  expect(await outsideClient(target).open()).toBe(200);

  const done = await cli(rig, ["revoke-token", "--json", "--", target.id]);
  expect(done.exitCode).toBe(0);
  expect(JSON.parse(done.stdout ?? "")).toMatchObject({
    id: target.id,
    outcome: "revoked",
  });
  expect(await outsideClient(target).open()).toBe(401);
  expect(await outsideClient(other).open()).toBe(200);

  const dashed = await cli(rig, ["revoke-token", "--", "-nope"]);
  expect(JSON.stringify(dashed)).not.toContain("unknown_option");
  expect(dashed.exitCode).not.toBe(0);
  expect(
    (await listed(rig)).filter((token) => token.revokedAt !== null),
  ).toHaveLength(1);
}, 180000);
