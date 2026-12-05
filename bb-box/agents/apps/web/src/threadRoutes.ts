import { scopeThreadRef } from "~/model/environment";
import type { EnvironmentShellStatus } from "./state/shell";
import type { EnvironmentThreadState } from "~/model/state/threads";
import type { ScopedThreadRef, ThreadId } from "@bb-box/agents-shared/types";
import type { DraftId } from "./composerDraftStore";

export type ThreadRouteTarget =
  | {
      kind: "server";
      threadRef: ScopedThreadRef;
    }
  | {
      kind: "draft";
      draftId: DraftId;
    };

type DraftThreadRouteState = {
  threadId: ThreadId;
  promotedTo?: ScopedThreadRef | null;
};

/**
 * `archived`: there, but archived (the shell no longer lists it). agents: its creator opens it,
 * marked archived; anyone else is told it is not here.
 */
export type ThreadRouteRenderState =
  | "loading"
  | "ready"
  | "missing"
  | "archived";

export function isThreadRouteSnapshotAuthoritative(
  status: EnvironmentShellStatus | null | undefined,
): boolean {
  return status === "live";
}

/**
 * How a thread the shell does not list loads: its status, and once its own state is held, whether
 * its summary says it is archived.
 */
export type UnlistedThreadDetail = EnvironmentThreadState & {
  readonly held?: { readonly archived: boolean };
};

export function resolveThreadRouteRenderState(input: {
  bootstrapComplete: boolean;
  serverThreadExists: boolean;
  unlistedThreadDetail: UnlistedThreadDetail;
  draftThreadExists: boolean;
}): ThreadRouteRenderState {
  if (input.draftThreadExists || input.serverThreadExists) {
    return "ready";
  }
  if (!input.bootstrapComplete) {
    return "loading";
  }
  if (input.unlistedThreadDetail.status === "deleted") {
    return "missing";
  }
  // Shell membership can lag a new thread; its detail decides.
  const held = input.unlistedThreadDetail.held;
  if (held === undefined) {
    return "loading";
  }
  return held.archived ? "archived" : "ready";
}

/**
 * agents: what the route knows of a thread the shell does not list, as one a teammate may
 * have shared: not asked ("none"), being asked (`ThreadRows.open`), theirs to read, or not.
 */
export type TeammateThreadAnswer = "none" | "asking" | "readable" | "no-access";

/**
 * agents: whether the route follows a thread the shell does not list, for its own detail.
 * Only one known to be theirs to read: the person's own or one in their people list ("write",
 * "read"), or one the teammate check found readable. Following one not known first subscribes
 * to its topic, which the platform refuses for a thread that is not theirs (a 403 in the
 * console) before the check has said so.
 */
export function followsUnlistedThread(input: {
  teammate: TeammateThreadAnswer;
  access: "unknown" | "write" | "read";
}): boolean {
  if (input.teammate === "no-access") return false;
  return input.teammate === "readable" || input.access !== "unknown";
}

export function buildThreadRouteParams(ref: ScopedThreadRef): {
  threadId: ThreadId;
} {
  return { threadId: ref.threadId };
}

/** Whether a (decoded) location pathname is `ref`'s own thread route, `/$threadId`. */
export function isThreadRoutePathname(
  pathname: string,
  ref: ScopedThreadRef,
): boolean {
  return pathname.replace(/\/$/, "") === `/${ref.threadId}`;
}

export function buildDraftThreadRouteParams(draftId: DraftId): {
  draftId: DraftId;
} {
  return { draftId };
}

/** A thread's address is `/$threadId`, on the one server the web talks to. */
export function resolveThreadRouteRef(
  params: Partial<Record<"threadId", string | undefined>>,
): ScopedThreadRef | null {
  if (!params.threadId) {
    return null;
  }

  return scopeThreadRef(params.threadId as ThreadId);
}

export function resolveThreadRouteTarget(
  params: Partial<Record<"threadId" | "draftId", string | undefined>>,
): ThreadRouteTarget | null {
  if (params.threadId) {
    return {
      kind: "server",
      threadRef: scopeThreadRef(params.threadId as ThreadId),
    };
  }

  if (!params.draftId) {
    return null;
  }

  return {
    kind: "draft",
    draftId: params.draftId as DraftId,
  };
}

export function resolveActiveThreadRouteRef(
  target: ThreadRouteTarget | null,
  draftThread: DraftThreadRouteState | null,
): ScopedThreadRef | null {
  if (target?.kind === "server") {
    return target.threadRef;
  }
  if (target?.kind !== "draft" || !draftThread?.promotedTo) {
    return null;
  }
  return draftThread.promotedTo;
}
