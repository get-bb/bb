import { roleAllows, type AccessRole } from "@bb/domain";
import { publicApiRoutes } from "@bb/server-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  needOfRoute,
  routeNeeds,
  type Need,
  type RouteNeed,
} from "../../src/services/access/route-needs.js";
import {
  addPerson,
  agentOf,
  give,
  type TestCaller,
} from "../helpers/people.js";
import { seedThreadFixture } from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

interface Route {
  name: string;
  method: string;
  path: string;
  need: RouteNeed;
}

function listRoutes(routes: object, needs: object, prefix = ""): Route[] {
  return Object.entries(routes).flatMap(([key, route]) => {
    const need = (needs as Record<string, unknown>)[key];
    if (typeof route.path === "string")
      return [
        {
          name: prefix + key,
          method: String(route.method).toUpperCase(),
          path: route.path,
          need: need as RouteNeed,
        },
      ];
    return listRoutes(route, need as object, `${prefix}${key}.`);
  });
}

const routes = listRoutes(publicApiRoutes, routeNeeds);
let server: RunningTestServer;
let ids: Record<Need["on"], string>;
const callers: Partial<Record<AccessRole | "stranger" | "agent", TestCaller>> =
  {};

beforeAll(async () => {
  server = await startTestServer();
  const { environment, host, project, thread } = seedThreadFixture(server);
  ids = {
    thread: thread.id,
    project: project.id,
    "project-of-thread": project.id,
    environment: environment.id,
    host: host.id,
    terminal: "term_missing",
    server: "x",
  };
  callers.stranger = addPerson(server, "Stranger");
  for (const role of ["viewer", "editor", "admin"] as const) {
    const person = addPerson(server, role);
    give(server.db, person.id, "project", project.id, role);
    callers[role] = person;
  }
  // The agent of a thread that the stranger can write to, and so an agent that
  // reaches nothing else.
  const own = seedThreadFixture(server).thread;
  give(
    server.db,
    (callers.stranger as unknown as { id: string }).id,
    "thread",
    own.id,
    "editor",
  );
  callers.agent = agentOf(server, own.id);
});

afterAll(async () => {
  await server.close();
});

function put(body: Record<string, unknown>, path: string, value: string): void {
  const parts = path.split(".");
  const last = parts.pop()!;
  let at = body;
  for (const part of parts) at = (at[part] ??= {}) as Record<string, unknown>;
  at[last] = value;
}

function request(route: Route): { path: string; body: object } {
  const body: Record<string, unknown> = { filler: true };
  const query = new URLSearchParams();
  let path = route.path;
  if (typeof route.need !== "string")
    for (const need of route.need) {
      if (need.from === undefined) continue;
      if ("param" in need.from)
        path = path.replace(
          new RegExp(`:${need.from.param}(\\{[^}]*\\})?(?=/|$)`, "u"),
          ids[need.on],
        );
      else if ("query" in need.from) query.set(need.from.query, ids[need.on]);
      else put(body, need.from.body, ids[need.on]);
    }
  path = path.replaceAll(/:[a-zA-Z]+(\{[^}]*\})?/gu, "x");
  return { path: query.size === 0 ? path : `${path}?${query}`, body };
}

const refused = (answer: { status: number; body: { code?: string } }) =>
  (answer.status === 403 && answer.body.code === "access_denied") ||
  (answer.status === 404 && /_not_found$/u.test(answer.body.code ?? ""));

const guarded = routes.filter(
  ({ need }) => need === "owner" || typeof need !== "string",
);

describe("every route", () => {
  it("has an answer, and one that is not listed is for the owner", () => {
    expect(routes.length).toBeGreaterThan(200);
    for (const { method, need, path } of routes)
      expect(needOfRoute(method, path)).toEqual(need);
    expect(needOfRoute("POST", "/something/new")).toBe("owner");
  });

  it.each(guarded)(
    "$method $path refuses a stranger and an agent they can write to",
    async (route) => {
      const { body, path } = request(route);
      for (const caller of [callers.stranger!, callers.agent!]) {
        const answer = await caller.call(route.method, path, body);
        expect(refused(answer), JSON.stringify(answer)).toBe(true);
      }
    },
  );

  it.each(guarded)(
    "$method $path takes the role it asks for",
    async (route) => {
      const { body, path } = request(route);
      const needed =
        typeof route.need === "string"
          ? null
          : route.need
              // Whoever is Editor of a project is one on the shared machines.
              .filter(({ on }) => on !== "host" && on !== "server");
      if (needed?.length === 0) return;
      for (const role of ["viewer", "editor", "admin"] as const) {
        const enough =
          needed !== null &&
          needed.every((need) => roleAllows(role, need.role));
        if (enough) continue;
        const answer = await callers[role]!.call(route.method, path, body);
        expect(refused(answer), `${role}: ${JSON.stringify(answer)}`).toBe(
          true,
        );
      }
    },
  );
});
