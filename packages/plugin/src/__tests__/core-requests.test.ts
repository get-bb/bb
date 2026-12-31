import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import { Http, Interactions, Mentions, Server } from "../index.js";
import { definePlugin } from "../server.js";
import { startWith } from "./core-calls.js";

it("answers HTTP and WebSocket requests, and shares its paths with V1", async () => {
  const { bb, harness } = createFakePluginHost();
  let late: (() => void) | undefined;
  const plugin = await startPlugin(
    definePlugin({
      inject: [Http],
      apply(ctx) {
        const { caller, route, websocket } = ctx.http;
        route("get", "/current", (context) => context.json(caller(context)), {
          oauthScope: "read",
        });
        expect(() =>
          route("GET", "/bad", () => new Response(), {
            auth: "token",
            oauthScope: "read",
          }),
        ).toThrow("needs auth");
        websocket(
          "/events",
          () => ({ onMessage: (socket, data) => socket.send(data) }),
          { auth: "token" },
        );
        late = () => route("GET", "/late", () => new Response());
      },
    }),
    { bb },
  );
  const { httpRoutes, websocketRoutes } = harness.registrations;
  expect(() => bb.http.route("GET", "/current", () => new Response())).toThrow(
    "already registered",
  );
  expect(httpRoutes).toMatchObject([
    { method: "GET", path: "/current", auth: "local", oauthScope: "read" },
  ]);
  expect(websocketRoutes).toMatchObject([{ path: "/events", auth: "token" }]);
  const machine = { kind: "machine" as const, hostId: "h" };
  const response = await harness.fetchHttp("GET", "/current", {
    experimental_caller: machine,
  });
  expect(await response.json()).toEqual(machine);
  const socket = await harness.experimental_openWebSocket("/events");
  await socket.receive("ok");
  expect(socket.sent).toEqual(["ok"]);
  await plugin.stop();
  expect(late).toThrow(expect.objectContaining({ name: "AbortError" }));
  expect(httpRoutes).toHaveLength(1);
});

it("says where the server runs, until the plugin stops", async () => {
  const { bb, ctx, stop } = await startWith([Server], {
    appUrl: "https://bb.test",
    dataDir: "/data",
  });
  const { server } = ctx;
  const read = () => [server.appUrl, server.dataDir, server.loopbackBaseUrl];
  expect(read()).toEqual([
    "https://bb.test",
    "/data",
    bb.server.loopbackBaseUrl,
  ]);
  await stop();
  for (const key of ["appUrl", "dataDir", "loopbackBaseUrl"] as const)
    expect(() => server[key], key).toThrow();
});

describe("a question to the user", () => {
  const form = {
    id: "one",
    input: z.object({ name: z.string() }),
    output: z.string().transform(async (value) => Number(value)),
  };
  const options = { threadId: "t", title: "Choose" };
  async function asking() {
    const { ctx, harness, stop } = await startWith([Interactions]);
    const { request } = ctx.interactions;
    const shown = async () => {
      await vi.waitFor(() =>
        expect(harness.pendingInteractions).toHaveLength(1),
      );
      return harness.pendingInteractions[0]!;
    };
    return { harness, request, shown, stop };
  }

  it("shows what was asked at that moment, and gives the checked answer", async () => {
    const { harness, request, shown } = await asking();
    const input = { name: "original" };
    const answer = request(form, input, {
      ...options,
      describeSubmission: (value) => ({ title: value.toFixed(2) }),
    });
    input.name = "changed";
    const pending = await shown();
    expect(pending).toMatchObject({
      ...options,
      rendererId: "one",
      payload: { name: "original" },
    });
    expect(await pending.describeSubmission?.("4")).toEqual({ title: "4.00" });
    expect(await pending.describeSubmission?.(4)).toEqual({});
    harness.submitInteraction(pending.id, "4");
    expect(await answer).toEqual({ outcome: "submitted", value: 4 });
  });

  it("refuses a wrong question and a wrong answer", async () => {
    const { harness, request, shown } = await asking();
    await expect(request(form, { name: 1 } as never, options)).rejects.toThrow(
      "Invalid interaction input",
    );
    expect(harness.pendingInteractions).toEqual([]);
    const answer = expect(
      request(form, { name: "ok" }, options),
    ).rejects.toMatchObject({ name: "InteractionResponseError" });
    harness.submitInteraction((await shown()).id, false);
    await answer;
  });

  it("tells a caller that left from a person who said no and a plugin that stopped", async () => {
    const { harness, request, shown, stop } = await asking();
    const ask = (signal?: AbortSignal) =>
      request(form, { name: "ok" }, { ...options, ...(signal && { signal }) });
    const cancelled = (reason: string) => ({ outcome: "cancelled", reason });

    const caller = new AbortController();
    const first = ask(caller.signal);
    await shown();
    caller.abort();
    expect(await first).toEqual(cancelled("request-aborted"));
    expect(await ask(caller.signal)).toEqual(cancelled("request-aborted"));

    const second = ask();
    harness.cancelInteraction((await shown()).id);
    expect(await second).toEqual(cancelled("user"));

    const third = ask();
    await shown();
    await stop();
    expect(await third).toEqual(cancelled("plugin-disposed"));
    expect(await ask()).toEqual(cancelled("plugin-disposed"));
    expect(harness.pendingInteractions).toEqual([]);
  });
});

it("looks up mentions for as long as the person types and the plugin runs", async () => {
  const { ctx, harness, stop } = await startWith([Mentions]);
  const images = [
    { type: "image", url: "https://example.org/image.png" },
  ] as const;
  let lookup: AbortSignal | undefined;
  expect(() =>
    Reflect.apply(ctx.mentions.register, null, [{ id: "item", label: "Item" }]),
  ).toThrow("search and resolve");
  ctx.mentions.register({
    id: "item",
    label: "Item",
    search({ query, signal }) {
      lookup = signal;
      return [{ id: "a", title: query }];
    },
    resolve: (id) => ({ context: id, ...(id === "a" ? { images } : {}) }),
  });
  const [provider] = harness.registrations.mentionProviders;
  const typing = new AbortController();
  const search = () =>
    provider!.search({
      trigger: "@",
      query: "name",
      threadId: null,
      projectId: null,
      experimental_signal: typing.signal,
    });
  expect(await search()).toEqual([{ id: "a", title: "name" }]);
  expect(await provider!.resolve("a")).toEqual({
    context: "a",
    experimental_images: images,
  });
  expect(await provider!.resolve("b")).toEqual({ context: "b" });
  typing.abort();
  expect(lookup?.aborted).toBe(true);
  await expect(search()).rejects.toMatchObject({ name: "AbortError" });
  await stop();
  await expect(provider!.resolve("a")).rejects.toMatchObject({
    name: "AbortError",
  });
});
