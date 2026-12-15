import { describe, expect, it, vi } from "vitest";
import { createPushRegistrationController } from "./push-registration-controller";
import {
  PUSH_TOKEN_TIMEOUT_MS,
  type PushNotificationsModule,
  type PushPermissionState,
} from "./push-registration";
import { createMemoryPushStorage, createPushStore } from "./push-store";
import type { PushSubscriptionsApi } from "./push-subscriptions-api";
import { createDeferredPromise } from "@bb/test-helpers";

function setup() {
  const store = createPushStore(createMemoryPushStorage());
  const tokenGate = createDeferredPromise<string>();
  let permission: PushPermissionState = "granted";
  let tokenListener: ((deviceToken: string) => void) | null = null;
  const notifications: PushNotificationsModule = {
    projectId: "eas",
    platform: "android",
    getPermission: async () => permission,
    requestPermission: async () => "granted",
    getExpoPushToken: vi.fn(() => tokenGate.promise),
    unregisterDevicePushToken: vi.fn(async () => undefined),
    addTokenListener(listener) {
      tokenListener = listener;
      return () => {
        tokenListener = null;
      };
    },
    setBadgeCount: async () => undefined,
  };
  const api = {
    register: vi.fn<PushSubscriptionsApi["register"]>(async () => ({
      subscriptionId: "sub_1",
    })),
    unregister: vi.fn<PushSubscriptionsApi["unregister"]>(
      async () => undefined,
    ),
    list: vi.fn<PushSubscriptionsApi["list"]>(async () => []),
  };
  const controller = createPushRegistrationController({
    notifications,
    api,
    store,
    deviceLabel: "phone",
    now: () => 1,
  });
  return {
    store,
    notifications,
    api,
    controller,
    tokenGate,
    setPermission(next: PushPermissionState) {
      permission = next;
    },
    emitDeviceToken(deviceToken: string) {
      tokenListener?.(deviceToken);
    },
  };
}

const profile = { id: "p1", serverUrl: "https://a", mode: "direct" } as const;

