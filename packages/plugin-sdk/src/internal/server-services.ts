import type {
  BbPluginApi,
  PluginHttpHandler,
  PluginHttpAuthMode,
} from "@get-bb/plugin-sdk";

type Routes = BbPluginApi["http"];
export interface HttpRouteOptions {
  /** Who may call the route. */
  auth?: PluginHttpAuthMode;
  /** With `auth: "local"`: also accept an access token with this OAuth scope. */
  oauthScope?: string;
}
export interface Http {
  route(
    method: string,
    path: string,
    handler: PluginHttpHandler,
    options?: {
      auth?: PluginHttpAuthMode;
      oauthScope?: string;
      /** Who else may call it with auth "local". Only the owner without it. */
      access?: "everyone";
    },
  ): void;
  caller: Routes["experimental_caller"];
  websocket: Routes["experimental_websocket"];
}

export interface Server {
  readonly appUrl: string | null;
  readonly loopbackBaseUrl: string;
  readonly dataDir: string;
}

export function httpService(routes: Routes, signal: AbortSignal): Http {
  return {
    route(method, path, handler, options) {
      signal.throwIfAborted();
      const { auth, oauthScope, access } = options ?? {};
      routes.route(method, path, handler, {
        auth,
        ...(access === undefined ? {} : { access }),
        experimental_oauthScope: oauthScope,
      });
    },
    caller(context) {
      signal.throwIfAborted();
      return routes.experimental_caller(context);
    },
    websocket(path, handler, options) {
      signal.throwIfAborted();
      routes.experimental_websocket(path, handler, options);
    },
  };
}

export function serverService(
  info: BbPluginApi["server"],
  signal: AbortSignal,
): Server {
  return {
    get appUrl() {
      signal.throwIfAborted();
      return info.experimental_appUrl;
    },
    get loopbackBaseUrl() {
      signal.throwIfAborted();
      return info.loopbackBaseUrl;
    },
    get dataDir() {
      signal.throwIfAborted();
      return info.experimental_dataDir;
    },
  };
}
