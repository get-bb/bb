import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { spawnSync } from "node:child_process";
import {
  getEnvironment,
  getHost,
  hosts,
  hostDaemonSessions,
  getSessionById,
  getStoredProviderModelCatalog,
  getThread,
  listStoredTurnCompletedKeys,
  replaceStoredProviderModelCatalog,
  updateHost,
  upsertHostServerAccessGrant,
  threads,
  users,
} from "@bb/db";
import {
  createHostJoinCodeResponseSchema,
  type CreateHostJoinCodeResponse,
} from "@bb/server-contract";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  hostDaemonSessionOpenResponseSchema,
} from "@bb/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";
import { setServerAccessBridge } from "../../src/services/plugins/plugin-server-access-registry.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedPrimaryHost,
  seedProjectWithSource,
  seedSession,
  seedThread,
  seedTurnStarted,
} from "../helpers/seed.js";
import { installMachineProvider } from "../helpers/machine-provider.js";
import { MachineUpdates } from "@get-bb/plugin/machines";
import { installServiceReader } from "../helpers/service-reader.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

const API = "/api/v1";

afterEach(() => {
  setPluginMachineProviderBridge(undefined);
  setServerAccessBridge(undefined);
});

async function createJoinCode(
  app: Parameters<typeof requestJoinCode>[0],
): Promise<CreateHostJoinCodeResponse> {
  const response = await requestJoinCode(app);
  expect(response.status).toBe(201);
  return createHostJoinCodeResponseSchema.parse(await readJson(response));
}

