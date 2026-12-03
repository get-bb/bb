import { describe, expect, it, vi } from "vitest";
import type { TelemetryBatch } from "../src/batch.js";
import {
  type EventStore,
  type RetryQueue,
  clickHouseRows,
  createClickHouseMirror,
  createClickHouseStore,
  drainRetryBatch,
} from "../src/clickhouse.js";

const INSTALL_ID = "0123456789abcdef0123456789abcdef";
const LOCATION = {
  countryCode: "JP",
  region: "Tokyo",
  regionCode: "13",
  city: "Tokyo",
  continent: "AS",
  timezone: "Asia/Tokyo",
};
const NOWHERE = {
  countryCode: null,
  region: null,
  regionCode: null,
  city: null,
  continent: null,
  timezone: null,
};

function batch(events: number, padding = ""): TelemetryBatch {
  return {
    installId: INSTALL_ID,
    common: { app_version: "0.52.0", platform: "darwin", is_wsl: false },
    events: Array.from({ length: events }, (_unused, index) => ({
      id: crypto.randomUUID(),
      name: "user_message_sent",
      timestamp: `2026-12-03T10:00:${String(index % 60).padStart(2, "0")}.000Z`,
      properties: { provider: "codex", initiator: "user", padding },
    })),
  };
}

function failingStore(): EventStore {
  return { insert: vi.fn().mockRejectedValue(new Error("connection refused")) };
}

describe("ClickHouse rows", () => {
  it("carry the event, the install and its location, with properties as JSON text", () => {
    const sent = batch(1);
    const [row] = clickHouseRows(sent, LOCATION).map(
      (line) => JSON.parse(line) as Record<string, string>,
    );

    expect(row).toEqual({
      id: sent.events[0]?.id,
      install_id: INSTALL_ID,
      event: "user_message_sent",
      timestamp: "2026-12-03T10:00:00.000Z",
      common: JSON.stringify(sent.common),
      properties: JSON.stringify(sent.events[0]?.properties),
      country_code: "JP",
      region_code: "13",
      region: "Tokyo",
      city: "Tokyo",
      continent: "AS",
      timezone: "Asia/Tokyo",
    });
    expect(JSON.parse(clickHouseRows(sent, NOWHERE)[0] ?? "{}")).toMatchObject({
      country_code: "",
      city: "",
      timezone: "",
    });
  });
});

describe("ClickHouse store", () => {
  it("inserts rows as the ingest user and fails on anything but success", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 200 }))
      .mockResolvedValueOnce(
        new Response("Code: 241. Memory limit exceeded", { status: 500 }),
      );
    const store = createClickHouseStore({
      url: "https://telemetry-db.example",
      user: "ingest",
      password: "secret",
      fetch: fetchMock,
    });

    await store.insert('{"id":"a"}');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(new URL(String(url)).searchParams.get("query")).toBe(
      "INSERT INTO telemetry.events FORMAT JSONEachRow",
    );
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe('{"id":"a"}');
    expect(init?.headers).toMatchObject({
      "x-clickhouse-user": "ingest",
      "x-clickhouse-key": "secret",
    });

    await expect(store.insert('{"id":"b"}')).rejects.toThrow(
      "ClickHouse answered 500: Code: 241",
    );
  });
});

describe("ClickHouse mirror", () => {
  it("inserts a batch in one request and queues nothing", async () => {
    const insert = vi.fn<EventStore["insert"]>().mockResolvedValue();
    const sendBatch = vi.fn<RetryQueue["sendBatch"]>().mockResolvedValue({});
    const log = vi.fn();
    const sent = batch(3);

    await createClickHouseMirror({
      store: { insert },
      retryQueue: { sendBatch },
      log,
    }).write(sent, LOCATION);

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0]?.[0].split("\n")).toEqual(
      clickHouseRows(sent, LOCATION),
    );
    expect(sendBatch).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("queues every row when ClickHouse is down, in messages a queue accepts", async () => {
    const queued: string[][] = [];
    const sendBatch = vi.fn<RetryQueue["sendBatch"]>(async (messages) => {
      queued.push([...messages].map((message) => message.body));
      return {};
    });
    const sent = batch(500, "x".repeat(400));

    await createClickHouseMirror({
      store: failingStore(),
      retryQueue: { sendBatch },
      log: vi.fn(),
    }).write(sent, LOCATION);

    const bodies = queued.flat();
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.flatMap((body) => body.split("\n"))).toEqual(
      clickHouseRows(sent, LOCATION),
    );
    for (const body of bodies) {
      expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(
        96 * 1024,
      );
    }
    for (const group of queued) {
      expect(group.length).toBeLessThanOrEqual(100);
      expect(group.join("").length).toBeLessThanOrEqual(256 * 1024);
    }
  });

  it("never throws: without a queue, or with a broken one, it logs what was lost", async () => {
    const withoutQueue = vi.fn();
    await createClickHouseMirror({
      store: failingStore(),
      retryQueue: null,
      log: withoutQueue,
    }).write(batch(2), LOCATION);
    expect(withoutQueue).toHaveBeenCalledWith(
      "dropped events ClickHouse did not take",
      { events: 2, error: "Error: connection refused" },
    );

    const brokenQueue = vi.fn();
    await createClickHouseMirror({
      store: failingStore(),
      retryQueue: {
        sendBatch: vi.fn().mockRejectedValue(new Error("queue full")),
      },
      log: brokenQueue,
    }).write(batch(2), LOCATION);
    expect(brokenQueue).toHaveBeenCalledWith(
      "dropped events ClickHouse did not take",
      {
        events: 2,
        error: "Error: connection refused",
        queueError: "Error: queue full",
      },
    );
  });
});

describe("queued events", () => {
  function retryBatch(bodies: string[]) {
    return {
      messages: bodies.map((body) => ({ body })),
      ackAll: vi.fn(),
      retryAll: vi.fn(),
    };
  }

  it("are inserted together and acknowledged", async () => {
    const insert = vi.fn<EventStore["insert"]>().mockResolvedValue();
    const queued = retryBatch(['{"id":"a"}\n{"id":"b"}', '{"id":"c"}']);

    await drainRetryBatch(queued, { store: { insert }, log: vi.fn() });

    expect(insert).toHaveBeenCalledWith('{"id":"a"}\n{"id":"b"}\n{"id":"c"}');
    expect(queued.ackAll).toHaveBeenCalledTimes(1);
    expect(queued.retryAll).not.toHaveBeenCalled();
  });

  it("stay queued while ClickHouse is still down", async () => {
    const queued = retryBatch(['{"id":"a"}']);

    await drainRetryBatch(queued, { store: failingStore(), log: vi.fn() });

    expect(queued.retryAll).toHaveBeenCalledTimes(1);
    expect(queued.ackAll).not.toHaveBeenCalled();
  });
});
