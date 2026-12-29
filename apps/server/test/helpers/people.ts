import {
  createPerson,
  setExperiments,
  setGrant,
  setRequireSignIn,
  type DbConnection,
} from "@bb/db";
import type { AccessLevel, AccessRole } from "@bb/domain";
import { accessCookieName } from "../../src/request-access.js";
import type { RunningTestServer } from "./test-app.js";

export interface TestCaller {
  headers: Record<string, string>;
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }>;
}

export interface TestPerson extends TestCaller {
  id: string;
}

export function callerWith(
  server: RunningTestServer,
  headers: Record<string, string>,
): TestCaller {
  return {
    headers,
    async call(method, path, body) {
      const response = await fetch(`${server.baseUrl}/api/v1${path}`, {
        method,
        headers: {
          ...headers,
          ...(method === "GET" ? {} : { "content-type": "application/json" }),
        },
        ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {}
      return { status: response.status, body: parsed };
    },
  };
}

export function give(
  db: DbConnection,
  userId: string,
  level: AccessLevel,
  targetId: string,
  role: AccessRole,
): void {
  setGrant(db, {
    userId,
    target: { level, id: targetId },
    role,
    inviteId: null,
    grantedByUserId: null,
  });
}

export function turnSharingOn(db: DbConnection): void {
  setExperiments(db, { serverRoutes: true, sharing: true });
  setRequireSignIn(db, true);
}

/** Someone with a browser signed in to this bb, and no rights yet. */
export function addPerson(server: RunningTestServer, name: string): TestPerson {
  turnSharingOn(server.db);
  const person = createPerson(server.db, { displayName: name });
  const session = server.deps.access.createBrowserSession({
    userId: person.id,
    label: name,
    origin: server.baseUrl,
    secureOnly: false,
  });
  return {
    id: person.id,
    ...callerWith(server, {
      cookie: `${accessCookieName(server.config.serverPort)}=${session.token}`,
      origin: server.baseUrl,
    }),
  };
}

export function ownerOf(server: RunningTestServer): TestCaller {
  return callerWith(server, { authorization: server.localAuthorization });
}

export function agentOf(
  server: RunningTestServer,
  threadId: string,
): TestCaller {
  return callerWith(server, {
    authorization: server.localAuthorization,
    "x-bb-cli": "1",
    "x-bb-caller-thread": threadId,
    "x-bb-caller-thread-token": server.deps.threadTokens.issue(threadId),
  });
}
