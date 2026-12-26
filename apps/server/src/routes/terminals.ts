import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import type { AppDeps } from "../types.js";

export function registerTerminalRoutes(app: Hono, deps: AppDeps): void {
  const { get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.terminals;

  get(routes.list, async (context, query) => {
    const sessions = await deps.terminalSessions.listTerminals({ query });
    return context.json({ sessions });
  });

  post(routes.create, async (context, payload) => {
    const session = await deps.terminalSessions.createTerminal({ payload });
    return context.json(session, 201);
  });

  get(routes.get, async (context) => {
    const session = await deps.terminalSessions.getTerminal({
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  patch(routes.update, async (context, payload) => {
    const session = await deps.terminalSessions.renameTerminal({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  post(routes.restart, async (context) => {
    const session = await deps.terminalSessions.restartTerminal({
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session, 201);
  });

  post(routes.close, async (context, payload) => {
    const session = await deps.terminalSessions.closeTerminal({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  post(routes.input, async (context, payload) => {
    const session = await deps.terminalSessions.sendTerminalInput({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  post(routes.resize, async (context, payload) => {
    const session = await deps.terminalSessions.resizeTerminal({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  get(routes.output, async (context, query) => {
    const output = await deps.terminalSessions.readTerminalOutput({
      query,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(output);
  });
}
