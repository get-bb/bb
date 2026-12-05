import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadFacts } from "@bb-box/agents-protocol";
import { openNodeAppDatabase } from "@bb-box/agents-runtime/node";
import { describe, expect, it } from "vitest";
import {
  ATTENTION_MS,
  attend,
  attendFor,
  forgetDevice,
  notifyThread,
  pushEventOf,
  registerDevice,
  sendTestPush,
} from "../src/app/push.ts";
import { migrateAppDatabase } from "../src/app/schema.ts";
import { fakeBrowser, readVapid } from "../src/app/web-push-testing.ts";
import {
  encryptPayload,
  fromBase64Url,
  generateVapidKeys,
  readSubscription,
  toBase64Url,
  vapidAuthorization,
  vapidKeys,
  vapidSubject,
} from "../src/app/web-push.ts";
import type { Platform } from "../src/platform.ts";

const ENDPOINT = "https://push.example.net/send/abc";

async function database() {
  const { app } = openNodeAppDatabase(
    join(mkdtempSync(join(tmpdir(), "dc-push-")), "app.sqlite"),
  );
  await migrateAppDatabase(app);
  return app;
}

/** As much of a deployment as sending a notification reads. */
async function deployment(
  baseUrl: string | undefined = "https://code.example.com",
) {
  const db = await database();
  const reported: unknown[] = [];
  const platform = {
    db,
    config: { baseUrl, allowPrivateHosts: false },
    onReport: (error: unknown) => reported.push(error),
  } as unknown as Platform;
  return { db, platform, reported };
}

/** A push service that keeps what it is sent and answers with `status`. */
function pushService(status = 201) {
  const requests: { url: string; headers: Headers; body: Uint8Array }[] = [];
  const fetcher = (async (url: unknown, init?: RequestInit) => {
    requests.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: new Uint8Array(init?.body as ArrayBuffer),
    });
    return new Response(null, { status });
  }) as typeof fetch;
  return { requests, fetcher };
}

type Run = NonNullable<ThreadFacts["latestRun"]>;
const run = (status: Run["status"], id = "m1"): Run => ({
  id,
  status,
  requestedAt: 1,
  startedAt: 1,
  endedAt: status === "running" ? null : 2,
});
const facts = (over: Partial<ThreadFacts> = {}): ThreadFacts => ({
  latestRun: null,
  pending: null,
  lastUserMessageAt: null,
  latestMessage: null,
  queued: 0,
  queueHeld: false,
  lastError: null,
  pullRequests: [],
  ...over,
});
const working = facts({ latestRun: run("running") });
const done = facts({ latestRun: run("completed") });
const asks = (
  id: string,
  kind: NonNullable<ThreadFacts["pending"]>["kind"] = "approval",
) => facts({ latestRun: run("running"), pending: { id, kind, createdAt: 3 } });

