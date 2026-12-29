import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setAppSettings, setExperiments, setRequireSignIn } from "@bb/db";
import { defaultAppSettings } from "@bb/domain";
import { detectAddresses } from "bb-plugin-bb--local-network/network";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  localNetworkPermission,
  serverAccessStatus,
} from "../../../src/services/machines/server-access.js";
import {
  LocalNetworkListeners,
  localNetworkState,
  setLocalNetworkListeners,
} from "../../../src/services/server-routes/local-network.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const PLUGIN = "bb--local-network";
const lanAddress = detectAddresses()[0];

describe.skipIf(lanAddress === undefined)(
  "local network from the bundled plugin",
  () => {
    let harness: TestAppHarness;
    let listeners: LocalNetworkListeners;
    let target: Server;
    let url: string;

    const reach = () =>
      fetch(url).then(
        (response) => response.status,
        () => "closed",
      );
    const status = async () =>
      (await serverAccessStatus(harness.deps)).providers.find(
        ({ id }) => id === "local-network",
      );
    const allow = (settings: { added: boolean; signIn: boolean }) => {
      setAppSettings(harness.db, {
        ...defaultAppSettings,
        localNetworkEnabled: settings.added,
      });
      setRequireSignIn(harness.db, settings.signIn);
      listeners.reconcile();
    };

    beforeEach(async () => {
      harness = await createTestAppHarness();
      setExperiments(harness.db, { serverRoutes: true });
      target = createServer((_request, response) => response.end("bb"));
      await new Promise<void>((resolve) =>
        target.listen(0, "127.0.0.1", resolve),
      );
      const { port } = target.address() as AddressInfo;
      url = `http://${lanAddress}:${port}/`;
      listeners = new LocalNetworkListeners({
        bindHost: "127.0.0.1",
        port,
        logger: harness.deps.logger,
        permission: () => localNetworkPermission(harness.deps),
      });
      setLocalNetworkListeners(listeners);
      listeners.attach(target);
      await harness.pluginService.install("builtin:local-network", {
        kind: "root",
      });
    });
    afterEach(async () => {
      listeners.stop();
      setLocalNetworkListeners(null);
      await new Promise((resolve) => target.close(resolve));
      await harness.cleanup();
    });

    it("opens bb only while the user added it and requires sign-in", async () => {
      expect(await status()).toMatchObject({
        pluginId: null,
        availability: { status: "setup-required" },
        urls: [],
      });
      expect(await reach()).toBe("closed");

      allow({ added: true, signIn: false });
      expect(await reach()).toBe("closed");
      expect((await status())?.availability).toMatchObject({
        message: expect.stringContaining("Require sign-in"),
      });

      allow({ added: true, signIn: true });
      await vi.waitFor(async () => expect(await reach()).toBe(200));
      expect((await status())?.urls).toContain(url.slice(0, -1));

      allow({ added: true, signIn: false });
      expect(await reach()).toBe("closed");
      allow({ added: true, signIn: true });
      await vi.waitFor(async () => expect(await reach()).toBe(200));
      allow({ added: false, signIn: true });
      expect(await reach()).toBe("closed");
    });

    it("stays open through a reload and closes when the plugin is off", async () => {
      allow({ added: true, signIn: true });
      await vi.waitFor(async () => expect(await reach()).toBe(200));
      await harness.pluginService.reload(PLUGIN);
      await vi.waitFor(async () => expect(await reach()).toBe(200));

      await harness.pluginService.setEnabled(PLUGIN, false);
      expect(await reach()).toBe("closed");
      expect(localNetworkState().addresses).toEqual([]);
      expect(await status()).toBeUndefined();

      await harness.pluginService.setEnabled(PLUGIN, true);
      await vi.waitFor(async () => expect(await reach()).toBe(200));
    });
  },
);
