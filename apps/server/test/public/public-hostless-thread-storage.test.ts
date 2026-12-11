import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { expect, it } from "vitest";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("removes a deleted hostless thread's storage from the server's machine", async () => {
  await withTestHarness(async (harness) => {
    const { host, session } = seedHostSession(harness.deps);
    seedPrimaryHost(harness.deps, host.id);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: null,
    });
    const commands: HostDaemonOnlineRpcRequestMessage["command"][] = [];
    registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: ({ command }) => {
        commands.push(command);
        return { ok: true, result: { ok: true } };
      },
    });

    const response = await harness.app.request(`/api/v1/threads/${thread.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ childThreadsConfirmed: true }),
    });

    expect(response.status).toBe(200);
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
  });
});
