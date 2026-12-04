import { describe, expect, it } from "vitest";
import type { SessionState } from "../session/session-scheduler";
import {
  resolveShellLoadPath,
  resolveShellOpen,
  resolveShellScreenState,
  revealsShellFailure,
  shouldReloadForSession,
  type ShellLoadPhase,
} from "./shell-state";

const READY: ShellLoadPhase = { kind: "ready" };
const IDLE: SessionState = { status: "idle" };
const AUTHENTICATED: SessionState = {
  status: "authenticated",
  expiresAt: 1_000,
  restored: false,
};

const BASE = { storeReady: true, hasAnyProfile: true, requiresSession: false };

describe("resolveShellScreenState", () => {
  it("sends a phone with no server to the add-server screen", () => {
    expect(
      resolveShellScreenState({
        storeReady: true,
        hasAnyProfile: false,
        hasProfile: false,
        requiresSession: false,
        session: IDLE,
        load: { kind: "loading" },
      }),
    ).toEqual({ kind: "no-profile" });
  });

  it("waits for the profile store before deciding anything", () => {
    expect(
      resolveShellScreenState({
        storeReady: false,
        hasAnyProfile: false,
        hasProfile: false,
        requiresSession: false,
        session: IDLE,
        load: { kind: "loading" },
      }).kind,
    ).toBe("loading");
  });
  it("keeps a bb connect profile off the page until its session starts", () => {
    expect(
      resolveShellScreenState({
        ...BASE,
        hasProfile: true,
        requiresSession: true,
        session: IDLE,
        load: { kind: "loading" },
      }),
    ).toEqual({ kind: "loading", message: "Signing in" });
  });

  it("shows the page once a Direct profile is loaded", () => {
    expect(
      resolveShellScreenState({
        ...BASE,
        hasProfile: true,
        session: IDLE,
        load: READY,
      }),
    ).toEqual({ kind: "webview", serverErrorStatus: null });
  });

  it("asks for re-pairing when the gate rejected the credential", () => {
    const state = resolveShellScreenState({
      ...BASE,
      hasProfile: true,
      requiresSession: true,
      session: { status: "auth-required", detail: "credential revoked" },
      load: READY,
    });
    expect(state).toEqual({
      kind: "error",
      title: "Could not sign in",
      detail:
        "bb connect could not renew this phone’s sign-in. Pair again to reconnect.",
      action: "re-pair",
    });
  });

  it("asks a direct server's phone to sign in again with the server's reason", () => {
    const state = resolveShellScreenState({
      ...BASE,
      hasProfile: true,
      requiresSession: false,
      session: { status: "auth-required", detail: "sign-in revoked" },
      load: READY,
    });
    expect(state).toEqual({
      kind: "error",
      title: "Could not sign in",
      detail: "sign-in revoked",
      action: "re-pair",
    });
  });

  it("puts the session error ahead of any load result", () => {
    const state = resolveShellScreenState({
      ...BASE,
      hasProfile: true,
      session: { status: "error", detail: "offline", retryAt: 0 },
      load: READY,
    });
    expect(state.kind).toBe("error");
    if (state.kind !== "error") throw new Error("unreachable");
    expect(state.action).toBe("retry");
  });

  it("reports a failed load with a retry", () => {
    const state = resolveShellScreenState({
      ...BASE,
      hasProfile: true,
      session: AUTHENTICATED,
      load: { kind: "failed", detail: "The network connection was lost." },
    });
    expect(state).toEqual({
      kind: "error",
      title: "The page did not load",
      detail: "The network connection was lost.",
      action: "retry",
    });
  });

  it("shows the server's own error page instead of replacing it", () => {
    expect(
      resolveShellScreenState({
        ...BASE,
        hasProfile: true,
        session: AUTHENTICATED,
        load: { kind: "http-error", status: 503 },
      }),
    ).toEqual({ kind: "webview", serverErrorStatus: 503 });
  });

  it("keeps the WebView mounted while a load is in flight", () => {
    expect(
      resolveShellScreenState({
        ...BASE,
        hasProfile: true,
        session: AUTHENTICATED,
        load: { kind: "loading" },
      }),
    ).toEqual({ kind: "webview", serverErrorStatus: null });
  });

  it("waits for the profile and for the first session mint", () => {
    expect(
      resolveShellScreenState({
        ...BASE,
        hasProfile: false,
        session: IDLE,
        load: { kind: "loading" },
      }).kind,
    ).toBe("loading");
    expect(
      resolveShellScreenState({
        ...BASE,
        hasProfile: true,
        session: { status: "authenticating" },
        load: { kind: "loading" },
      }).kind,
    ).toBe("loading");
  });
});

