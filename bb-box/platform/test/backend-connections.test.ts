/**
 * A backend may close a connection once it has answered on it (one refusing an upload does, so
 * that the rest is not sent). The platform's next request to it, on a raw or an open route,
 * must not be sent on that connection: it would be cut, and answered "The app's backend did not
 * answer." The `closer` fixture closes its connection 100 ms after answering; a request sent
 * meanwhile, answered after 300 ms, must be answered by the backend.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  fixture,
  raw,
  type Running,
  withTwo,
} from "./platform.ts";

let platform: Running;
let path: (route: string) => string;
let headers: Record<string, string>;

beforeAll(async () => {
  const two = await withTwo({ apps: appsDir(fixture("apps", "closer")) });
  platform = two.platform;
  await platform.waitFor(/\[closer\] ready/);
  headers = { authorization: `Bearer ${await two.ada.frameToken("closer")}` };
  path = (route) => `/api/w/${two.workspace}/raw/closer/r${route}`;
});
afterAll(cleanUp);

test.each([
  ["raw", () => path, () => headers],
  ["open", () => (route: string) => `/open/closer/o${route}`, () => ({})],
] as const)(
  "the %s route's request is not sent on a connection the backend closes after answering",
  async (_kind, pathOf, headersOf) => {
    for (let i = 0; i < 3; i++) {
      const first = await raw(
        platform.port,
        "GET",
        pathOf()("/close-later"),
        headersOf(),
      );
      expect(first.status).toBe(200);
      const second = await raw(
        platform.port,
        "GET",
        pathOf()("/slow"),
        headersOf(),
      );
      expect(
        { status: second.status, body: second.body },
        `round ${i}`,
      ).toEqual({
        status: 200,
        body: { path: "/slow" },
      });
    }
  },
);