describe("web push", () => {
  it("encrypts a message exactly as the example in RFC 8291 does", async () => {
    const body = await encryptPayload(
      {
        p256dh:
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
      fromBase64Url("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
      {
        sender: {
          publicKey:
            "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
          privateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
        },
        salt: fromBase64Url("DGv6ra1nlYgDCS1FRnbzlw"),
      },
    );
    expect(toBase64Url(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
        "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
        "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("encrypts so that only the browser it is for can read it, differently every time", async () => {
    const browser = await fakeBrowser();
    const other = await fakeBrowser();
    const { keys } = browser.subscription(ENDPOINT);
    const text = new TextEncoder().encode("Two threads are done. ☕");
    const first = await encryptPayload(keys, text);
    const second = await encryptPayload(keys, text);
    expect(await browser.read(first)).toBe("Two threads are done. ☕");
    expect(toBase64Url(first)).not.toBe(toBase64Url(second));
    await expect(other.read(first)).rejects.toThrow();
  });

  it("signs a request for the push service it goes to, for half a day", async () => {
    const keys = await generateVapidKeys();
    const now = Date.UTC(2026, 9, 14);
    const header = await vapidAuthorization(
      keys,
      ENDPOINT,
      "https://code.example.com",
      now,
    );
    const { key, valid, claims } = await readVapid(header);
    expect(valid).toBe(true);
    expect(key).toBe(keys.publicKey);
    expect(claims).toEqual({
      aud: "https://push.example.net",
      exp: now / 1000 + 12 * 60 * 60,
      sub: "https://code.example.com",
    });
  });

  it("makes the deployment's keys once and keeps them", async () => {
    const db = await database();
    const [first, second] = await Promise.all([vapidKeys(db), vapidKeys(db)]);
    expect(fromBase64Url(first.publicKey).length).toBe(65);
    expect(fromBase64Url(first.privateKey).length).toBe(32);
    expect(second).toEqual(first);
    expect(await vapidKeys(db)).toEqual(first);
  });

  it("names the app's own address to push services only when it is a public one", () => {
    expect(vapidSubject("https://code.example.com/")).toBe(
      "https://code.example.com",
    );
    for (const address of [
      "http://code.example.com",
      "https://localhost:3000",
      undefined,
    ]) {
      expect(vapidSubject(address)).toMatch(/^mailto:/);
    }
  });

  it("takes a browser's subscription and nothing that only looks like one", async () => {
    const good = (await fakeBrowser()).subscription(ENDPOINT);
    expect(readSubscription(good)).toEqual({
      endpoint: ENDPOINT,
      ...good.keys,
    });
    expect(
      readSubscription({ ...good, endpoint: "not an address" }),
    ).toBeUndefined();
    expect(
      readSubscription({ ...good, keys: { ...good.keys, auth: "short" } }),
    ).toBeUndefined();
    expect(
      readSubscription({ ...good, keys: { ...good.keys, p256dh: "AAAA" } }),
    ).toBeUndefined();
    expect(readSubscription({ endpoint: ENDPOINT })).toBeUndefined();
    expect(readSubscription(null)).toBeUndefined();
  });

  it("takes no address the server should not post to on a browser's word", async () => {
    const browser = await fakeBrowser();
    for (const address of [
      "http://push.example.net/send/abc",
      "https://localhost/send",
      "https://127.0.0.1/send",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.8/send",
      "https://printer.local/send",
      "file:///etc/passwd",
    ]) {
      expect(
        readSubscription(browser.subscription(address)),
        address,
      ).toBeUndefined();
    }
    // A deployment that allows private addresses (one run on a laptop, a test) takes them.
    const local = "http://127.0.0.1:4010/send/abc";
    expect(readSubscription(browser.subscription(local), true)?.endpoint).toBe(
      local,
    );
  });
});

describe("what a thread's facts make news", () => {
  it("is a run that is done, with nothing queued behind it", () => {
    expect(pushEventOf(working, done)).toBe("completed");
    expect(
      pushEventOf(working, facts({ latestRun: run("completed"), queued: 1 })),
    ).toBeNull();
    // A run that began and ended between two tellings.
    expect(
      pushEventOf(done, facts({ latestRun: run("completed", "m2") })),
    ).toBe("completed");
  });

  it("is a run that failed, and says when it was the usage limit", () => {
    const failed = facts({
      latestRun: run("failed"),
      lastError: { message: "boom" },
    });
    expect(pushEventOf(working, failed)).toBe("failed");
    expect(
      pushEventOf(
        working,
        facts({
          latestRun: run("failed"),
          lastError: { message: "limit", class: "usage_limit" },
        }),
      ),
    ).toBe("limited");
  });

  it("is a thread that waits on a person for something new", () => {
    expect(pushEventOf(working, asks("r1"))).toBe("approval");
    expect(pushEventOf(working, asks("r1", "question"))).toBe("input");
    expect(pushEventOf(working, asks("r1", "secret"))).toBe("input");
    // Still the same thing, however else the facts moved.
    expect(pushEventOf(asks("r1"), { ...asks("r1"), queued: 2 })).toBeNull();
    // The next thing it waits for is news again.
    expect(pushEventOf(asks("r1"), asks("r2"))).toBe("approval");
    // Answered, and at work again: nothing to say.
    expect(pushEventOf(asks("r1"), working)).toBeNull();
  });

  it("is nothing for a thread that never told its facts, a run a person stopped, or facts that only moved elsewhere", () => {
    // A new thread, or an old one loaded for the first time since facts were kept.
    expect(pushEventOf(undefined, done)).toBeNull();
    expect(pushEventOf(undefined, asks("r1"))).toBeNull();
    expect(
      pushEventOf(working, facts({ latestRun: run("interrupted") })),
    ).toBeNull();
    expect(pushEventOf(working, working)).toBeNull();
    expect(pushEventOf(done, { ...done, queueHeld: true })).toBeNull();
    expect(
      pushEventOf(done, facts({ latestRun: run("running", "m2") })),
    ).toBeNull();
    expect(pushEventOf(facts(), facts())).toBeNull();
  });
});

describe("telling a person's devices of a thread", () => {
  const thread = async (
    db: Awaited<ReturnType<typeof database>>,
    id: string,
    over: {
      owner?: string | null;
      parent?: string | null;
      status?: string;
      archived?: boolean;
    } = {},
  ) =>
    db.run(
      `INSERT INTO agents_threads (id, kind, title, status, private, model, thinking,
         created_at, updated_at, owner_id, parent_id, archived_at)
       VALUES (?, ?, ?, ?, 0, 'echo', 'off', 1, 1, ?, ?, ?)`,
      id,
      over.parent == null ? "chat" : "sub",
      `Title of ${id}`,
      over.status ?? "idle",
      over.owner === undefined ? "ada" : over.owner,
      over.parent ?? null,
      over.archived === true ? 5 : null,
    );
  const device = async (
    db: Awaited<ReturnType<typeof database>>,
    userId: string,
    endpoint = ENDPOINT,
  ) => {
    const browser = await fakeBrowser();
    await registerDevice(
      db,
      userId,
      readSubscription(browser.subscription(endpoint))!,
    );
    return browser;
  };

  it("sends the owner's browser what happened and which thread, signed and encrypted", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    const browser = await device(db, "ada");
    const service = pushService();
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
    const [request] = service.requests;
    expect(request!.url).toBe(ENDPOINT);
    expect(request!.headers.get("content-encoding")).toBe("aes128gcm");
    expect(Number(request!.headers.get("ttl"))).toBeGreaterThan(0);
    expect(JSON.parse(await browser.read(request!.body))).toEqual({
      title: "Thread completed",
      body: "Title of t1",
      threadId: "t1",
    });
    const vapid = await readVapid(request!.headers.get("authorization")!);
    expect(vapid.valid).toBe(true);
    expect(vapid.key).toBe((await vapidKeys(db)).publicKey);
    expect(vapid.claims.sub).toBe("https://code.example.com");
  });

  it("says what a thread waits for, and that a run failed", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    const browser = await device(db, "ada");
    const service = pushService();
    const told = async (before: ThreadFacts, after: ThreadFacts) => {
      await notifyThread(platform, "t1", before, after, {
        fetcher: service.fetcher,
      });
      return JSON.parse(await browser.read(service.requests.at(-1)!.body))
        .title as string;
    };
    expect(await told(working, asks("r1"))).toBe("Approval needed");
    expect(await told(working, asks("r2", "question"))).toBe("Input needed");
    expect(
      await told(
        working,
        facts({ latestRun: run("failed"), lastError: { message: "boom" } }),
      ),
    ).toBe("Thread failed");
    expect(service.requests).toHaveLength(3);
  });

  it("says nothing where nothing is news, or nobody has a device", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    const service = pushService();
    // Nobody turned notifications on.
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
    await device(db, "ada");
    expect(
      await notifyThread(platform, "t1", working, working, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
    expect(
      await notifyThread(platform, "t1", undefined, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
    expect(
      await notifyThread(platform, "gone", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
    expect(service.requests).toEqual([]);
  });

  it("leaves a thread another thread started to its parent, and an archived one alone", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    await thread(db, "child", { parent: "t1" });
    await thread(db, "old", { archived: true });
    await device(db, "ada");
    const service = pushService();
    for (const id of ["child", "old"]) {
      expect(
        await notifyThread(platform, id, working, done, {
          fetcher: service.fetcher,
        }),
      ).toBe(0);
      expect(
        await notifyThread(platform, id, working, asks("r1"), {
          fetcher: service.fetcher,
        }),
      ).toBe(0);
    }
    expect(service.requests).toEqual([]);
  });

  it("does not call a thread done while a sub-thread of it is still at work", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    await thread(db, "child", { parent: "t1", status: "working" });
    await device(db, "ada");
    const service = pushService();
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
    // What it waits for, and a failure, are said all the same.
    expect(
      await notifyThread(platform, "t1", working, asks("r1"), {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
    await db.run(
      "UPDATE agents_threads SET status = 'idle' WHERE id = 'child'",
    );
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
  });

  it("tells its creator everything, someone watching only that a run is done, a reader nothing, and none but its creator of a private one", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    const row = (user: string, role: string | null, inboxAt: number | null) =>
      db.run(
        "INSERT INTO agents_thread_users (thread_id, user_id, role, inbox_at) VALUES ('t1', ?, ?, ?)",
        user,
        role,
        inboxAt,
      );
    // A row from when people were invited makes nobody more than a reader.
    await row("ben", "collaborator", null);
    await row("cy", "watcher", 4);
    await row("di", null, 4);
    await row("eve", null, null);
    for (const who of ["ada", "ben", "cy", "di", "eve"]) {
      await device(db, who, `https://push.example.net/send/${who}`);
    }
    const service = pushService();
    const reached = () =>
      service.requests
        .splice(0)
        .map((request) => request.url.split("/").at(-1))
        .sort();
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(3);
    expect(reached()).toEqual(["ada", "cy", "di"]);
    expect(
      await notifyThread(platform, "t1", working, asks("r1"), {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
    expect(reached()).toEqual(["ada"]);
    // Made private, it is news to its creator alone: who watched it no longer reads it.
    await db.run("UPDATE agents_threads SET private = 1 WHERE id = 't1'");
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
    expect(reached()).toEqual(["ada"]);
  });

  it("leaves alone someone who is looking at the app, until they are not", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    await device(db, "ada");
    const service = pushService();
    const told = (now: number) =>
      notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
        now,
      });
    await attend(db, "ada", "tab-1", true, 1_000);
    expect(await told(2_000)).toBe(0);
    // A tab says so again every 25 seconds; one that stops is believed for 45.
    expect(await told(1_000 + ATTENTION_MS - 1)).toBe(0);
    expect(await told(1_000 + ATTENTION_MS + 1)).toBe(1);

    // A tab that goes to the back says so at once.
    await attend(db, "ada", "tab-1", true, 100_000);
    await attend(db, "ada", "tab-1", false, 101_000);
    expect(await told(102_000)).toBe(1);

    // Another tab that was never in front does not take away what the one in front said.
    await attend(db, "ada", "tab-1", true, 200_000);
    await attend(db, "ada", "tab-2", false, 201_000);
    expect(await told(202_000)).toBe(0);
    // And one person looking does not silence another's devices.
    await db.run(
      "INSERT INTO agents_thread_users (thread_id, user_id, role) VALUES ('t1', 'ben', 'watcher')",
    );
    await device(db, "ben", "https://push.example.net/send/ben");
    expect(await told(203_000)).toBe(1);
    expect(service.requests.at(-1)!.url).toBe(
      "https://push.example.net/send/ben",
    );
  });

  it("writes what a tab says of its person for someone with a device, and nothing for someone with none", async () => {
    const { db } = await deployment();
    const rows = () =>
      db.all<{ until: number; holder: string }>(
        "SELECT until, holder FROM agents_push_attention WHERE user_id = 'ada'",
      );
    // Nobody to leave alone: nothing is written, and the tab is told so.
    expect(await attendFor(db, "ada", "tab-1", true, 1_000)).toBe(false);
    expect(await rows()).toEqual([]);
    // Once they have a device, what the tab says is written.
    await device(db, "ada");
    expect(await attendFor(db, "ada", "tab-1", true, 26_000)).toBe(true);
    expect(await rows()).toEqual([
      { until: 26_000 + ATTENTION_MS, holder: "tab-1" },
    ]);
    // Another tab going to the back takes nothing away from the first.
    await attendFor(db, "ada", "tab-2", false, 27_000);
    expect(await rows()).toEqual([
      { until: 26_000 + ATTENTION_MS, holder: "tab-1" },
    ]);
    // The tab itself going to the back does.
    await attendFor(db, "ada", "tab-1", false, 28_000);
    expect(await rows()).toEqual([{ until: 0, holder: "tab-1" }]);
  });

  it("forgets a browser its push service no longer knows, and keeps one that only failed", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    await device(db, "ada");
    const endpoints = () => db.all("SELECT endpoint FROM agents_push_devices");
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: pushService(500).fetcher,
      }),
    ).toBe(0);
    expect(await endpoints()).toEqual([{ endpoint: ENDPOINT }]);
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: pushService(410).fetcher,
      }),
    ).toBe(0);
    expect(await endpoints()).toEqual([]);
  });

  it("never fails the thread it is about", async () => {
    const { db, platform, reported } = await deployment();
    await thread(db, "t1");
    await device(db, "ada");
    const broken = (async () => {
      throw new Error("the network is down");
    }) as unknown as typeof fetch;
    expect(
      await notifyThread(platform, "t1", working, done, { fetcher: broken }),
    ).toBe(0);
    await db.run("DROP TABLE agents_push_attention");
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: pushService().fetcher,
      }),
    ).toBe(0);
    expect(reported).toHaveLength(1);
  });

  it("moves a browser to whoever turns notifications on in it last, and forgets it only for its own person", async () => {
    const { db, platform } = await deployment();
    await thread(db, "t1");
    await thread(db, "t2", { owner: "ben" });
    const subscription = readSubscription(
      (await fakeBrowser()).subscription(ENDPOINT),
    )!;
    await registerDevice(db, "ada", subscription);
    await registerDevice(db, "ben", subscription);
    const service = pushService();
    expect(
      await notifyThread(platform, "t1", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
    expect(
      await notifyThread(platform, "t2", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
    await forgetDevice(db, "ada", ENDPOINT);
    expect(
      await notifyThread(platform, "t2", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(1);
    await forgetDevice(db, "ben", ENDPOINT);
    expect(
      await notifyThread(platform, "t2", working, done, {
        fetcher: service.fetcher,
      }),
    ).toBe(0);
  });

  it("sends a test to one browser of the person's own", async () => {
    const { db, platform } = await deployment();
    const browser = await device(db, "ada");
    const service = pushService();
    expect(await sendTestPush(platform, "ben", ENDPOINT, service.fetcher)).toBe(
      false,
    );
    expect(service.requests).toEqual([]);
    expect(await sendTestPush(platform, "ada", ENDPOINT, service.fetcher)).toBe(
      true,
    );
    expect(JSON.parse(await browser.read(service.requests[0]!.body))).toEqual({
      title: "Agents",
      body: "Notifications are on. This is what one looks like.",
      threadId: null,
    });
  });
});