describe("revealsShellFailure", () => {
  const page = (serverErrorStatus: number | null) =>
    ({ kind: "webview", serverErrorStatus }) as const;

  it("reveals error screens and server error pages", () => {
    expect(
      revealsShellFailure(
        { kind: "error", title: "", detail: "", action: "retry" },
        true,
      ),
    ).toBe(true);
    expect(revealsShellFailure(page(500), true)).toBe(true);
    expect(revealsShellFailure(page(401), false)).toBe(true);
    expect(revealsShellFailure(page(null), true)).toBe(false);
  });

  it("keeps a bb connect page the gate rejected covered while the session is repaired", () => {
    expect(revealsShellFailure(page(401), true)).toBe(false);
    expect(revealsShellFailure(page(403), true)).toBe(false);
  });
});

describe("resolveShellLoadPath", () => {
  it("loads a thread the user asked to open that the page has not shown yet", () => {
    expect(
      resolveShellLoadPath({
        openPath: "/projects/p1/threads/thr_notified",
        visitedPath: "/projects/p1/threads/thr_previous",
      }),
    ).toBe("/projects/p1/threads/thr_notified");
  });

  it("reloads the page where the user is once the open has loaded", () => {
    expect(
      resolveShellLoadPath({
        openPath: null,
        visitedPath: "/projects/p1/threads/thr_new",
      }),
    ).toBe("/projects/p1/threads/thr_new");
  });

  it("opens the new-thread page on a cold start", () => {
    expect(resolveShellLoadPath({ openPath: null, visitedPath: null })).toBe(
      "/",
    );
  });
});

describe("resolveShellOpen", () => {
  it("moves a live page that takes navigation instead of loading a second one", () => {
    expect(
      resolveShellOpen({
        switchingProfile: false,
        load: READY,
        pageNavigates: true,
      }),
    ).toBe("navigate");
  });

  it("loads the path when the page is an older bb that cannot navigate on request", () => {
    expect(
      resolveShellOpen({
        switchingProfile: false,
        load: READY,
        pageNavigates: false,
      }),
    ).toBe("load");
  });

  it("loads the path while the page is still loading or failed", () => {
    for (const load of [
      { kind: "loading" },
      { kind: "failed", detail: "offline" },
      { kind: "http-error", status: 502 },
    ] satisfies ShellLoadPhase[]) {
      expect(
        resolveShellOpen({
          switchingProfile: false,
          load,
          pageNavigates: true,
        }),
      ).toBe("load");
    }
  });

  it("never moves the current server's page to another server's thread", () => {
    expect(
      resolveShellOpen({
        switchingProfile: true,
        load: READY,
        pageNavigates: true,
      }),
    ).toBe("load");
  });
});

describe("shouldReloadForSession", () => {
  const RENEWED: SessionState = {
    status: "authenticated",
    expiresAt: 2_000,
    restored: false,
  };

  it("reloads when the cookie the page loaded with has expired", () => {
    expect(shouldReloadForSession(AUTHENTICATED, RENEWED, 1_000, READY)).toBe(
      true,
    );
    expect(shouldReloadForSession(AUTHENTICATED, RENEWED, 1_500, READY)).toBe(
      true,
    );
  });

  it("does not reload when a renewal replaces a cookie that is still valid", () => {
    expect(shouldReloadForSession(AUTHENTICATED, RENEWED, 999, READY)).toBe(
      false,
    );
  });

  it.each([401, 403])(
    "reloads a rejected page after session repair (%s)",
    (status) => {
      for (const repaired of [RENEWED, { ...AUTHENTICATED }]) {
        expect(
          shouldReloadForSession(AUTHENTICATED, repaired, 999, {
            kind: "http-error",
            status,
          }),
        ).toBe(true);
      }
      expect(
        shouldReloadForSession(AUTHENTICATED, AUTHENTICATED, 999, {
          kind: "http-error",
          status,
        }),
      ).toBe(false);
    },
  );

  it("does not reload on the first mint, since the page only mounts after it", () => {
    expect(
      shouldReloadForSession(
        { status: "authenticating" },
        AUTHENTICATED,
        0,
        READY,
      ),
    ).toBe(false);
    expect(shouldReloadForSession(IDLE, AUTHENTICATED, 0, READY)).toBe(false);
  });

  it("does not reload on an unchanged session or a failure", () => {
    expect(
      shouldReloadForSession(AUTHENTICATED, AUTHENTICATED, 5_000, READY),
    ).toBe(false);
    expect(
      shouldReloadForSession(
        AUTHENTICATED,
        { status: "error", detail: "offline", retryAt: 0 },
        5_000,
        READY,
      ),
    ).toBe(false);
    expect(shouldReloadForSession(IDLE, IDLE, 5_000, READY)).toBe(false);
  });
});
