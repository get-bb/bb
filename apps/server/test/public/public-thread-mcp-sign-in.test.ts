import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

interface SignInFixture {
  environmentId: string;
  hostId: string;
  sessionId: string;
  threadId: string;
}

const AUTH_CODE = "single-use-code-7f3a";
const CALLBACK_URL = `http://localhost:53682/callback?code=${AUTH_CODE}&state=s1`;

function seedSignInFixture(harness: TestAppHarness): SignInFixture {
  const { host, session } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });
  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    providerId: "claude-code",
    status: "idle",
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: "provider-thread-1",
    sequenceStart: 1,
    threadId: thread.id,
  });
  return {
    environmentId: environment.id,
    hostId: host.id,
    sessionId: session.id,
    threadId: thread.id,
  };
}

function post(
  harness: TestAppHarness,
  fixture: SignInFixture,
  action: "start" | "complete",
  body: unknown,
): Promise<Response> {
  return Promise.resolve(
    harness.app.request(
      `/api/v1/threads/${fixture.threadId}/mcp-sign-in/${action}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  );
}

function tablesContaining(harness: TestAppHarness, needle: string): string[] {
  const tables = harness.db.all<{ name: string }>(
    sql`SELECT name FROM sqlite_master WHERE type = 'table'`,
  );
  return tables
    .filter(({ name }) =>
      harness.db
        .all<Record<string, unknown>>(sql.raw(`SELECT * FROM "${name}"`))
        .some((row) => JSON.stringify(row).includes(needle)),
    )
    .map(({ name }) => name);
}

describe("public thread MCP sign-in", () => {
  it("starts the provider's sign-in on the thread's host, resuming the session if needed", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedSignInFixture(harness);
      const responder = registerHostRpcResponder(harness, {
        hostId: fixture.hostId,
        sessionId: fixture.sessionId,
        handle: ({ command }) => {
          if (command.type === "host.read_workspace_agent_context") {
            return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
          }
          expect(command).toMatchObject({
            type: "thread.mcp_sign_in.start",
            environmentId: fixture.environmentId,
            threadId: fixture.threadId,
            server: "exa",
            scope: null,
            resumeContext: { providerThreadId: "provider-thread-1" },
          });
          return {
            ok: true,
            result: {
              authorizationUrl: "https://auth.example/authorize?state=s1",
            },
          };
        },
      });

      const response = await post(harness, fixture, "start", {
        server: "exa",
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        authorizationUrl: "https://auth.example/authorize?state=s1",
      });
      expect(
        responder.requests.filter(
          (request) => request.command.type === "thread.mcp_sign_in.start",
        ),
      ).toHaveLength(1);
    });
  });

  it("finishes with the pasted address and never stores it", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedSignInFixture(harness);
      registerHostRpcResponder(harness, {
        hostId: fixture.hostId,
        sessionId: fixture.sessionId,
        handle: ({ command }) => {
          expect(command).toEqual({
            type: "thread.mcp_sign_in.complete",
            environmentId: fixture.environmentId,
            threadId: fixture.threadId,
            server: "exa",
            scope: null,
            callbackUrl: CALLBACK_URL,
          });
          return { ok: true, result: { signedIn: true } };
        },
      });

      const response = await post(harness, fixture, "complete", {
        server: "exa",
        callbackUrl: CALLBACK_URL,
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({ signedIn: true });
      expect(tablesContaining(harness, AUTH_CODE)).toEqual([]);
    });
  });

  it("checks progress without an address while the user signs in elsewhere", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedSignInFixture(harness);
      registerHostRpcResponder(harness, {
        hostId: fixture.hostId,
        sessionId: fixture.sessionId,
        handle: ({ command }) => {
          expect(command).toEqual({
            type: "thread.mcp_sign_in.complete",
            environmentId: fixture.environmentId,
            threadId: fixture.threadId,
            server: "exa",
            scope: null,
          });
          return { ok: true, result: { signedIn: false } };
        },
      });

      const response = await post(harness, fixture, "complete", {
        server: "exa",
      });

      await expect(readJson(response)).resolves.toEqual({ signedIn: false });
    });
  });

  it("shows the provider's reason when it refuses the address", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedSignInFixture(harness);
      registerHostRpcResponder(harness, {
        hostId: fixture.hostId,
        sessionId: fixture.sessionId,
        handle: () => ({
          ok: false,
          errorCode: "mcp_sign_in_failed",
          errorMessage: "That address isn't from this sign-in.",
        }),
      });

      const response = await post(harness, fixture, "complete", {
        server: "exa",
        callbackUrl: CALLBACK_URL,
      });

      expect(response.status).not.toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "mcp_sign_in_failed",
        message: "That address isn't from this sign-in.",
      });
      expect(tablesContaining(harness, AUTH_CODE)).toEqual([]);
    });
  });
});
