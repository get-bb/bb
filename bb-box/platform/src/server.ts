/**
 * The whole platform as one Layer. Read bottom to top for start-up order; shutdown is the
 * reverse: the HTTP server stops, the backends are stopped, then the databases close. The apps
 * are put in place last (installs.ts), once everything that follows them is listening.
 */
import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { FindMyWay, HttpRouter } from "effect/http";
import { createServer } from "node:http";
import { Access } from "./access.ts";
import { Apps } from "./apps.ts";
import { Auth } from "./auth.ts";
import { Backends } from "./backends.ts";
import { Box } from "./box/box.ts";
import { Calls } from "./calls.ts";
import { Callers } from "./callers.ts";
import { Db } from "./db.ts";
import { ApiRoutes } from "./http/api.ts";
import { AuthRoutes } from "./http/auth.ts";
import { AppFiles, ShellPage } from "./http/files.ts";
import { Guard } from "./http/guard.ts";
import { McpRoutes } from "./http/mcp.ts";
import { OAuthRoutes } from "./http/oauth.ts";
import { ShellRoutes } from "./http/shell.ts";
import { Installs } from "./installs.ts";
import { Keys } from "./keys.ts";
import { GitDoor } from "./git.ts";
import { FrontDoor } from "./live/front.ts";
import { Hub } from "./live/hub.ts";
import { Members } from "./members.ts";
import { OAuth } from "./oauth.ts";
import { PersonalTokens } from "./personal-tokens.ts";
import { Settings } from "./settings.ts";
import { AgentTokens } from "./tokens.ts";

export const Services = Layer.mergeAll(Calls.layer, GitDoor.layer).pipe(
  Layer.provideMerge(Box.layer),
  Layer.provideMerge(Installs.layer),
  Layer.provideMerge(FrontDoor.layer),
  Layer.provideMerge(Layer.mergeAll(Backends.layer, Hub.layer)),
  Layer.provideMerge(Callers.layer),
  Layer.provideMerge(
    Layer.mergeAll(AgentTokens.layer, PersonalTokens.layer, OAuth.layer),
  ),
  Layer.provideMerge(Members.layer),
  Layer.provideMerge(Access.layer),
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge(Layer.mergeAll(Db.layer, Apps.layer, Keys.layer)),
);

const NodeServer = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    const front = yield* FrontDoor;
    return NodeHttpServer.layer(
      () => {
        // Node's request timeout counts to the end of the body, which an ndjson publish may
        // never reach; the front door sets the same 30 seconds on every other request.
        const server = createServer({
          requestTimeout: 0,
          headersTimeout: 10_000,
        });
        front.install(server);
        return server;
      },
      { host: settings.host, port: settings.port },
    );
  }),
);

const Routes = Layer.mergeAll(
  AuthRoutes,
  ShellRoutes,
  ApiRoutes,
  McpRoutes,
  OAuthRoutes,
  AppFiles,
  ShellPage,
  Guard,
);

/** Needs `Settings`. */
export const Platform = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true,
  // Match route text literally: case-sensitive, nothing decoded or normalised, `;` an ordinary
  // character. With guard.ts, a path means the same to every check and every route.
  routerConfig: FindMyWay.strictConfig,
}).pipe(Layer.provide(NodeServer), Layer.provideMerge(Services));
