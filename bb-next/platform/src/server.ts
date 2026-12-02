/**
 * The whole platform as one Layer. Read bottom to top for start-up order; shutdown is the
 * reverse: the HTTP server stops, the backends are stopped, then the databases close.
 */
import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { createServer } from "node:http";
import { Access } from "./access.ts";
import { Apps } from "./apps.ts";
import { Auth } from "./auth.ts";
import { Backends } from "./backends.ts";
import { Db } from "./db.ts";
import { ApiRoutes } from "./http/api.ts";
import { AuthRoutes } from "./http/auth.ts";
import { AppFiles, ShellPage } from "./http/files.ts";
import { Guard } from "./http/guard.ts";
import { ShellRoutes } from "./http/shell.ts";
import { Keys } from "./keys.ts";
import { Members } from "./members.ts";
import { Settings } from "./settings.ts";

export const Services = Backends.layer.pipe(
  Layer.provideMerge(Members.layer),
  Layer.provideMerge(Access.layer),
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge(Layer.mergeAll(Db.layer, Apps.layer, Keys.layer)),
);

const NodeServer = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return NodeHttpServer.layer(
      () => createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }),
      { host: settings.host, port: settings.port },
    );
  }),
);

const Routes = Layer.mergeAll(AuthRoutes, ShellRoutes, ApiRoutes, AppFiles, ShellPage, Guard);

/** Needs `Settings`. */
export const Platform = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true,
  // Defence in depth beside guard.ts: never treat `;` as the end of a path, never merge `//`.
  routerConfig: { useSemicolonDelimiter: false, ignoreDuplicateSlashes: false },
}).pipe(Layer.provide(NodeServer), Layer.provideMerge(Services));
