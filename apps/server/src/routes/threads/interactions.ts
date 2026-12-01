import {
  PLUGIN_INTERACTION_MAX_PAYLOAD_BYTES,
  type PendingInteractionResolution,
  type Thread,
} from "@bb/domain";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  resolveRequestSource,
  type RequestHeaderReader,
  type ResolvePluginRpcCaller,
} from "../../request-context.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";

const pendingInteractionIdSchema = z
  .string()
  .regex(/^pint_[23456789abcdefghijkmnpqrstuvwxyz]{10}$/);

function parsePendingInteractionId(rawInteractionId: string): string {
  const parsedInteractionId =
    pendingInteractionIdSchema.safeParse(rawInteractionId);
  if (!parsedInteractionId.success) {
    throw new ApiError(
      400,
      "invalid_request",
      "Invalid pending interaction id",
    );
  }
  return parsedInteractionId.data;
}

export function registerThreadInteractionRoutes(
  app: Hono,
  deps: AppDeps,
  plugins: { resolveRpcCaller: ResolvePluginRpcCaller },
): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.threads;

  const authorizeCaller = (
    context: RequestHeaderReader,
    args: {
      interactionId: string;
      resolution: PendingInteractionResolution | null;
      thread: Thread;
    },
  ): void => {
    const source = resolveRequestSource(context, plugins.resolveRpcCaller);
    deps.pendingInteractions.authorizeInteractionCaller({
      ...args,
      callerThreadId: source.kind === "cli" ? source.callerThreadId : null,
    });
  };

  get(routes.interactions, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      deps.pendingInteractions.listPendingThreadInteractions(thread.id),
    );
  });

  get(routes.interaction, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      deps.pendingInteractions.getThreadInteraction({
        threadId: thread.id,
        interactionId: parsePendingInteractionId(
          context.req.param("interactionId"),
        ),
      }),
    );
  });

  post(routes.resolveInteraction, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const interactionId = parsePendingInteractionId(
      context.req.param("interactionId"),
    );
    authorizeCaller(context, { interactionId, resolution: payload, thread });
    return context.json(
      deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId,
        resolution: payload,
      }),
    );
  });

  post(routes.respondToInteraction, async (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    if (
      Buffer.byteLength(JSON.stringify(payload.value), "utf8") >
      PLUGIN_INTERACTION_MAX_PAYLOAD_BYTES
    ) {
      throw new ApiError(
        413,
        "invalid_request",
        "Interaction response exceeds 64 KiB",
      );
    }
    const interactionId = parsePendingInteractionId(
      context.req.param("interactionId"),
    );
    authorizeCaller(context, { interactionId, resolution: null, thread });
    return context.json(
      await deps.pendingInteractions.respondToInteraction({
        threadId: thread.id,
        interactionId,
        value: payload.value,
      }),
    );
  });

  post(routes.cancelInteraction, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const interactionId = parsePendingInteractionId(
      context.req.param("interactionId"),
    );
    authorizeCaller(context, { interactionId, resolution: null, thread });
    return context.json(
      deps.pendingInteractions.cancelPluginInteraction({
        threadId: thread.id,
        interactionId,
        reason: "user",
      }),
    );
  });
}