function requestJoinCode(app: {
  request: (path: string, init?: RequestInit) => Promise<Response> | Response;
}): Promise<Response> {
  return Promise.resolve(
    app.request(`${API}/hosts/join-codes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
  );
}

it("only queues an update retry for an older daemon and never grants re-enrollment", async () => {
  const server = await startTestServer();
  try {
    const { id } = seedHost(server.deps, { id: "versioned-machine" });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "protocol-updates",
      MachineUpdates,
      (c) => c.retry(id),
    );
    expect(refused).toContain("active plugin");
    for (const name of [
      "reconnect",
      "experimental_reconnect",
      "experimental_getEnrollmentCommand",
      "createJoinCode",
      "delete",
    ])
      expect(client).not.toHaveProperty(name);
    await expect(client.retry(id)).rejects.toMatchObject({
      status: 409,
      code: "host_update_not_needed",
    });
    const version = (offset: number) =>
      updateHost(server.db, server.hub, id, {
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION + offset,
      });
    version(1);
    await expect(client.retry(id)).rejects.toMatchObject({
      status: 409,
      code: "host_cannot_self_update",
    });
    expect(server.hub.takeHostProtocolUpdateRetry(id)).toBe(false);
    version(-1);
    const result = await client.retry(id);
    expect(result).toEqual({ ok: true, progress: "in-progress" });
    expect(server.hub.takeHostProtocolUpdateRetry(id)).toBe(true);
    expect(server.hub.takeHostProtocolUpdateRetry(id)).toBe(false);
    expect(
      await server.pluginService
        .getApi("protocol-updates")!
        .sdk.hosts.retryUpdate({ hostId: id }),
    ).toEqual(result);
    expect(server.hub.takeHostProtocolUpdateRetry(id)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("public host management", () => {
  it("reads machine paths after an offline session without requiring threads", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_paths" });
      const response = await harness.app.request(`${API}/hosts/${host.id}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        threadStorageRootPath: null,
      });
      const session = seedSession(harness.deps, host.id);
      harness.hub.unregisterDaemon(session.id);
      harness.db
        .update(hostDaemonSessions)
        .set({
          status: "closed",
          updatedAt: 1,
          createdAt: 1,
        })
        .where(eq(hostDaemonSessions.id, session.id))
        .run();
      const latest = seedSession(harness.deps, host.id, {
        instanceId: "instance-2",
      });
      harness.hub.unregisterDaemon(latest.id);
      harness.db
        .update(hostDaemonSessions)
        .set({
          status: "closed",
          dataDir: "/tmp/new-machine-data",
        })
        .where(eq(hostDaemonSessions.id, latest.id))
        .run();
      const sdk = createBbSdk({
        transport: createHttpTransport({
          baseUrl: "http://localhost",
          runtime: "node",
          fetch: async (input, init) =>
            harness.app.fetch(new Request(input, init)),
        }),
      });
      await expect(sdk.hosts.get({ hostId: host.id })).resolves.toMatchObject({
        threadStorageRootPath: "/tmp/new-machine-data/thread-storage",
      });
    });
  });

  it("reconnects a machine by re-enrolling it, replacing access only when the installer runs", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_reconnect" });
      harness.db
        .update(hosts)
        .set({ serverAccessProviderId: "relay" })
        .where(eq(hosts.id, host.id))
        .run();
      upsertHostServerAccessGrant(harness.db, {
        hostId: host.id,
        providerId: "relay",
        grantId: host.id,
      });
      let accessToken = "old-access";
      const release = vi.fn(async () => {
        accessToken = "new-access";
      });
      const provider = {
        id: "relay",
        displayName: "Relay",
        description: "Test relay",
        routeKind: "relay" as const,
        availability: () => ({ status: "available" as const }),
        acquire: async () => ({
          id: host.id,
          serverUrl: "https://relay.example.com",
          headers: { "x-access-token": accessToken },
        }),
        release,
      };
      setServerAccessBridge({
        list: () => [{ pluginId: "test", provider }],
        invoke: async (_id, run) => run(),
      });
      const session = seedSession(harness.deps, host.id);
      harness.hub.registerDaemon(session.id, host.id, {
        close: vi.fn(),
        send: vi.fn(),
      });
      const reconnect = () =>
        harness.app.request(`${API}/hosts/${host.id}/reconnect-commands`, {
          method: "POST",
        });

      const refused = await reconnect();
      expect(refused.status).toBe(409);
      expect(await readJson(refused)).toMatchObject({
        code: "machine_reconnect_not_needed",
      });
      harness.hub.unregisterDaemon(session.id);

      const stale = await reconnect();
      expect(stale.status).toBe(201);
      const response = await reconnect();
      expect(response.status).toBe(201);
      const prepared = (await readJson(response)) as {
        command: string;
        expiresAt: number;
        hostId: string;
      };
      expect(prepared).toMatchObject({ hostId: host.id });
      expect(prepared.command).toContain(
        "https://relay.example.com/install.sh",
      );
      expect(release).not.toHaveBeenCalled();
      const credentialOf = (command: string) =>
        /X-BB-Enrollment: ([^']+)/u.exec(command)?.[1] ?? "";
      const credential = credentialOf(prepared.command);
      expect(credential).toMatch(/^bbde_/u);

      const superseded = await harness.app.request("/install.sh", {
        headers: {
          "X-BB-Enrollment": credentialOf(
            ((await readJson(stale)) as { command: string }).command,
          ),
        },
      });
      expect(superseded.status).toBe(403);
      expect(release).not.toHaveBeenCalled();

      const installer = await harness.app.request("/install.sh", {
        headers: { "X-BB-Enrollment": credential },
      });
      expect(installer.status).toBe(200);
      const script = await installer.text();
      expect(script).toContain("--bootstrap-env BB_ENROLLMENT");
      expect(script).toContain('"reconnect":true');
      expect(script).toContain(`"dataDir":"/tmp/bb-host-data/${host.id}"`);
      expect(script).toContain("new-access");
      expect(script).not.toContain("old-access");
      expect(release).toHaveBeenCalledOnce();

      const enrolled = await harness.app.request("/internal/hosts/enroll", {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ hostId: host.id, hostName: "renamed-by-os" }),
      });
      expect(enrolled.status).toBe(201);
      expect(await readJson(enrolled)).toMatchObject({ hostId: host.id });
      expect(getHost(harness.db, host.id)).toMatchObject({
        name: host.name,
        destroyedAt: null,
      });
      const reused = await harness.app.request("/install.sh", {
        headers: { "X-BB-Enrollment": credential },
      });
      expect(reused.status).toBe(403);
      expect(reused.headers.get("content-type")).toContain(
        "text/x-shellscript",
      );
      const errorText = await reused.text();
      if (process.platform !== "win32") {
        const errorScript = spawnSync("sh", ["-c", errorText], {
          encoding: "utf8",
        });
        expect(errorScript.status).toBe(1);
        expect(errorScript.stderr).toContain(
          "already been used, replaced, or expired",
        );
      }
    });
  });

  it("refuses to reconnect the server's own machine or a machine that is not active", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const suspended = seedHost(harness.deps, { id: "host_suspended" });
      harness.db
        .update(hosts)
        .set({ phase: "suspended", suspendedAt: Date.now() })
        .where(eq(hosts.id, suspended.id))
        .run();
      for (const hostId of [primary.id, suspended.id]) {
        const response = await harness.app.request(
          `${API}/hosts/${hostId}/reconnect-commands`,
          { method: "POST" },
        );
        expect(response.status).toBe(409);
        expect(await readJson(response)).toMatchObject({
          code: "machine_reconnect_unavailable",
        });
      }
    });
  });

  it("enrolls a host from a public join code", async () => {
    await withTestHarness(async (harness) => {
      const issued = await createJoinCode(harness.app);
      const response = await harness.app.request("/internal/hosts/enroll", {
        method: "POST",
        headers: {
          authorization: `Bearer ${issued.joinCode}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          hostId: issued.hostId,
          hostName: "Modal abc1",
        }),
      });

      expect(response.status).toBe(201);
      expect(getHost(harness.db, issued.hostId)).toMatchObject({
        name: "Modal abc1",
      });
      const hostsResponse = await harness.app.request("/api/v1/hosts");
      expect(hostsResponse.status).toBe(200);
      expect(await readJson(hostsResponse)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: issued.hostId }),
        ]),
      );
    });
  });

  it("preserves a renamed host across a daemon reconnect", async () => {
    await withTestHarness(async (harness) => {
      const issued = await createJoinCode(harness.app);
      expect(issued.joinCode).toMatch(/^bbde_/u);
      expect(issued.expiresAt).toBeGreaterThan(Date.now());
      expect(issued.expiresAt).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
      expect(getHost(harness.db, issued.hostId)).toBeNull();

      const enrollResponse = await harness.app.request(
        "/internal/hosts/enroll",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${issued.joinCode}`,
            "content-type": "application/json",
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
            "x-bb-gate-machine-id": "machine-cloud-1",
          },
          body: JSON.stringify({
            hostId: issued.hostId,
            hostName: "Build Machine",
          }),
        },
      );

      expect(enrollResponse.status).toBe(201);
      const enrolled = (await readJson(enrollResponse)) as { hostKey: string };
      expect(getHost(harness.db, issued.hostId)).toMatchObject({
        connectMachineId: "machine-cloud-1",
        name: "Build Machine",
      });

      const renameResponse = await harness.app.request(
        `${API}/hosts/${issued.hostId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "My Build Box" }),
        },
      );
      expect(renameResponse.status).toBe(200);
      expect(await readJson(renameResponse)).toMatchObject({
        id: issued.hostId,
        name: "My Build Box",
      });

      const sessionResponse = await harness.app.request(
        "/internal/session/open",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${enrolled.hostKey}`,
            "content-type": "application/json",
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
            "x-bb-gate-machine-id": "machine-cloud-2",
          },
          body: JSON.stringify({
            activeThreads: [],
            openThreadWork: [],
            dataDir: "/tmp/remote-bb",
            hasMachineCredential: true,
            hostId: issued.hostId,
            hostName: "Build Machine",
            instanceId: "instance-cloud-2",
            loadedEnvironments: [],
            localApiPort: 38_888,
            platform: "linux",
            protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          }),
        },
      );
      expect(sessionResponse.status).toBe(201);
      const openedSession = hostDaemonSessionOpenResponseSchema.parse(
        await readJson(sessionResponse),
      );
      expect(getHost(harness.db, issued.hostId)).toMatchObject({
        connectMachineId: "machine-cloud-2",
        name: "My Build Box",
      });
      expect(
        getSessionById(harness.db, { sessionId: openedSession.sessionId }),
      ).toMatchObject({ hostName: "Build Machine" });

      const publicHostResponse = await harness.app.request(
        `${API}/hosts/${issued.hostId}`,
      );
      expect(publicHostResponse.status).toBe(200);
      expect(await readJson(publicHostResponse)).toMatchObject({
        id: issued.hostId,
        name: "My Build Box",
      });
    });
  });

  it("rejects a forged connect machine id at enrollment", async () => {
    await withTestHarness(async (harness) => {
      const issued = await createJoinCode(harness.app);
      const response = await harness.app.request("/internal/hosts/enroll", {
        method: "POST",
        headers: {
          authorization: `Bearer ${issued.joinCode}`,
          "content-type": "application/json",
          "x-bb-gate-auth": "machine",
          "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          "x-bb-gate-machine-id": "machine-authenticated",
        },
        body: JSON.stringify({
          connectMachineId: "machine-forged",
          hostId: issued.hostId,
          hostName: "Forged Machine",
        }),
      });
      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({
        code: "invalid_request",
      });
      expect(getHost(harness.db, issued.hostId)).toBeNull();
    });
  });

  it("rejects machine-gated host-management mutations", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_machine_forbidden" });
      const responses = await Promise.all([
        harness.app.request(`${API}/hosts/join-codes`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
          body: JSON.stringify({}),
        }),
        harness.app.request(`${API}/hosts/${host.id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
          body: JSON.stringify({ name: "forbidden" }),
        }),
        harness.app.request(`${API}/hosts/${host.id}`, {
          method: "DELETE",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/retry-update`, {
          method: "POST",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/reconnect-commands`, {
          method: "POST",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/suspend`, {
          method: "POST",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/resume`, {
          method: "POST",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/retry-cleanup`, {
          method: "POST",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}?force=true`, {
          method: "DELETE",
          headers: {
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
        }),
        harness.app.request(`${API}/hosts/${host.id}/permission-ceiling`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-bb-gate-auth": "machine",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
          body: JSON.stringify({ maxPermissionMode: "full" }),
        }),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(await readJson(response)).toMatchObject({
          code: "machine_host_management_forbidden",
        });
      }
      expect(getHost(harness.db, host.id)).toMatchObject({
        destroyedAt: null,
        maxPermissionMode: "full",
        name: host.name,
      });
    });
  });

  it("filters the host list by type and rejects unknown types", async () => {
    await withTestHarness(async (harness) => {
      const persistent = seedHost(harness.deps, { id: "host_persistent" });
      const ephemeral = seedHost(harness.deps, { id: "host_ephemeral" });
      updateHost(harness.db, harness.hub, ephemeral.id, { type: "ephemeral" });

      const listIds = async (query: string) => {
        const response = await harness.app.request(`${API}/hosts${query}`);
        expect(response.status).toBe(200);
        return z
          .array(z.object({ id: z.string() }))
          .parse(await readJson(response))
          .map((host) => host.id);
      };

      expect(await listIds("")).toEqual([persistent.id, ephemeral.id]);
      expect(await listIds("?type=persistent")).toEqual([persistent.id]);
      expect(await listIds("?type=ephemeral")).toEqual([ephemeral.id]);
      expect(
        (await harness.app.request(`${API}/hosts?type=sandbox`)).status,
      ).toBe(400);
    });
  });

  it("stores a permission ceiling for a session-gated request", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_ceiling" });
      expect(getHost(harness.db, host.id)?.maxPermissionMode).toBe("full");

      const response = await harness.app.request(
        `${API}/hosts/${host.id}/permission-ceiling`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-bb-gate-auth": "session",
            "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          },
          body: JSON.stringify({ maxPermissionMode: "accept-edits" }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toMatchObject({
        id: host.id,
        maxPermissionMode: "accept-edits",
      });
      expect(getHost(harness.db, host.id)?.maxPermissionMode).toBe(
        "accept-edits",
      );
    });
  });

  it("renames a host, broadcasts it, and rejects unknown or destroyed hosts", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_rename" });
      const notifyHost = vi.spyOn(harness.hub, "notifyHost");

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "  Renamed Machine  " }),
      });

      expect(response.status).toBe(200);
      expect(await readJson(response)).toMatchObject({
        id: host.id,
        name: "Renamed Machine",
      });
      expect(getHost(harness.db, host.id)?.name).toBe("Renamed Machine");
      expect(notifyHost).toHaveBeenCalledWith(host.id, ["host-connected"]);

      const unknownResponse = await harness.app.request(
        `${API}/hosts/host_unknown`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Unknown" }),
        },
      );
      expect(unknownResponse.status).toBe(404);

      updateHost(harness.db, harness.hub, host.id, {
        destroyedAt: Date.now(),
      });
      const destroyedResponse = await harness.app.request(
        `${API}/hosts/${host.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Too Late" }),
        },
      );
      expect(destroyedResponse.status).toBe(404);
    });
  });

  it("stores a type override and offline warning, and fills the defaults", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_kind" });
      updateHost(harness.db, harness.hub, host.id, { machineKind: "laptop" });
      const patch = (body: Record<string, unknown>) =>
        harness.app.request(`${API}/hosts/${host.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const detected = await readJson(
        await harness.app.request(`${API}/hosts/${host.id}`),
      );
      expect(detected).toMatchObject({
        kind: "laptop",
        detectedKind: "laptop",
        kindOverride: null,
        notifyWhenOffline: null,
        warnWhenOffline: false,
      });

      const overridden = await patch({ kindOverride: "server" });
      expect(overridden.status).toBe(200);
      expect(await readJson(overridden)).toMatchObject({
        name: host.name,
        kind: "server",
        detectedKind: "laptop",
        kindOverride: "server",
        warnWhenOffline: true,
      });

      expect(
        await readJson(await patch({ notifyWhenOffline: false })),
      ).toMatchObject({
        kind: "server",
        notifyWhenOffline: false,
        warnWhenOffline: false,
      });

      expect(
        await readJson(
          await patch({ kindOverride: null, notifyWhenOffline: null }),
        ),
      ).toMatchObject({
        kind: "laptop",
        kindOverride: null,
        notifyWhenOffline: null,
        warnWhenOffline: false,
      });

      expect((await patch({})).status).toBe(400);
      expect((await patch({ kindOverride: "phone" })).status).toBe(400);
    });
  });

  it("queues a retry only for an older daemon awaiting an update", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_retry_update" });

      const notNeeded = await harness.app.request(
        `${API}/hosts/${host.id}/retry-update`,
        { method: "POST" },
      );
      expect(notNeeded.status).toBe(409);

      updateHost(harness.db, harness.hub, host.id, {
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      });
      const response = await harness.app.request(
        `${API}/hosts/${host.id}/retry-update`,
        { method: "POST" },
      );
      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        ok: true,
        progress: "in-progress",
      });
      expect(harness.hub.takeHostProtocolUpdateRetry(host.id)).toBe(true);
      expect(harness.hub.takeHostProtocolUpdateRetry(host.id)).toBe(false);

      updateHost(harness.db, harness.hub, host.id, {
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION + 1,
      });
      const newerDaemon = await harness.app.request(
        `${API}/hosts/${host.id}/retry-update`,
        { method: "POST" },
      );
      expect(newerDaemon.status).toBe(409);
      expect(await readJson(newerDaemon)).toMatchObject({
        code: "host_cannot_self_update",
      });
    });
  });

  it("revokes host credentials, closes its live session, tombstones it, and preserves environments", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_remove" });
      const session = seedSession(harness.deps, host.id);
      const socket = {
        close: vi.fn(),
        send: vi.fn(),
      };
      harness.hub.registerDaemon(session.id, host.id, socket);
      const project = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      }).project;
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const activeThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });
      const hostKey = await harness.deps.machineAuth.issueDaemonHostKey({
        hostId: host.id,
      });
      const enrollKey = await harness.deps.machineAuth.issueHostEnrollKey({
        enrollSource: "loopback",
        hostId: host.id,
      });

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        ok: true,
        progress: "complete",
        warnings: [],
      });
      await expect(
        harness.deps.machineAuth.verifyDaemonHostKey(hostKey),
      ).resolves.toBeNull();
      expect(harness.hub.hasDaemonForHost(host.id)).toBe(false);
      expect(socket.send).toHaveBeenCalledWith(
        JSON.stringify({ type: "session-close", reason: "expired" }),
      );
      expect(socket.close).toHaveBeenCalledWith(1000, "expired");
      expect(
        getSessionById(harness.db, { sessionId: session.id }),
      ).toMatchObject({
        status: "closed",
        closeReason: "expired",
      });
      expect(getHost(harness.db, host.id)?.destroyedAt).not.toBeNull();
      expect(getEnvironment(harness.db, environment.id)).toMatchObject({
        id: environment.id,
        hostId: host.id,
      });
      expect(getThread(harness.db, activeThread.id)?.status).toBe("idle");
      const environmentRead = await harness.app.request(
        `${API}/environments/${environment.id}`,
      );
      expect(await readJson(environmentRead)).toMatchObject({
        hostLifecycle: "removed",
      });

      const staleEnrollResponse = await harness.app.request(
        "/internal/hosts/enroll",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${enrollKey.key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            hostId: host.id,
            hostName: host.name,
          }),
        },
      );
      expect(staleEnrollResponse.status).toBe(401);

      const secondDelete = await harness.app.request(
        `${API}/hosts/${host.id}`,
        { method: "DELETE" },
      );
      expect(secondDelete.status).toBe(404);
    });
  });

  it.each([
    { type: "ephemeral", status: "idle" },
    { type: "ephemeral", status: "active" },
    { type: "ephemeral", status: "stopping" },
    { type: "persistent", status: "idle" },
    { type: "persistent", status: "active" },
    { type: "persistent", status: "stopping" },
  ] as const)(
    "removes a $type machine retaining its $status thread",
    async ({ type, status }) => {
      await withTestHarness(async (harness) => {
        const remove = vi.fn(async () => ({ status: "removed" as const }));
        installMachineProvider({ ephemeral: type === "ephemeral", remove });
        const primary = seedHost(harness.deps, { id: "host_primary" });
        seedPrimaryHost(harness.deps, primary.id);
        const host = seedHost(harness.deps, { id: "host_sandbox" });
        updateHost(harness.db, harness.hub, host.id, {
          machineProviderId: "test-machine",
          phase: "active",
          resource: { allocation: "sandbox" },
          type,
        });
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
          status,
          title: "Hidden workflow worker",
          visibility: "hidden",
        });

        if (status !== "idle") {
          seedTurnStarted(harness.deps, {
            environmentId: environment.id,
            threadId: thread.id,
            turnId: "turn_removal",
          });
        }

        const removed = await harness.app.request(`${API}/hosts/${host.id}`, {
          method: "DELETE",
        });

        expect(removed.status).toBe(200);
        expect(await readJson(removed)).toEqual({
          ok: true,
          progress: "complete",
          warnings: [],
        });
        expect(remove).toHaveBeenCalledOnce();
        expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
        expect(getEnvironment(harness.db, environment.id)?.status).toBe(
          "destroyed",
        );
        const environmentRead = await harness.app.request(
          `${API}/environments/${environment.id}`,
        );
        expect(await readJson(environmentRead)).toMatchObject({
          hostLifecycle: "removed",
        });
        expect(getThread(harness.db, thread.id)).toMatchObject({
          archivedAt: null,
          status: "idle",
        });
        if (status !== "idle") {
          expect(
            listStoredTurnCompletedKeys(harness.db, {
              keys: [{ threadId: thread.id, turnId: "turn_removal" }],
            }),
          ).toEqual([{ threadId: thread.id, turnId: "turn_removal" }]);
        }
      });
    },
  );

  it("fails a removal whose provider teardown fails and keeps the machine retryable", async () => {
    await withTestHarness(async (harness) => {
      let providerDown = true;
      const remove = vi.fn(async () =>
        providerDown
          ? { status: "failed" as const, message: "Provider API unavailable" }
          : { status: "removed" as const },
      );
      installMachineProvider({ remove });
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_sandbox" });
      updateHost(harness.db, harness.hub, host.id, {
        machineProviderId: "test-machine",
        phase: "active",
        resource: { allocation: "sandbox" },
        type: "ephemeral",
      });

      const removed = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(removed.status).toBe(502);
      expect(await readJson(removed)).toMatchObject({
        code: "machine_teardown_failed",
        message: "Provider API unavailable",
      });
      expect(getHost(harness.db, host.id)).toMatchObject({
        phase: "removing",
        teardownStatus: "failed",
        destroyedAt: null,
      });

      providerDown = false;
      const retried = await harness.app.request(
        `${API}/hosts/${host.id}/retry-cleanup`,
        { method: "POST" },
      );
      expect(retried.status).toBe(200);
      expect(await readJson(retried)).toEqual({
        ok: true,
        progress: "complete",
        warnings: [],
      });
      expect(getHost(harness.db, host.id)?.phase).toBe("destroyed");
    });
  });

  it("deletes a removed host's stored provider model catalogs", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_remove_catalogs" });
      const key = { hostId: host.id, providerId: "codex", scopeKey: "" };
      replaceStoredProviderModelCatalog(harness.db, {
        row: {
          ...key,
          fingerprint: "fingerprint",
          modelsJson: "[]",
          selectedOnlyModelsJson: "[]",
          fetchedAt: 1,
        },
        pruneWorkspaceRowsFetchedBefore: null,
      });

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(getStoredProviderModelCatalog(harness.db, key)).toBeNull();
    });
  });

  it("announces a removed host to plugins", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, { id: "host_remove_announced" });
      const announced = vi.spyOn(
        harness.pluginService.events,
        "emitHostDeleted",
      );

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(announced).toHaveBeenCalledOnce();
      expect(announced.mock.calls[0]?.[0]).toMatchObject({
        id: host.id,
        destroyedAt: expect.any(Number),
      });
    });
  });

  it("refuses to remove the primary host", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);

      const response = await harness.app.request(`${API}/hosts/${primary.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({
        code: "primary_host_removal_refused",
      });
      expect(getHost(harness.db, primary.id)?.destroyedAt).toBeNull();
    });
  });

  it("asks the connect plugin to revoke the removed host's cloud machine for the person removing it", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, {
        connectMachineId: "machine-cloud-remove",
        id: "host_cloud_remove",
      });
      const connectPlugin = await harness.pluginService.install(
        "builtin:connect",
        { kind: "root" },
      );
      expect(connectPlugin).toMatchObject({
        source: "builtin:connect",
        status: "running",
      });
      const revokeHandler = vi.fn(async () => ({ ok: true }));
      const revokeRecord = {
        publication: null,
        declarations: {},
        inputSchema: z.object({ machineId: z.string() }),
        outputSchema: z.object({ ok: z.literal(true) }),
        handler: revokeHandler,
      };
      const live = harness.pluginService.getRpcHandler(
        connectPlugin.id,
        "revokeMachine",
      );
      if (live.outcome !== "found") {
        throw new Error("connect plugin registers no revokeMachine handler");
      }
      vi.spyOn(harness.pluginService, "getRpcHandler").mockReturnValue({
        outcome: "found",
        value: revokeRecord,
        owner: live.owner,
      });
      const invoke = vi
        .spyOn(harness.pluginService, "invokeRpcHandler")
        .mockResolvedValue({
          ok: true,
          result: { ok: true },
        });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: primary.id,
      });
      const agent = seedThread(harness.deps, { projectId: project.id });
      harness.db
        .insert(users)
        .values({ id: "usr_teammate", displayName: "Teammate" })
        .run();
      harness.db
        .update(threads)
        .set({ createdByUserId: "usr_teammate" })
        .where(eq(threads.id, agent.id))
        .run();

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
        headers: {
          "x-bb-cli": "1",
          "x-bb-caller-thread": agent.id,
          "x-bb-caller-thread-token": harness.deps.threadTokens.issue(agent.id),
        },
      });
      expect(response.status).toBe(200);
      expect(invoke).toHaveBeenCalledWith(
        live.owner,
        "revokeMachine",
        revokeRecord,
        { machineId: "machine-cloud-remove" },
        { kind: "client" },
        { id: "usr_teammate" },
        null,
      );
    });
  }, 30_000);

  it("completes a removal whose bb connect credential cannot be revoked, with a warning", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHost(harness.deps, { id: "host_primary" });
      seedPrimaryHost(harness.deps, primary.id);
      const host = seedHost(harness.deps, {
        connectMachineId: "machine-cloud-stuck",
        id: "host_cloud_stuck",
      });
      await harness.pluginService.install("builtin:connect", { kind: "root" });
      vi.spyOn(harness.pluginService, "invokeRpcHandler").mockResolvedValue({
        ok: false,
        error: { code: "handler_error", message: "getbb.app unreachable" },
      });

      const response = await harness.app.request(`${API}/hosts/${host.id}`, {
        method: "DELETE",
      });

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        ok: true,
        progress: "complete",
        warnings: [expect.stringContaining("getbb.app unreachable")],
      });
      expect(getHost(harness.db, host.id)?.destroyedAt).not.toBeNull();
    });
  }, 30_000);
});
