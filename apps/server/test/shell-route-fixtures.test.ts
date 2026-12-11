import { SHELL_DOCUMENT_FIXTURES } from "@bb/client-core/shell-route-fixtures";
import { Hono, type Context } from "hono";
import { describe, expect, it } from "vitest";

function mirrorServerRoutes(): Hono {
  const reply = (route: string) => async (context: Context) =>
    context.json({ route, path: context.req.path });
  const publicApi = new Hono();
  publicApi.get("/file-previews/:id/:filePath{.+}", reply("api"));
  const app = new Hono();
  app.get("/health", reply("root"));
  app.route("/api/v1", publicApi);
  app.use("/api/v1/*", reply("api"));
  app.get("*", reply("app"));
  return app;
}

describe("shell document fixtures against the server router", () => {
  const app = mirrorServerRoutes();
  const routed = SHELL_DOCUMENT_FIXTURES.filter(
    (fixture) => fixture.route !== null,
  );

  it.each(routed)(
    "routes $href to $route with Hono's own path",
    async ({ href, canonical, route }) => {
      const response = await app.request(new Request(href));
      expect(await response.json()).toEqual({ route, path: canonical });
    },
  );
});
