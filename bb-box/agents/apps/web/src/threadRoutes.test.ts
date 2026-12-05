import { describe, expect, it } from "vite-plus/test";
import { scopeThreadRef } from "~/model/environment";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "~/model/state/threads";
import { ThreadId } from "@bb-box/agents-shared/types";
import * as Option from "effect/Option";
import { DraftId } from "./composerDraftStore";

import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  followsUnlistedThread,
  isThreadRoutePathname,
  isThreadRouteSnapshotAuthoritative,
  resolveActiveThreadRouteRef,
  resolveThreadRouteRenderState,
  resolveThreadRouteTarget,
} from "./threadRoutes";

describe("threadRoutes", () => {
  it("does not treat cached thread lists as authoritative for deep links", () => {
    expect(isThreadRouteSnapshotAuthoritative("empty")).toBe(false);
    expect(isThreadRouteSnapshotAuthoritative("cached")).toBe(false);
    expect(isThreadRouteSnapshotAuthoritative("live")).toBe(true);
  });

  it("builds canonical thread route params from a scoped ref", () => {
    const ref = scopeThreadRef(ThreadId.make("thread-1"));

    expect(buildThreadRouteParams(ref)).toEqual({ threadId: "thread-1" });
  });

  it("matches only the thread's own route pathname", () => {
    const ref = scopeThreadRef(ThreadId.make("thread-1"));

    expect(isThreadRoutePathname("/thread-1", ref)).toBe(true);
    expect(isThreadRoutePathname("/thread-1/", ref)).toBe(true);
    // A pending navigation away from the thread already shows these locations.
    expect(isThreadRoutePathname("/new", ref)).toBe(false);
    expect(isThreadRoutePathname("/thread-2", ref)).toBe(false);
    expect(isThreadRoutePathname("/env-1/thread-1", ref)).toBe(false);
    expect(isThreadRoutePathname("/draft/thread-1", ref)).toBe(false);
    expect(isThreadRoutePathname("/thread-1/extra", ref)).toBe(false);
  });

  it("builds canonical draft route params from a draft id", () => {
    expect(buildDraftThreadRouteParams(DraftId.make("draft-1"))).toEqual({
      draftId: "draft-1",
    });
  });

  it("resolves the backing thread while a draft route is being promoted", () => {
    const target = resolveThreadRouteTarget({ draftId: "draft-1" });

    expect(
      resolveActiveThreadRouteRef(target, {
        threadId: ThreadId.make("draft-thread"),
        promotedTo: scopeThreadRef(ThreadId.make("server-thread")),
      }),
    ).toEqual({
      threadId: "server-thread",
    });
  });

  it("does not treat a draft's reserved thread ref as an active sidebar thread", () => {
    const target = resolveThreadRouteTarget({ draftId: "draft-1" });

    expect(
      resolveActiveThreadRouteRef(target, {
        threadId: ThreadId.make("draft-thread"),
        promotedTo: null,
      }),
    ).toBeNull();
  });

  it("renders authoritative server-thread shells when bootstrap is complete", () => {
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: true,
        serverThreadExists: true,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: false,
      }),
    ).toBe("ready");
  });

  it("renders server threads and local drafts when they are ready", () => {
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: true,
        serverThreadExists: true,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: false,
      }),
    ).toBe("ready");
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: true,
        serverThreadExists: false,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: true,
      }),
    ).toBe("ready");
  });

  it.each([
    { status: "cached", source: "server thread" },
    { status: "cached", source: "draft" },
  ] as const)(
    "keeps available $source visible while the shell is $status",
    ({ status, source }) => {
      expect(
        resolveThreadRouteRenderState({
          bootstrapComplete: isThreadRouteSnapshotAuthoritative(status),
          serverThreadExists: source === "server thread",
          unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
          draftThreadExists: source === "draft",
        }),
      ).toBe("ready");
    },
  );

  it("distinguishes bootstrap loading from a missing thread", () => {
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: false,
        serverThreadExists: false,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "deleted",
        },
        draftThreadExists: false,
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: true,
        serverThreadExists: false,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "deleted",
        },
        draftThreadExists: false,
      }),
    ).toBe("missing");
  });

  it("opens an unlisted server thread once its detail arrives, without waiting for the shell", () => {
    const route = {
      bootstrapComplete: isThreadRouteSnapshotAuthoritative("live"),
      serverThreadExists: false,
      draftThreadExists: false,
    };

    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "synchronizing",
        },
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "synchronizing",
          error: Option.some("Connection interrupted"),
        },
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "live",
          held: { archived: false },
        },
      }),
    ).toBe("ready");
  });

  it.each(["missing", "archived"] as const)(
    "says an unlisted thread is %s only after detail confirms it",
    (outcome) => {
      const route = {
        bootstrapComplete: isThreadRouteSnapshotAuthoritative("live"),
        serverThreadExists: false,
        draftThreadExists: false,
      };
      expect(
        resolveThreadRouteRenderState({
          ...route,
          unlistedThreadDetail: {
            ...EMPTY_ENVIRONMENT_THREAD_STATE,
            status: "synchronizing",
          },
        }),
      ).toBe("loading");

      expect(
        resolveThreadRouteRenderState({
          ...route,
          unlistedThreadDetail:
            outcome === "missing"
              ? { ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "deleted" }
              : {
                  ...EMPTY_ENVIRONMENT_THREAD_STATE,
                  status: "live",
                  held: { archived: true },
                },
        }),
      ).toBe(outcome);
    },
  );

  it("follows a thread the shell does not list only once it is known to be theirs to read", () => {
    // An address of a thread not in their people list (private, or not yet heard of): not
    // subscribed to while the teammate check asks, nor when it says no.
    expect(
      followsUnlistedThread({ teammate: "asking", access: "unknown" }),
    ).toBe(false);
    expect(followsUnlistedThread({ teammate: "none", access: "unknown" })).toBe(
      false,
    );
    expect(
      followsUnlistedThread({ teammate: "no-access", access: "read" }),
    ).toBe(false);
    // Found readable, or known: their own (made here or listed), or a teammate's shared one.
    expect(
      followsUnlistedThread({ teammate: "readable", access: "unknown" }),
    ).toBe(true);
    expect(followsUnlistedThread({ teammate: "asking", access: "write" })).toBe(
      true,
    );
    expect(followsUnlistedThread({ teammate: "none", access: "read" })).toBe(
      true,
    );
  });
});
