import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../../errors.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import {
  attachThreadEnvironment,
  detachThreadEnvironment,
  readThreadEnvironmentLinks,
} from "../../services/threads/thread-environment-links.js";
import type { AppDeps } from "../../types.js";

export function registerThreadEnvironmentRoutes(
  app: Hono,
  deps: AppDeps,
): void {
  const { get, post, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.threads;

  get(routes.environments, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(readThreadEnvironmentLinks(deps, thread.id));
  });

  post(routes.attachEnvironment, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      attachThreadEnvironment(deps, thread, payload.environmentId),
    );
  });

  del(routes.detachEnvironment, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      detachThreadEnvironment(deps, thread, context.req.param("environmentId")),
    );
  });
}
