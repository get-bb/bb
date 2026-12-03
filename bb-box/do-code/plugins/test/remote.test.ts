import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApiToken, Delivery, Webhook } from "../remote/contract.ts";
import { createRemotePlugin } from "../remote/server.ts";
import { type Bb, deployment, newThread, settled } from "./helpers.ts";

type Received = { headers: Record<string, string | string[] | undefined>; body: string };
type Made = { token: ApiToken; secret: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(
  read: () => T | Promise<T>,
  what: string,
  ms = 10_000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== null && value !== false) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(25);
  }
}

describe("remote: API tokens and webhooks", () => {
  let bb: Bb;
  let server: Server;
  let url: string;
  let team: string;
  /** How many of the next requests the receiver answers 500. */
  let failing = 0;
  const received: Received[] = [];
  const events = (name: string) =>
    received
      .filter((entry) => entry.headers["x-docode-event"] === name)
      .map((entry) => JSON.parse(entry.body) as { id: string; event: string; data: any });

  const token = (user: string, scope: "read" | "write", name = `${scope} token`) =>
    bb.api<Made>(user, "POST", "/api/v1/tokens", { workspaceId: team, name, scope });
  const hook = (events: string[], name = "hook") =>
    bb.api<{ webhook: Webhook; secret: string }>("sawyer", "POST", "/api/v1/webhooks", {
      workspaceId: team,
      name,
      url,
      events,
    });
  const deliveriesOf = async (webhookId: string) =>
    (
      await bb.api<{ deliveries: Delivery[] }>(
        "sawyer",
        "GET",
        `/api/v1/webhooks/${webhookId}/deliveries?workspaceId=${team}`,
      )
    ).deliveries;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
        response.statusCode = failing > 0 ? 500 : 200;
        if (failing > 0) failing -= 1;
        response.end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    bb = await deployment({ DOCODE_ALLOW_PRIVATE_HOSTS: "1" }, [
      createRemotePlugin({ retryDelaysMs: [60, 60, 60], timeoutMs: 2_000 }),
    ]);
    await bb.person("maya");
    team = bb.workspaceId;
  });
  afterAll(async () => {
    await bb.close();
    await new Promise((resolve) => server.close(resolve));
  });

  it("makes, lists and revokes tokens, showing the secret once", async () => {
    const mine = await token("sawyer", "read", "ci");
    const hers = await token("maya", "write", "bot");
    expect(mine.secret).toMatch(/^docode_[A-Za-z0-9_-]{32,}$/);
    expect(mine.token).toMatchObject({ name: "ci", scope: "read", workspaceId: team });
    expect(mine.token.createdBy).toBe("sawyer");
    const list = (user: string) =>
      bb
        .api<{ tokens: ApiToken[] }>(user, "GET", `/api/v1/tokens?workspaceId=${team}`)
        .then((found) => found.tokens.map((entry) => entry.id));
    // A member sees their own; an admin sees everyone's. The secret is in neither.
    expect(await list("maya")).toEqual([hers.token.id]);
    expect(await list("sawyer")).toEqual(expect.arrayContaining([mine.token.id, hers.token.id]));
    const raw = await bb.request("sawyer", "GET", `/api/v1/tokens?workspaceId=${team}`);
    expect(await raw.text()).not.toContain(mine.secret);
    // A member cannot revoke somebody else's; an admin can.
    const path = (id: string) => `/api/v1/tokens/${id}?workspaceId=${team}`;
    expect((await bb.request("maya", "DELETE", path(mine.token.id))).status).toBe(404);
    await bb.api("sawyer", "DELETE", path(hers.token.id));
    expect(await list("maya")).toEqual([]);
  });

  it("lets only an admin make a webhook, and pings it with a valid signature", async () => {
    const refused = await bb.request("maya", "POST", "/api/v1/webhooks", {
      workspaceId: team,
      name: "hers",
      url,
      events: ["*"],
    });
    expect(refused.status).toBe(403);
    const bad = await bb.request("sawyer", "POST", "/api/v1/webhooks", {
      workspaceId: team,
      name: "bad",
      url,
      events: ["thread.nonsense"],
    });
    expect(bad.status).toBe(400);
    const { webhook, secret } = await hook(["ping"], "pinged");
    expect(secret).toMatch(/^whsec_/);
    const before = received.length;
    const { delivery } = await bb.api<{ delivery: Delivery }>(
      "sawyer",
      "POST",
      `/api/v1/webhooks/${webhook.id}/test`,
      { workspaceId: team },
    );
    expect(delivery).toMatchObject({ event: "ping", status: "delivered", attempts: 1 });
    const got = received[before]!;
    expect(got.headers["x-docode-event"]).toBe("ping");
    expect(got.headers["x-docode-delivery"]).toBe(delivery.id);
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
      String(got.headers["x-docode-signature"]),
    )!;
    expect(createHmac("sha256", secret).update(`${t}.${got.body}`).digest("hex")).toBe(v1);
    expect(JSON.parse(got.body)).toMatchObject({
      id: delivery.id,
      event: "ping",
      workspaceId: team,
    });
    const shown = await bb.api<{ webhooks: Webhook[] }>(
      "sawyer",
      "GET",
      `/api/v1/webhooks?workspaceId=${team}`,
    );
    expect(JSON.stringify(shown)).not.toContain(secret);
    expect(shown.webhooks.find((entry) => entry.id === webhook.id)?.last?.status).toBe("delivered");
    await bb.api("sawyer", "DELETE", `/api/v1/webhooks/${webhook.id}?workspaceId=${team}`);
  });

  it("tells a webhook of a thread made and come to rest, and stops when it is removed", async () => {
    const { webhook, secret } = await hook(["*"], "threads");
    const thread = await newThread(bb, "sawyer", { workspaceId: team, text: "hello there" });
    await bb.follow("sawyer", thread.id, settled);
    const rest = await until(
      () => events("thread.status").find((event) => event.data.id === thread.id),
      "thread.status",
    );
    expect(rest.data).toMatchObject({ id: thread.id, status: "done" });
    expect(typeof rest.data.title).toBe("string");
    await until(
      () => events("thread.created").find((event) => event.data.id === thread.id),
      "thread.created",
    );
    const sent = received.find((entry) => entry.headers["x-docode-delivery"] === rest.id)!;
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(String(sent.headers["x-docode-signature"]))!;
    expect(createHmac("sha256", secret).update(`${t}.${sent.body}`).digest("hex")).toBe(v1);
    const log = await until(async () => {
      const all = await deliveriesOf(webhook.id);
      return all.length >= 2 && all.every((entry) => entry.status === "delivered")
        ? all
        : undefined;
    }, "the deliveries to be recorded");
    expect(log.map((entry) => entry.event)).toEqual(
      expect.arrayContaining(["thread.created", "thread.status"]),
    );

    await bb.api("sawyer", "DELETE", `/api/v1/webhooks/${webhook.id}?workspaceId=${team}`);
    const count = received.length;
    const quiet = await newThread(bb, "sawyer", { workspaceId: team, text: "hello again" });
    await bb.follow("sawyer", quiet.id, settled);
    await sleep(300);
    expect(received.length).toBe(count);
  });

  it("tries a failed delivery again, from the document and the alarm", async () => {
    const { webhook } = await hook(["ping"], "flaky");
    failing = 2;
    const before = received.length;
    const { delivery } = await bb.api<{ delivery: Delivery }>(
      "sawyer",
      "POST",
      `/api/v1/webhooks/${webhook.id}/test`,
      { workspaceId: team },
    );
    expect(delivery).toMatchObject({ status: "pending", attempts: 1 });
    expect(delivery.error).toContain("500");
    const done = await until(async () => {
      const found = (await deliveriesOf(webhook.id)).find((entry) => entry.id === delivery.id);
      return found?.status === "delivered" ? found : undefined;
    }, "the retry to arrive");
    expect(done.attempts).toBe(3);
    const mine = received
      .slice(before)
      .filter((entry) => entry.headers["x-docode-delivery"] === delivery.id);
    expect(mine).toHaveLength(3);
    // Given up on after the last delay, and said so.
    failing = 100;
    const lost = await bb.api<{ delivery: Delivery }>(
      "sawyer",
      "POST",
      `/api/v1/webhooks/${webhook.id}/test`,
      { workspaceId: team },
    );
    const gone = await until(async () => {
      const found = (await deliveriesOf(webhook.id)).find((entry) => entry.id === lost.delivery.id);
      return found?.status === "failed" ? found : undefined;
    }, "the delivery to be given up on");
    expect(gone.attempts).toBe(4);
    failing = 0;
    await bb.api("sawyer", "DELETE", `/api/v1/webhooks/${webhook.id}?workspaceId=${team}`);
  });

  it("refuses a private address unless the deployment allows them", async () => {
    const strict = await deployment({ DOCODE_ALLOW_PRIVATE_HOSTS: undefined });
    try {
      for (const address of [
        url,
        "https://127.0.0.1/hook",
        "https://169.254.169.254/x",
        "http://example.com/x",
      ]) {
        const refused = await strict.request("sawyer", "POST", "/api/v1/webhooks", {
          name: "inside",
          url: address,
          events: ["*"],
        });
        expect(refused.status, address).toBe(400);
      }
    } finally {
      await strict.close();
    }
  });
});
