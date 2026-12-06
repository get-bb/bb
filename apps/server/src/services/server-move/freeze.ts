import type { MiddlewareHandler } from "hono";
import { serverMovingError } from "./freeze-state.js";

const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
const SERVER_MOVE_ROUTE_PATTERN = /^\/api\/v1\/server\/move(?:\/|$)/u;
const CONNECT_CREDENTIAL_RPC_PATH =
  "/api/v1/plugins/bb-account/rpc/bb-account.v1.connectCredential";

export interface ServerMoveFreezeState {
  isFrozen(): boolean;
}

export function isServerMoveFreezeExempt(
  method: string,
  path: string,
): boolean {
  return (
    READ_METHODS.has(method) ||
    SERVER_MOVE_ROUTE_PATTERN.test(path) ||
    (method === "POST" && path === CONNECT_CREDENTIAL_RPC_PATH)
  );
}

export function serverMoveFreezeMiddleware(
  state: ServerMoveFreezeState,
): MiddlewareHandler {
  return async (context, next) => {
    if (
      state.isFrozen() &&
      !isServerMoveFreezeExempt(context.req.method, context.req.path)
    ) {
      throw serverMovingError();
    }
    await next();
  };
}

export function serverMoveWriteFreezeMiddleware(
  state: ServerMoveFreezeState,
): MiddlewareHandler {
  return async (_context, next) => {
    if (state.isFrozen()) {
      throw serverMovingError();
    }
    await next();
  };
}
