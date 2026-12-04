/**
 * What a caller may use (docs/protocol/2-calls.md, "What a caller may use"): the answer of
 * `GET /api/w/<workspace>/apis`, and the catalog as a caller may read it. Both are made from the
 * same rules the router checks (callers.ts `mayUse`), so that what is listed is what a call may
 * do: an item is listed when the calling app may use its API and the item is public, or private to
 * the calling app's own frame or backend; `holds` says whether this caller, as it calls now, has
 * the item's permission.
 */
import type { App, Catalog } from "./apps.ts";
import { usableServers } from "./apps.ts";
import { byToken, type Caller, type CallersShape } from "./callers.ts";
import { Refused } from "./errors.ts";

/** Whether `caller` may see `server`'s private items: only the serving app's frame and backend. */
const seesPrivate = (caller: Caller, server: App) =>
  !byToken(caller) && caller.appId === server.id;

const listed = (caller: Caller, server: App, item: { visibility: string }) =>
  item.visibility === "public" || seesPrivate(caller, server);

/** An item's permission, its title and whether the caller holds it, with the refusal if not. */
export const permissionOf = (
  callers: CallersShape,
  caller: Caller,
  server: App,
  item: { visibility: string; permission: string },
  what: string,
) => {
  const bundle = server.api!.permissions[item.permission];
  const refused = callers.mayUse(caller, server, item, what);
  return {
    permission: item.permission,
    ...(bundle === undefined ? {} : { permissionTitle: bundle.title }),
    holds: !(refused instanceof Refused),
    ...(refused instanceof Refused ? { refusal: refused.message } : {}),
  };
};

const described = (item: { description?: string }) =>
  item.description === undefined ? {} : { description: item.description };

/** The answer of `GET /api/w/<workspace>/apis`, for `caller`. */
export const apisFor = (
  callers: CallersShape,
  caller: Caller,
  callingApp: App,
  all: ReadonlyArray<App>,
  workspace: string,
) => ({
  workspace,
  caller: {
    via: caller.via,
    app: callingApp.id,
    member:
      caller.member === undefined
        ? null
        : {
            id: caller.member.id,
            name: caller.member.name,
            role: caller.member.role,
          },
  },
  apis: usableServers(callingApp, all)
    .sort((a, b) => a.api!.name.localeCompare(b.api!.name))
    .map((server) => {
      const api = server.api!;
      return {
        name: api.name,
        app: server.id,
        appName: server.name,
        ...described(api),
        catalog: `/api/w/${workspace}/catalog/${api.name}`,
        operations: Object.entries(api.operations)
          .filter(([, op]) => listed(caller, server, op))
          .map(([name, op]) => ({
            name,
            kind: op.kind,
            ...described(op),
            visibility: op.visibility,
            ...permissionOf(callers, caller, server, op, `${api.name}/${name}`),
            path: `/api/w/${workspace}/${api.name}/${name}`,
          })),
        topics: Object.entries(api.topics)
          .filter(([, topic]) => listed(caller, server, topic))
          .map(([name, topic]) => ({
            name,
            ...described(topic),
            visibility: topic.visibility,
            keyed: topic.keyed,
            ...permissionOf(
              callers,
              caller,
              server,
              topic,
              `${api.name}/${name}`,
            ),
          })),
        raw: api.raw
          .filter((route) => listed(caller, server, route))
          .map((route) => ({
            prefix: route.prefix,
            ...described(route),
            visibility: route.visibility,
            ...permissionOf(
              callers,
              caller,
              server,
              route,
              `${server.id}${route.prefix}`,
            ),
            path: `/api/w/${workspace}/raw/${server.id}${route.prefix}`,
          })),
      };
    }),
});

/**
 * An API's catalog as `caller` may read it: the file as written for the serving app's own frame
 * and backend; for any other caller, without its private operations, topics and raw routes, which
 * it could never call.
 */
export const catalogFor = (caller: Caller, server: App, api: Catalog) => {
  if (seesPrivate(caller, server)) return api.json;
  const json = api.json as Record<string, unknown>;
  const publicOnly = (items: unknown) =>
    Object.fromEntries(
      Object.entries(
        (items ?? {}) as Record<string, { visibility?: string }>,
      ).filter(([, item]) => item.visibility === "public"),
    );
  return {
    ...json,
    ...(json["operations"] === undefined
      ? {}
      : { operations: publicOnly(json["operations"]) }),
    ...(json["topics"] === undefined
      ? {}
      : { topics: publicOnly(json["topics"]) }),
    ...(json["raw"] === undefined
      ? {}
      : {
          raw: (json["raw"] as Array<{ visibility?: string }>).filter(
            (route) => route.visibility === "public",
          ),
        }),
  };
};
