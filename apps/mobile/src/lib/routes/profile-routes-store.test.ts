import { describe, expect, it } from "vitest";
import {
  createMemoryProfileRoutesStorage,
  createProfileRoutesStore,
} from "./profile-routes-store";

describe("createProfileRoutesStore", () => {
  it("persists learned routes, device credentials, and pinned routes per anchor", () => {
    const storage = createMemoryProfileRoutesStorage();
    const store = createProfileRoutesStore(storage);
    const lan = {
      url: "http://192.168.0.14:38886",
      kind: "local-network" as const,
      providerId: "local-network",
      displayName: "Local network",
    };
    const connect = {
      url: "https://bee.getbb.app",
      kind: "relay" as const,
      providerId: "connect",
      displayName: "bb connect",
    };

    store.learn("p1", "https://bee.getbb.app", {
      serverId: "srv_mac",
      routes: [lan, connect],
    });
    store.setDeviceCredentialId("p1", "https://bee.getbb.app", "acc_lan");
    store.setPinnedRouteUrl(
      "p1",
      "https://bee.getbb.app",
      "http://192.168.0.14:38886",
    );

    const reloaded = createProfileRoutesStore(storage);
    expect(reloaded.read("p1", "https://bee.getbb.app")).toEqual({
      anchorUrl: "https://bee.getbb.app",
      serverId: "srv_mac",
      routes: [lan, connect],
      deviceCredentialId: "acc_lan",
      pinnedRouteUrl: "http://192.168.0.14:38886",
    });
    expect(reloaded.read("p1", "https://other.getbb.app")).toBeNull();
    expect(reloaded.routeUrlsFor("p1", "https://bee.getbb.app")).toEqual([
      "https://bee.getbb.app",
      "http://192.168.0.14:38886",
    ]);
  });

  it("keeps device credentials across DHCP IP changes on the same serverId and clears stale pin", () => {
    const store = createProfileRoutesStore(createMemoryProfileRoutesStorage());
    store.learn("p1", "https://bee.getbb.app", {
      serverId: "srv_mac",
      routes: [
        {
          url: "http://192.168.0.14:38886",
          kind: "local-network",
          providerId: "local-network",
          displayName: "Local network",
        },
      ],
    });
    store.setDeviceCredentialId("p1", "https://bee.getbb.app", "acc_lan");
    store.setPinnedRouteUrl(
      "p1",
      "https://bee.getbb.app",
      "http://192.168.0.14:38886",
    );

    const updated = store.learn("p1", "https://bee.getbb.app", {
      serverId: "srv_mac",
      routes: [
        {
          url: "http://192.168.0.29:38886",
          kind: "local-network",
          providerId: "local-network",
          displayName: "Local network",
        },
      ],
    });
    expect(updated.deviceCredentialId).toBe("acc_lan");
    expect(updated.pinnedRouteUrl).toBeNull();
  });

  it("drops device credential and pin when a different serverId answers on the anchor", () => {
    const store = createProfileRoutesStore(createMemoryProfileRoutesStorage());
    store.learn("p1", "https://bee.getbb.app", {
      serverId: "srv_old",
      routes: [],
    });
    store.setDeviceCredentialId("p1", "https://bee.getbb.app", "acc_old");
    store.setPinnedRouteUrl(
      "p1",
      "https://bee.getbb.app",
      "https://bee.getbb.app",
    );

    const updated = store.learn("p1", "https://bee.getbb.app", {
      serverId: "srv_new",
      routes: [],
    });
    expect(updated.deviceCredentialId).toBeNull();
    expect(updated.pinnedRouteUrl).toBeNull();
  });

  it("returns the removed record when deleting a profile", () => {
    const store = createProfileRoutesStore(createMemoryProfileRoutesStorage());
    store.setDeviceCredentialId("p1", "https://bee.getbb.app", "acc_lan");
    expect(store.remove("p1")?.deviceCredentialId).toBe("acc_lan");
    expect(store.read("p1", "https://bee.getbb.app")).toBeNull();
  });
});
