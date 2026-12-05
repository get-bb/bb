import { afterEach, expect, test } from "vitest";
import { appsDir, cleanUp, fixture, Person, withTwo } from "./platform.ts";
afterEach(cleanUp);
test("Home reads only the declared query as browser UI for the current member", async () => {
  const { platform, ada, bea } = await withTwo({
    apps: appsDir(fixture("apps", "home-list")),
  });
  await platform.waitFor(/\[home-list\] ready/);
  const path = "/shell/items/home-list";
  expect((await ada.call("POST", path)).body).toEqual({
    items: [
      { label: "Ada", detail: "browser via box", path: "/", updatedAt: 0 },
    ],
  });
  expect(
    (await bea.call("POST", path, { member: "Ada", operation: "list" })).status,
  ).toBe(403);
  expect((await new Person(platform.url).call("POST", path)).status).toBe(401);
  expect((await ada.from("null").call("POST", path)).status).toBe(403);
  expect((await ada.call("POST", "/shell/token", { app: "box" })).status).toBe(
    404,
  );
});
