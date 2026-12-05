/**
 * The platform binds its port before opening the stores or starting apps. Once the services
 * are ready, the front door and HTTP routes take over the listener. On shutdown the front door
 * closes the routes and stops the backends before the databases close.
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
import { CannotStart } from "./errors.ts";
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
export const Platform = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    // Claim the real listener first, not a probe that releases the port. A failed start
    // must not remove versions from the database while another process holds the port.
    const server = createServer({
      // The front door sets its own deadlines. Node must not cut an NDJSON publish short.
      requestTimeout: 0,
      headersTimeout: 10_000,
    });
    const nodeServer = NodeHttpServer.layer(() => server, {
      host: settings.host,
      port: settings.port,
    }).pipe(
      Layer.tapError(({ cause }) => {
        const error = cause as NodeJS.ErrnoException;
        const message =
          error.code === "EADDRINUSE"
            ? `Port ${settings.port} is in use by another program. ` +
              "Start with --port <n> (or PORT=<n>) to use another."
            : `Port ${settings.port} on ${settings.host} cannot be used (${error.code ?? error.message}).`;
        return Effect.die(new CannotStart(message));
      }),
      Layer.orDie,
    );
    const door = Layer.effectDiscard(
      Effect.gen(function* () {
        const front = yield* FrontDoor;
        yield* Effect.sync(() => front.install(server));
      }),
    );
    return HttpRouter.serve(Routes, {
      disableLogger: true,
      disableListenLog: true,
      // Match route text literally: case-sensitive, nothing decoded or normalised, `;` an ordinary
      // character. With guard.ts, a path means the same to every check and every route.
      routerConfig: FindMyWay.strictConfig,
    }).pipe(
      Layer.provide(door),
      Layer.provideMerge(Services),
      Layer.provide(nodeServer),
    );
  }),
);
