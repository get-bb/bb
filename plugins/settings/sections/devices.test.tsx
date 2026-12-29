// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  ACCESS_SIGN_IN_THIS_DEVICE_FIRST_ERROR_CODE,
  type AccessCredential,
} from "@bb/server-contract";
import { Access, People, System } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { always, renderSection, testConfig } from "../testing/render-section";

type Api = Parameters<typeof fakeInApp<typeof Access>>[1];

const phone = {
  id: "cred_phone",
  label: "Safari on iPhone",
  origin: "https://bb.example.com",
  current: false,
  lastUsedAt: Date.now(),
} as AccessCredential;

function renderDevices(
  api: Api = {},
  { isOwner = true }: { isOwner?: boolean } = {},
) {
  const config = always({
    ...testConfig,
    requireSignIn: false,
    serverUrl: "https://bb.example.com",
    experiments: { ...testConfig.experiments, sharing: true },
  });
  return renderSection("devices", [
    fakeInApp(Access, {
      listCredentials: async () => ({ credentials: [phone] }) as never,
      ...api,
    }),
    fakeInApp(People, {
      me: async () => ({ id: "usr_one", name: "One", isOwner }),
    }),
    fakeInApp(System, {
      observe: () => config,
    }),
  ]);
}

const signInSwitch = () =>
  screen.findByRole("switch", { name: "Require sign-in" });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "bbDesktop");
});

describe("Devices", () => {
  it("keeps the switch on after bb saved it", async () => {
    const setRequireSignIn = vi.fn(async () => ({ requireSignIn: true }));
    await renderDevices({ setRequireSignIn });
    const toggle = await signInSwitch();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(setRequireSignIn).toHaveBeenCalledWith({ enabled: true });
    await screen.findByText("Other devices sign in once with a pairing code.");
  });

  it("signs this device in first when bb asks for it", async () => {
    const setRequireSignIn = vi
      .fn<NonNullable<Api["setRequireSignIn"]>>()
      .mockRejectedValueOnce(
        Object.assign(new Error("Sign in first"), {
          status: 409,
          code: ACCESS_SIGN_IN_THIS_DEVICE_FIRST_ERROR_CODE,
        }),
      )
      .mockResolvedValue({ requireSignIn: true });
    const redeemPairing = vi.fn(async () => ({}) as never);
    const pairServer = vi.fn(async () => ({
      ok: false,
      code: "not_device_target",
      message: "Not this one",
    }));
    Reflect.set(window, "bbDesktop", { pairServer });
    await renderDevices({
      setRequireSignIn,
      redeemPairing,
      createPairing: async () => ({
        code: "ABCDE-12345",
        expiresAt: Date.now() + 60_000,
      }),
    });
    fireEvent.click(await signInSwitch());
    await waitFor(() => expect(setRequireSignIn).toHaveBeenCalledTimes(2));
    expect(pairServer).toHaveBeenCalledWith({ code: "ABCDE-12345" });
    expect(redeemPairing).toHaveBeenCalledWith({
      kind: "browser",
      code: "ABCDE-12345",
    });
  });

  it("shows a pairing code and revokes a device", async () => {
    const revokeCredential = vi.fn(async () => ({}) as never);
    await renderDevices({
      revokeCredential,
      createPairing: async () => ({
        code: "ABCDE-12345",
        expiresAt: Date.now() + 60_000,
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Get a code" }));
    expect((await screen.findByLabelText("Pairing code")).textContent).toBe(
      "ABCDE-12345",
    );
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(revokeCredential).toHaveBeenCalledWith("cred_phone"),
    );
  });

  it("shows why the devices could not be read", async () => {
    await renderDevices({
      listCredentials: async () => {
        throw Object.assign(new Error("HTTP 403: Forbidden"), {
          status: 403,
          body: { message: "Only the owner can see this" },
        });
      },
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only the owner can see this",
    );
  });

  it("hides what only the owner can set from someone else", async () => {
    await renderDevices({}, { isOwner: false });
    await waitFor(() =>
      expect(screen.queryByText(/Turn on Require sign-in before/u)).toBeNull(),
    );
  });
});
