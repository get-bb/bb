import { describe, expect, it, vi } from "vitest";
import { createAccessService } from "../../../src/services/access/access-service.js";
import { getOwnerUserId, users } from "@bb/db";
import { createTestDb } from "../../helpers/test-app.js";

const DAY_MS = 86_400_000;

function service(now: () => number) {
  const db = createTestDb();
  db.insert(users)
    .values({ id: "usr_teammate", displayName: "Teammate" })
    .run();
  return {
    access: createAccessService({
      db,
      localToken: "bbl_test",
      signingKey: "test-signing-key",
      now,
    }),
    ownerId: getOwnerUserId(db),
  };
}

describe("access service housekeeping", () => {
  it("replaces the desktop's local window session when it is minted again, closing the old one's sockets", () => {
    const { access, ownerId } = service(() => 1_000_000);
    const first = access.createLocalBrowserSession({
      userId: ownerId,
      label: "bb desktop",
      origin: "http://127.0.0.1:38886",
    });
    const closeFirst = vi.fn();
    access.trackSocket(first.credential.id, closeFirst);

    const second = access.createLocalBrowserSession({
      userId: ownerId,
      label: "bb desktop",
      origin: "http://127.0.0.1:38886",
    });

    expect(access.credentialForToken(first.token)).toBeNull();
    expect(access.credentialForToken(second.token)?.id).toBe(
      second.credential.id,
    );
    expect(closeFirst).toHaveBeenCalledOnce();
    expect(access.listCredentials().map((credential) => credential.id)).toEqual(
      [second.credential.id],
    );
  });

  it("sweeps sign-ins left unused past their lifetime and closes their sockets, keeping live ones", () => {
    let now = 1_000_000;
    const { access, ownerId } = service(() => now);
    const idle = access.createBrowserSession({
      userId: ownerId,
      label: "Safari on iPhone",
      origin: "http://192.168.1.20:38886",
      secureOnly: false,
    });
    const closeIdle = vi.fn();
    access.trackSocket(idle.credential.id, closeIdle);

    now += 20 * DAY_MS;
    const active = access.createBrowserSession({
      userId: ownerId,
      label: "Chrome on Mac",
      origin: "http://192.168.1.20:38886",
      secureOnly: false,
    });
    now += 11 * DAY_MS;
    access.sweepExpired();

    expect(access.listCredentials().map((credential) => credential.id)).toEqual(
      [active.credential.id],
    );
    expect(closeIdle).toHaveBeenCalledOnce();
    expect(access.credentialForToken(idle.token)).toBeNull();
  });

  it("gives a redeemed sign-in to the user who created the pairing code, and a device's browser session to the device's user", () => {
    const { access } = service(() => 1_000_000);
    const { code } = access.createPairing({ userId: "usr_teammate" });
    const redeemed = access.redeemPairing({
      kind: "browser",
      code,
      label: "Laptop",
      origin: "http://192.168.1.20:38886",
      secureOnly: false,
    });
    if (redeemed.outcome !== "redeemed-browser") {
      throw new Error(`Expected a browser sign-in, got ${redeemed.outcome}`);
    }
    expect(redeemed.credential.userId).toBe("usr_teammate");

    const browser = access.createDeviceBrowserSession({
      device: redeemed.credential,
      origin: "http://192.168.1.20:38886",
      secureOnly: false,
    });
    expect(browser.credential.userId).toBe("usr_teammate");
  });
});
