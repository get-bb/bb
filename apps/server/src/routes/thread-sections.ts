import {
  createMemberThreadSection,
  createThreadSection,
  deleteMemberThreadSection,
  deleteThreadSection,
  listThreadSections,
  normalizeThreadSectionName,
  renameMemberThreadSection,
  renameThreadSection,
} from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import { memberOf, viewDeps } from "../services/access/access-check.js";

function requireSectionName(name: string): string {
  const normalized = normalizeThreadSectionName(name);
  if (!normalized) {
    throw new ApiError(400, "invalid_request", "Section name cannot be empty");
  }
  return normalized;
}

function throwDuplicateSectionName(): never {
  throw new ApiError(
    409,
    "section_name_conflict",
    "Section name already exists",
  );
}

export function registerThreadSectionRoutes(app: Hono, deps: AppDeps): void {
  const { del, get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.threadSections;

  // Sections are each person's own. The hub's usual message says what changed,
  // but a member's sections concern only that member's windows.
  const tellMember = (userId: string): void =>
    deps.hub.notifyPerson(userId, {
      type: "changed",
      entity: "project",
      id: PERSONAL_PROJECT_ID,
      changes: ["threads-changed"],
    });

  get(routes.list, (context) =>
    context.json(listThreadSections(viewDeps(context, deps).db)),
  );

  post(routes.create, (context, payload) => {
    const name = requireSectionName(payload.name);
    const userId = memberOf(context, deps.db);
    const result =
      userId === null
        ? createThreadSection(deps.db, deps.hub, { name })
        : createMemberThreadSection(deps.db, { userId, name });
    if (userId !== null) tellMember(userId);
    if (result.status === "duplicate") {
      throwDuplicateSectionName();
    }
    return context.json(result.section, 201);
  });

  patch(routes.update, (context, payload) => {
    const change = { id: payload.id, name: requireSectionName(payload.name) };
    const userId = memberOf(context, deps.db);
    const result =
      userId === null
        ? renameThreadSection(deps.db, deps.hub, change)
        : renameMemberThreadSection(deps.db, { userId, ...change });
    if (userId !== null) tellMember(userId);
    if (result.status === "not_found") {
      throw new ApiError(404, "section_not_found", "Section not found");
    }
    if (result.status === "duplicate") {
      throwDuplicateSectionName();
    }
    return context.json(result.result);
  });

  del(routes.delete, (context, payload) => {
    const userId = memberOf(context, deps.db);
    const result =
      userId === null
        ? deleteThreadSection(deps.db, deps.hub, { id: payload.id })
        : deleteMemberThreadSection(deps.db, { userId, id: payload.id });
    if (userId !== null) tellMember(userId);
    if (!result) {
      throw new ApiError(404, "section_not_found", "Section not found");
    }
    return context.json(result);
  });
}