describe("createPushRegistrationController", () => {
  it("coalesces concurrent syncs for one profile into one in-flight run plus a trailing run", async () => {
    const { controller, store, notifications, tokenGate, api } = setup();
    store.setEnabled(profile.id, true);
    const first = controller.sync(profile);
    const second = controller.sync(profile);
    expect(controller.getSnapshot().byProfileId.p1?.syncing).toBe(true);
    tokenGate.resolve("tok");
    expect(await first).toEqual({ action: "skipped", reason: "up-to-date" });
    expect(await second).toEqual({ action: "skipped", reason: "up-to-date" });
    expect(notifications.getExpoPushToken).toHaveBeenCalledOnce();
    expect(api.register).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().byProfileId.p1).toMatchObject({
      syncing: false,
      lastOutcome: { action: "skipped", reason: "up-to-date" },
    });
  });

  it("unregisters and forgets profiles removed from the app", async () => {
    const { controller, store, api, tokenGate } = setup();
    tokenGate.resolve("tok");
    store.setEnabled("p1", true);
    await controller.sync(profile);
    store.setEnabled("p2", true);
    await controller.sync({
      id: "p2",
      serverUrl: "https://b",
      mode: "direct",
    });
    await controller.reconcileRemovedProfiles(["p2"]);
    expect(api.unregister).toHaveBeenCalledWith(
      "https://a",
      expect.objectContaining({
        subscriptionId: "sub_1",
        expoPushToken: "tok",
      }),
    );
    expect(store.registeredProfileIds()).toEqual(["p2"]);
    expect(store.isEnabled("p1")).toBe(false);
  });

  it("turning the toggle off removes the server row; on re-registers", async () => {
    const { controller, store, api, tokenGate } = setup();
    tokenGate.resolve("tok");
    expect(await controller.setEnabled(profile, true)).toEqual({
      action: "registered",
      expoPushToken: "tok",
    });
    expect(store.hasPrompted()).toBe(true);
    expect(await controller.setEnabled(profile, false)).toEqual({
      action: "unregistered",
    });
    expect(api.unregister).toHaveBeenCalledTimes(1);
    expect(store.isEnabled(profile.id)).toBe(false);
  });

  it("ignores repeated device token events and events caused by an active sync", async () => {
    const { controller, store, notifications, tokenGate, emitDeviceToken } =
      setup();
    store.setEnabled(profile.id, true);
    tokenGate.resolve("expo-token");
    await controller.sync(profile);
    vi.mocked(notifications.getExpoPushToken).mockClear();

    const tokenEvents: Promise<void>[] = [];
    notifications.addTokenListener((deviceToken) => {
      tokenEvents.push(controller.handleTokenRolled([profile], deviceToken));
    });

    emitDeviceToken("device-token-1");
    emitDeviceToken("device-token-1");
    emitDeviceToken("device-token-1");
    await Promise.all(tokenEvents);
    expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(1);

    emitDeviceToken("device-token-2");
    await tokenEvents.at(-1);
    expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(2);

    const activeTokenGate = createDeferredPromise<string>();
    vi.mocked(notifications.getExpoPushToken).mockImplementationOnce(
      () => activeTokenGate.promise,
    );
    emitDeviceToken("device-token-3");
    await vi.waitFor(() => {
      expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(3);
    });
    emitDeviceToken("device-token-4");
    await tokenEvents.at(-1);
    expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(3);
    activeTokenGate.resolve("expo-token");
    await Promise.all(tokenEvents);
  });

  it("fetches the Expo push token once per device token, not on every resume sync", async () => {
    const {
      controller,
      store,
      notifications,
      api,
      tokenGate,
      emitDeviceToken,
    } = setup();
    notifications.addTokenListener((deviceToken) => {
      void controller.handleTokenRolled([profile], deviceToken);
    });
    store.setEnabled(profile.id, true);
    tokenGate.resolve("expo-token");
    await controller.sync(profile);
    expect(notifications.getExpoPushToken).toHaveBeenCalledOnce();

    await Promise.all([
      controller.refreshPermission().then(() => controller.sync(profile)),
      controller.sync(profile),
    ]);
    await controller.sync(profile);
    expect(notifications.getExpoPushToken).toHaveBeenCalledOnce();
    expect(api.register).toHaveBeenCalledOnce();

    emitDeviceToken("device-token-2");
    await vi.waitFor(() => {
      expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(2);
    });
    await controller.sync(profile);
    expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(2);
  });

  it("gives up on a push token request that never settles, once per coalesced sync, and runs the next sync", async () => {
    vi.useFakeTimers();
    try {
      const { controller, store, notifications, api } = setup();
      const other = { ...profile, id: "p2", serverUrl: "https://b" };
      store.setEnabled(other.id, true);
      vi.mocked(notifications.getExpoPushToken)
        .mockImplementationOnce(() => new Promise<string>(() => {}))
        .mockResolvedValueOnce("tok");
      const enable = controller.setEnabled(profile, true);
      await vi.advanceTimersByTimeAsync(0);
      expect(notifications.getExpoPushToken).toHaveBeenCalledOnce();
      const hostSync = controller.sync(profile);
      const otherSync = controller.sync(other);
      await vi.advanceTimersByTimeAsync(PUSH_TOKEN_TIMEOUT_MS);
      expect(await enable).toEqual({
        action: "failed",
        step: "token",
        error: "No push token from Apple or Expo after 20 s",
      });
      expect(await hostSync).toMatchObject({ action: "failed", step: "token" });
      expect(controller.getSnapshot().byProfileId.p1?.syncing).toBe(false);
      expect(await otherSync).toEqual({
        action: "registered",
        expoPushToken: "tok",
      });
      expect(api.register).toHaveBeenCalledOnce();
      expect(await controller.sync(profile)).toEqual({
        action: "registered",
        expoPushToken: "tok",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("device push token consent", () => {
  it("releases the Android token after OS permission is revoked without fetching a replacement", async () => {
    const { controller, notifications, tokenGate, api, store, setPermission } =
      setup();
    tokenGate.resolve("tok");
    await controller.setEnabled(profile, true);
    setPermission("denied");
    vi.mocked(notifications.getExpoPushToken).mockClear();
    expect(await controller.sync(profile)).toEqual({ action: "unregistered" });
    expect(api.unregister).toHaveBeenCalledOnce();
    expect(store.getRegistration(profile.id)).toBeNull();
    expect(notifications.getExpoPushToken).not.toHaveBeenCalled();
    expect(notifications.unregisterDevicePushToken).toHaveBeenCalledOnce();
  });

  it("keeps a shared token until the last server opts out, including failed server cleanup", async () => {
    const { controller, notifications, tokenGate, api, store } = setup();
    tokenGate.resolve("tok");
    const other = { ...profile, id: "p2", serverUrl: "https://b" };
    await controller.setEnabled(profile, true);
    await controller.setEnabled(other, true);
    await controller.setEnabled(profile, false);
    expect(notifications.unregisterDevicePushToken).not.toHaveBeenCalled();
    api.unregister.mockRejectedValueOnce(new Error("offline"));
    expect(await controller.setEnabled(other, false)).toMatchObject({
      action: "failed",
      step: "unregister",
    });
    expect(notifications.unregisterDevicePushToken).toHaveBeenCalledOnce();
    expect(store.getRegistration(other.id)).not.toBeNull();
  });

  it("cleans up a token when a profile with a failed registration is removed", async () => {
    const { controller, notifications, tokenGate, api, store } = setup();
    tokenGate.resolve("tok");
    api.register.mockRejectedValueOnce(new Error("offline"));
    await controller.setEnabled(profile, true);
    await controller.reconcileRemovedProfiles([]);
    expect(store.isEnabled(profile.id)).toBe(false);
    expect(notifications.unregisterDevicePushToken).toHaveBeenCalledOnce();
  });

  it("fetches again after Android token deletion even if a timed-out request finishes late", async () => {
    vi.useFakeTimers();
    try {
      const { controller, notifications, tokenGate, api } = setup();
      const enable = controller.setEnabled(profile, true);
      await vi.advanceTimersByTimeAsync(PUSH_TOKEN_TIMEOUT_MS);
      expect(await enable).toMatchObject({ action: "failed", step: "token" });

      await controller.setEnabled(profile, false);
      expect(notifications.unregisterDevicePushToken).toHaveBeenCalledOnce();
      tokenGate.resolve("released");
      await vi.advanceTimersByTimeAsync(0);

      vi.mocked(notifications.getExpoPushToken).mockResolvedValueOnce("fresh");
      expect(await controller.setEnabled(profile, true)).toEqual({
        action: "registered",
        expoPushToken: "fresh",
      });
      expect(notifications.getExpoPushToken).toHaveBeenCalledTimes(2);
      expect(api.register).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for token deletion before registering a newly enabled server", async () => {
    const { controller, notifications, tokenGate } = setup();
    tokenGate.resolve("old-token");
    await controller.setEnabled(profile, true);
    const deletion = createDeferredPromise<void>();
    vi.mocked(notifications.unregisterDevicePushToken).mockImplementationOnce(
      () => deletion.promise,
    );
    const disable = controller.setEnabled(profile, false);
    await vi.waitFor(() =>
      expect(notifications.unregisterDevicePushToken).toHaveBeenCalledOnce(),
    );
    vi.mocked(notifications.getExpoPushToken).mockClear();
    const enable = controller.setEnabled({ ...profile, id: "p2" }, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notifications.getExpoPushToken).not.toHaveBeenCalled();
    deletion.resolve();
    await Promise.all([disable, enable]);
    expect(notifications.getExpoPushToken).toHaveBeenCalledOnce();
  });
});
