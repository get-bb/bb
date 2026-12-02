/**
 * The whole platform as one Layer. Read bottom to top for start-up order; shutdown is the
 * reverse: the HTTP server stops, then the database closes.
 */
import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { createServer } from "node:http";
import { Access } from "./access.ts";
import { Auth } from "./auth.ts";
import { Db } from "./db.ts";
import { Members } from "./members.ts";
import { Routes } from "./routes.ts";
import { Settings } from "./settings.ts";

const Services = Members.layer.pipe(
  Layer.provideMerge(Access.layer),
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge(Db.layer),
);

const NodeServer = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return NodeHttpServer.layer(createServer, { host: settings.host, port: settings.port });
  }),
);

/** Needs `Settings`. */
export const Platform = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true,
}).pipe(Layer.provide(NodeServer), Layer.provideMerge(Services));
