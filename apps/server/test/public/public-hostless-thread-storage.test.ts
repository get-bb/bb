import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getThread } from "@bb/db";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { afterEach, beforeEach, expect, it } from "vitest";
import { requestThreadStorageDeletion } from "../../src/services/threads/thread-lifecycle.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/plugins/bb-plugin-echo-server",
);
const SERVER_PLACED_PROVIDER_ID = "echo-server-placed";

let harness: TestAppHarness;

beforeEach(async () => {
  harness = await createTestAppHarness({ seedFirstPartyProviders: false });
  const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
  expect(entry.statusDetail ?? entry.status).toBe("running");
});

afterEach(async () => {
  await harness.cleanup();
});

function seedHostlessThread(providerId: string) {
  const { host, session } = seedHostSession(harness.deps);
  seedPrimaryHost(harness.deps, host.id);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: null,
    providerId,
  });
  return { host, session, thread };
}

function storageReleased(threadId: string): boolean {
  const row = getThread(harness.deps.db, threadId);
  return row === null || row.storageDeletedAt !== null;
}

async function deleteThread(threadId: string): Promise<void> {
  const response = await harness.app.request(`/api/v1/threads/${threadId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ childThreadsConfirmed: true }),
  });
  expect(response.status).toBe(200);
}

it("keeps a server-placed thread's storage on the server's machine", async () => {
  const { host, thread } = seedHostlessThread(SERVER_PLACED_PROVIDER_ID);

  const location = await harness.app.request(
    `/api/v1/threads/${thread.id}/thread-storage/location`,
  );

  expect(location.status).toBe(200);
  expect(await location.json()).toEqual({
    hostId: host.id,
    storageRootPath: `/tmp/bb-host-data/${host.id}/thread-storage/${thread.id}`,
  });
});

it("has no storage for a thread whose environment is not set up yet", async () => {
  const { thread } = seedHostlessThread("codex");

  const location = await harness.app.request(
    `/api/v1/threads/${thread.id}/thread-storage/location`,
  );

  expect(location.status).toBe(409);
});

it("removes a deleted server-placed thread's storage from the server's machine", async () => {
  const { host, session, thread } = seedHostlessThread(
    SERVER_PLACED_PROVIDER_ID,
  );
  const commands: HostDaemonOnlineRpcRequestMessage["command"][] = [];
  registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    handle: ({ command }) => {
      commands.push(command);
      return { ok: true, result: { ok: true } };
    },
  });

  await deleteThread(thread.id);

  const rootPath = `/tmp/bb-host-data/${host.id}/thread-storage`;
  await expect
    .poll(() => commands)
    .toEqual([
      {
        type: "host.remove_path",
        path: `${rootPath}/${thread.id}`,
        recursive: true,
        rootPath,
      },
    ]);
  await expect.poll(() => storageReleased(thread.id)).toBe(true);
});

it("retries a server-placed thread's storage removal after it fails", async () => {
  const { host, session, thread } = seedHostlessThread(
    SERVER_PLACED_PROVIDER_ID,
  );
  let removals = 0;
  registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    handle: ({ command }) => {
      if (command.type !== "host.remove_path") {
        return { ok: true, result: { ok: true } };
      }
      removals += 1;
      return removals === 1
        ? {
            ok: false,
            errorCode: "host_unavailable",
            errorMessage: "disk busy",
          }
        : { ok: true, result: { ok: true } };
    },
  });

  await deleteThread(thread.id);
  await expect.poll(() => removals).toBe(1);
  await new Promise((resolveTick) => setTimeout(resolveTick, 50));
  expect(getThread(harness.deps.db, thread.id)?.storageDeletedAt).toBeNull();

  requestThreadStorageDeletion(harness.deps, thread, null);

  await expect.poll(() => removals).toBe(2);
  await expect.poll(() => storageReleased(thread.id)).toBe(true);
});
