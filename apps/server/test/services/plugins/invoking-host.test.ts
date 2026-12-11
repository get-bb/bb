import { expect, it } from "vitest";
import { resolveInvokingHostId } from "../../../src/services/plugins/invoking-host.js";
import { seedHost, seedPrimaryHost } from "../../helpers/seed.js";
import { withTestHarness } from "../../helpers/test-app.js";

it("takes the calling machine from how the bb command reached the server", async () => {
  await withTestHarness(async (harness) => {
    const server = seedHost(harness.deps, { id: "host_server" });
    const laptop = seedHost(harness.deps, { id: "host_laptop" });
    seedPrimaryHost(harness.deps, server.id);
    const resolve = (
      access: Parameters<typeof resolveInvokingHostId>[0]["access"],
      reported: unknown,
    ) =>
      resolveInvokingHostId({
        access,
        db: harness.db,
        dataDir: harness.config.dataDir,
        reported,
      });

    expect(
      resolve(
        { kind: "machine", via: "host-key", hostId: laptop.id },
        server.id,
      ),
    ).toBe(laptop.id);
    expect(resolve({ kind: "owner", via: "local" }, undefined)).toBe(server.id);
    expect(resolve({ kind: "owner", via: "local" }, laptop.id)).toBe(laptop.id);
    expect(resolve({ kind: "owner", via: "in-process" }, laptop.id)).toBe(
      laptop.id,
    );
    expect(
      resolve({ kind: "owner", via: "in-process" }, "host_unknown"),
    ).toBeNull();
    expect(resolve({ kind: "owner", via: "in-process" }, undefined)).toBeNull();
  });
});
