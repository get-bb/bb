import { expect, expectTypeOf, it } from "vitest";
import { definePlugin, testFactory } from "../../next.js";
import { createFakePluginHost } from "../index.js";

it("uses one HTTP registrar for both entry styles and restricts the grant to routes", async () => {
  const { bb, harness } = createFakePluginHost();
  let stale: () => void = () => {};
  await testFactory(
    definePlugin({
      inject: ["http"],
      apply(ctx) {
        expect(ctx).not.toHaveProperty("server");
        expect(ctx).not.toHaveProperty("legacy");
        const { route, caller, websocket } = ctx.http;
        route("get", "/current", (c) => c.json(caller(c)), {
          oauthScope: "read",
        });
        expect(() =>
          route("GET", "/bad", () => new Response(), {
            auth: "token",
            oauthScope: "read",
          }),
        ).toThrow(/needs auth/);
        stale = () => route("GET", "/late", () => new Response());
        websocket(
          "/events",
          () => ({
            onMessage(socket, data) {
              socket.send(data);
            },
          }),
          { auth: "token" },
        );
      },
    }),
  )(bb);
  expect(() => bb.http.route("GET", "/current", () => new Response())).toThrow(
    /already registered/,
  );
  expect(harness.registrations.httpRoutes[0]).toMatchObject({
    method: "GET",
    auth: "local",
    oauthScope: "read",
  });
  const identity = { kind: "machine" as const, hostId: "h" };
  const response = await harness.fetchHttp("GET", "/current", {
    experimental_caller: identity,
  });
  expect(await response.json()).toEqual(identity);
  expect(harness.registrations.websocketRoutes[0]).toMatchObject({
    auth: "token",
  });
  const socket = await harness.experimental_openWebSocket("/events");
  await socket.receive("ok");
  expect(socket.sent).toEqual(["ok"]);
  await harness.dispose();
  expect(socket.readyState).toBe(3);
  expect(stale).toThrow();
});
it("projects only server information and revokes saved reads on disposal", async () => {
  const { bb, harness } = createFakePluginHost({ dataDir: "/data" });
  let read: () => string = () => "";
  await testFactory(
    definePlugin({
      inject: { info: "@bb/server" },
      apply(ctx) {
        expect(ctx).not.toHaveProperty("http");
        expectTypeOf(ctx.info).not.toHaveProperty("tunnelMarker");
        expect(Object.keys(ctx.info).sort()).toEqual([
          "appUrl",
          "dataDir",
          "loopbackBaseUrl",
        ]);
        expect(ctx.info.appUrl).toBeNull();
        expect(ctx.info.dataDir).toBe("/data");
        read = () => ctx.info.loopbackBaseUrl;
      },
    }),
  )(bb);
  expect(read()).toBe(bb.server.loopbackBaseUrl);
  await harness.dispose();
  expect(read).toThrow();
});
