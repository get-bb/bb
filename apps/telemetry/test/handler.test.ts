import { describe, expect, it, vi } from "vitest";
import {
  type TelemetryBackend,
  createPostHogBackend,
} from "../src/backends.js";
import type { EventMirror } from "../src/clickhouse.js";
import {
  BATCH_PATH,
  type HandlerDeps,
  handleTelemetryRequest,
} from "../src/handler.js";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const INSTALL_ID = "0123456789abcdef0123456789abcdef";

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    name: "usage_counts",
    timestamp: "2026-11-29T00:00:00.000Z",
    properties: { provider: "codex", messages_sent: 3 },
    ...overrides,
  };
}

function request(
  body: unknown,
  init: { method?: string; path?: string; cf?: Record<string, string> } = {},
) {
  const req = new Request(`https://getbb.app${init.path ?? BATCH_PATH}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json" },
    ...(init.method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  if (init.cf !== undefined) Object.assign(req, { cf: init.cf });
  return req;
}

function deps(overrides: Partial<HandlerDeps> = {}) {
  const send = vi.fn<TelemetryBackend["send"]>().mockResolvedValue("stored");
  return {
    send,
    deps: {
      backend: { send },
      mirror: null,
      defer: () => {},
      rateLimiter: null,
      now: () => NOW,
      log: vi.fn(),
      ...overrides,
    } satisfies HandlerDeps,
  };
}

describe("telemetry handler", () => {
  it("passes a valid batch and its location to the backend", async () => {
    const { send, deps: handlerDeps } = deps();
    const first = event();
    const response = await handleTelemetryRequest(
      request(
        {
          v: 1,
          install_id: INSTALL_ID,
          common: { app_version: "0.51.0", platform: "darwin" },
          events: [first],
        },
        { cf: { country: "DE", city: "Berlin", continent: "EU" } },
      ),
      handlerDeps,
    );

    expect(response.status).toBe(204);
    expect(send).toHaveBeenCalledWith(
      {
        installId: INSTALL_ID,
        common: { app_version: "0.51.0", platform: "darwin" },
        events: [first],
      },
      {
        countryCode: "DE",
        region: null,
        regionCode: null,
        city: "Berlin",
        continent: "EU",
        timezone: null,
      },
    );
  });

  it("drops bad events but keeps the rest of the batch", async () => {
    const { send, deps: handlerDeps } = deps();
    const good = event();
    const response = await handleTelemetryRequest(
      request({
        v: 1,
        install_id: INSTALL_ID,
        events: [
          good,
          event({ name: "$identify" }),
          event({ properties: { $set: "x" } }),
          event({ properties: { nested: { a: 1 } } }),
          event({ timestamp: "2020-01-01T00:00:00.000Z" }),
          event({ id: "not-a-uuid" }),
        ],
      }),
      handlerDeps,
    );

    expect(response.status).toBe(204);
    expect(send.mock.calls[0]?.[0].events).toEqual([good]);
    expect(handlerDeps.log).toHaveBeenCalledWith(
      "dropped invalid telemetry events",
      { dropped: 5 },
    );
  });

  it.each([
    ["a wrong version", { v: 2, install_id: INSTALL_ID, events: [] }],
    ["a bad install id", { v: 1, install_id: "user@example.com", events: [] }],
    [
      "too many events",
      {
        v: 1,
        install_id: INSTALL_ID,
        events: Array.from({ length: 501 }, () => event()),
      },
    ],
  ])("rejects %s", async (_label, body) => {
    const { send, deps: handlerDeps } = deps();
    const response = await handleTelemetryRequest(request(body), handlerDeps);
    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("answers only POSTs to the batch path", async () => {
    const { deps: handlerDeps } = deps();
    expect(
      (
        await handleTelemetryRequest(
          request({}, { method: "GET" }),
          handlerDeps,
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handleTelemetryRequest(
          request({}, { path: "/api/telemetry/other" }),
          handlerDeps,
        )
      ).status,
    ).toBe(404);
  });

  it("asks the server to retry when rate limited or the backend is down", async () => {
    const body = { v: 1, install_id: INSTALL_ID, events: [event()] };
    const limited = deps({
      rateLimiter: { limit: async () => ({ success: false }) },
    });
    expect(
      (await handleTelemetryRequest(request(body), limited.deps)).status,
    ).toBe(429);
    expect(limited.send).not.toHaveBeenCalled();

    const down = deps();
    down.send.mockResolvedValue("retry");
    expect(
      (await handleTelemetryRequest(request(body), down.deps)).status,
    ).toBe(503);
    down.send.mockRejectedValue(new Error("network"));
    expect(
      (await handleTelemetryRequest(request(body), down.deps)).status,
    ).toBe(503);
  });
});

describe("ClickHouse mirror", () => {
  const body = { v: 1, install_id: INSTALL_ID, events: [event()] };

  it("gets a batch once the backend has stored it, without holding the reply", async () => {
    const write = vi.fn<EventMirror["write"]>().mockResolvedValue();
    const deferred: Promise<void>[] = [];
    const { deps: handlerDeps } = deps({
      mirror: { write },
      defer: (work) => deferred.push(work),
    });

    const response = await handleTelemetryRequest(
      request(body, { cf: { country: "DE" } }),
      handlerDeps,
    );

    expect(response.status).toBe(204);
    expect(deferred).toHaveLength(1);
    expect(write.mock.calls[0]?.[0].events).toEqual(body.events);
    expect(write.mock.calls[0]?.[1].countryCode).toBe("DE");
  });

  it("gets nothing the server will send again", async () => {
    const write = vi.fn<EventMirror["write"]>().mockResolvedValue();
    const defer = vi.fn();
    const down = deps({ mirror: { write }, defer });
    down.send.mockResolvedValue("retry");
    expect(
      (await handleTelemetryRequest(request(body), down.deps)).status,
    ).toBe(503);

    const limited = deps({
      mirror: { write },
      defer,
      rateLimiter: { limit: async () => ({ success: false }) },
    });
    expect(
      (await handleTelemetryRequest(request(body), limited.deps)).status,
    ).toBe(429);

    expect(write).not.toHaveBeenCalled();
    expect(defer).not.toHaveBeenCalled();
  });
});

describe("PostHog backend", () => {
  it("never receives the per-event thread and message events", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const backend = createPostHogBackend({
      host: "https://us.i.posthog.com",
      projectKey: "phc_test",
      fetch: fetchMock,
    });
    const location = {
      countryCode: null,
      region: null,
      regionCode: null,
      city: null,
      continent: null,
      timezone: null,
    };
    const counts = event();

    await backend.send(
      {
        installId: INSTALL_ID,
        common: {},
        events: [
          event({ name: "thread_created" }),
          counts,
          event({ name: "user_message_sent" }),
        ],
      },
      location,
    );
    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      batch: { uuid: string }[];
    };
    expect(sent.batch.map((item) => item.uuid)).toEqual([counts.id]);

    await expect(
      backend.send(
        {
          installId: INSTALL_ID,
          common: {},
          events: [event({ name: "thread_created" })],
        },
        location,
      ),
    ).resolves.toBe("stored");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends anonymous events with Cloudflare location and no IP", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const backend = createPostHogBackend({
      host: "https://us.i.posthog.com/",
      projectKey: "phc_test",
      fetch: fetchMock,
    });
    const sent = event();

    await expect(
      backend.send(
        {
          installId: INSTALL_ID,
          common: { app_version: "0.51.0" },
          events: [sent],
        },
        {
          countryCode: "JP",
          region: "Tokyo",
          regionCode: "13",
          city: "Tokyo",
          continent: "AS",
          timezone: "Asia/Tokyo",
        },
      ),
    ).resolves.toBe("stored");

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://us.i.posthog.com/batch/?ip=0");
    expect(JSON.parse(String(init?.body))).toEqual({
      api_key: "phc_test",
      batch: [
        {
          event: "usage_counts",
          distinct_id: INSTALL_ID,
          uuid: sent.id,
          timestamp: sent.timestamp,
          properties: {
            app_version: "0.51.0",
            provider: "codex",
            messages_sent: 3,
            $geoip_disable: true,
            $geoip_country_code: "JP",
            $geoip_country_name: "Japan",
            $geoip_continent_code: "AS",
            $geoip_subdivision_1_code: "13",
            $geoip_subdivision_1_name: "Tokyo",
            $geoip_city_name: "Tokyo",
            $geoip_time_zone: "Asia/Tokyo",
            $process_person_profile: false,
            $lib: "bb-telemetry",
          },
        },
      ],
    });
  });

  it("retries only on PostHog server errors and rate limits", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const backend = createPostHogBackend({
      host: "https://us.i.posthog.com",
      projectKey: "phc_test",
      fetch: fetchMock,
    });
    const batch = { installId: INSTALL_ID, common: {}, events: [event()] };
    const location = {
      countryCode: null,
      region: null,
      regionCode: null,
      city: null,
      continent: null,
      timezone: null,
    };
    for (const [status, result] of [
      [502, "retry"],
      [429, "retry"],
      [400, "stored"],
    ] as const) {
      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      await expect(backend.send(batch, location)).resolves.toBe(result);
    }
  });
});
