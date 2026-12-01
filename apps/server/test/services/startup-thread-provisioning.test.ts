import { createDeferredPromise } from "@bb/test-helpers";
import { expect, it } from "vitest";
import { runStartupRecoverySweep } from "../../src/services/system/periodic-sweeps.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("finishes startup recovery while a starting thread is still provisioning", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps, {
      id: "host-startup-thread-provisioning",
    });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/startup-thread-provisioning",
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      status: "starting",
    });
    const release = createDeferredPromise<void>();
    const provisioning =
      harness.deps.lifecycleDedupers.threadProvisionAdvance.run(
        thread.id,
        () => release.promise,
      );
    let recovered = false;
    const recovery = runStartupRecoverySweep(harness.deps).then(() => {
      recovered = true;
    });
    try {
      await expect
        .poll(() => recovered, {
          message: "startup must not wait for thread provisioning to finish",
        })
        .toBe(true);
    } finally {
      release.resolve();
      await provisioning;
      await recovery;
    }
  });
});
