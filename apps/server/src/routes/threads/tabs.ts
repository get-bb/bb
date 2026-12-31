import {
  getStoredThreadTabs,
  replaceMemberThreadTabs,
  replaceStoredThreadTabs,
} from "@bb/db";
import {
  publicApiRoutes,
  threadTabsSchema,
  typedRoutes,
  type PublicApiSchema,
  type ThreadTab,
  type ThreadTabsResponse,
  type ThreadTabsWireResponse,
} from "@bb/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../../errors.js";
import { memberOf, viewDeps } from "../../services/access/access-check.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import type { AppDeps } from "../../types.js";

type WireThreadTab = ThreadTabsWireResponse["tabs"][number];

function toWireThreadTab(tab: ThreadTab): WireThreadTab {
  if (tab.kind === "host-file-preview") {
    const { hostId, ...rest } = tab;
    return hostId === null ? rest : tab;
  }
  if (
    tab.kind === "plugin-panel" &&
    tab.fileOpenerOwner?.kind === "host-file-preview"
  ) {
    const { hostId, ...owner } = tab.fileOpenerOwner;
    return hostId === null ? { ...tab, fileOpenerOwner: owner } : tab;
  }
  return tab;
}

function toWireThreadTabsResponse(
  response: ThreadTabsResponse,
): ThreadTabsWireResponse {
  return {
    revision: response.revision,
    tabs: response.tabs.map(toWireThreadTab),
  };
}

function readThreadTabs(deps: AppDeps, threadId: string): ThreadTabsResponse {
  const stored = getStoredThreadTabs(deps.db, threadId);
  if (!stored) {
    return { revision: 0, tabs: [] };
  }

  const parsedJson: unknown = JSON.parse(stored.tabsJson);
  return {
    revision: stored.revision,
    tabs: threadTabsSchema.parse(parsedJson),
  };
}

export function registerThreadTabRoutes(app: Hono, deps: AppDeps): void {
  const { get, put } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.threads;

  get(routes.tabs, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    return context.json(
      toWireThreadTabsResponse(
        readThreadTabs(viewDeps(context, deps), thread.id),
      ),
    );
  });

  put(routes.updateTabs, (context, payload) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));
    const userId = memberOf(context, deps.db);
    const change = {
      expectedRevision: payload.expectedRevision,
      tabsJson: JSON.stringify(payload.tabs),
      threadId: thread.id,
    };
    const result =
      userId === null
        ? replaceStoredThreadTabs(deps.db, change)
        : replaceMemberThreadTabs(deps.db, { userId, ...change });
    if (result.outcome === "conflict") {
      throw new ApiError(
        409,
        "thread_tabs_conflict",
        "Thread tabs changed on another client",
        { details: { currentRevision: result.revision } },
      );
    }
    if (userId === null) deps.hub.notifyThread(thread.id, ["tabs-changed"]);
    else deps.hub.notifyPersonOfThread(userId, thread.id, ["tabs-changed"]);
    return context.json(
      toWireThreadTabsResponse({
        revision: result.revision,
        tabs: payload.tabs,
      }),
    );
  });
}
